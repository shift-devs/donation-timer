# Donation Timer

A timer controlled by Twitch / Streamlabs donations. It is intended for use in subathons.

## Preparations

1. Install [Git](https://git-scm.com/) and [Docker](https://www.docker.com/products/docker-desktop/)
2. Clone the repository
3. Inside of the `docker` directory, create a copy of `.env_template`, and rename it to `.env`
4. Create a [Twitch Application](https://dev.twitch.tv/console/)
5. Edit the `.env` file to use your new Twitch Application's Client ID
6. Add an "OAuth Redirect URL" to your Twitch Application. Set it to the value that's in `VITE_REDIRECT_URL`
7. Add your username to the `ALLOWED_USERS` array in `back/src/index.ts:17`

> [!NOTE]
> If you're using this in production, you might be changing the URLs in `.env` to point to an internet accessible domain.
> If this is indeed the case, change them to use the HTTPS protocol.

> [!NOTE]
> If you're accessing this locally, but not on the same computer, skip steps 4-6, and leave CLIENT_ID and VITE_CLIENT_ID empty.
> This must be done because Twitch Applications only allow OAuth HTTP redirects to localhost. 

## Updating

Deploy the latest code to the server (podman + systemd, the `donationtimer` user unit): run
`./update.sh` in the repo root. It stops the stack, pulls, refreshes the watchdog, and starts it
again (migrations and `npm install` run on startup).

> [!WARNING]
> `update.sh` restarts the stack, so there's a short downtime — run it between streams, not during one.

## Auto-Restart (Podman + systemd)

`./update.sh` also installs a watchdog (`systemd/install-watchdog.sh`, safe to rerun by hand) that keeps the stack up:

- systemd restarts the `donationtimer` unit if the compose process dies (`Restart=on-failure` drop-in)
- a user timer probes ports `3003`/`3080` every minute and restarts the unit if the app stops
  answering for 3 checks in a row — this also catches a wedged stack that systemd still sees as running
- a unit stuck in the `failed` state is reset and started again
- login lingering is enabled so everything keeps running after logout/reboot

A manual `systemctl --user stop donationtimer` (or `stop.bat`) is respected — the watchdog never
starts a unit that was stopped on purpose. New starts get a 10 minute grace window before probing,
since `npm install` on first boot can be slow. Watch it work with:
`journalctl --user -u donationtimer-watchdog -f`

## Starting in Development Environments

> The development environment uses Docker Volumes and Vite without building.\
> This will allow you to make edits to the source code without needing to rebuild the images.\
> However, this may result in much slower startup times.

From the repo root (needs a `.env` there — copy `docker/.env_template`):

```
docker compose up        # start everything
docker compose down      # stop
```

The root `compose.yaml` just includes `docker/dev.yml`, so it's the same stack and shares the
`pgdata` volume. To wipe the local dev database and start fresh, use `docker/lscripts/reset-db.sh`
(or `docker/wscripts/reset-db.bat`).

## Using the Timer
- You can access the timer at: http://localhost:3080
- The WebSocket backend is served on the same port at `/ws` (also directly on port `3003` in the Development Environment)
- You can access the PostgreSQL database on port `5432` (Development Environment Only)

## Kick channel point rewards

Redeeming a Kick channel point reward can add time by itself (Settings → Connections → **Kick** → Channel point rewards).

1. On Kick: Settings → Developer (needs 2FA), create an app with the Redirect URL `http://localhost/auth/callback`.
2. Paste its Client ID and Client Secret on the tab, **Save app**.
3. **Open Kick**, signed in as the streamer, and approve. Kick then opens a localhost page that doesn't load, which is
   expected: copy that page's whole address, paste it on the tab, **Finish**. (Kick only signs apps in through a
   redirect, and the timer has no public address to redirect to.)
4. Switch on the rewards that add time and set the minutes for each.

- The timer asks Kick for new redemptions every 5 seconds or so. Kick's own push events need a public web address, so
  they aren't used.
- Each redemption counts once, whether it's still waiting in Kick's queue or already accepted. Ones made while the timer
  was down or couldn't reach Kick are added when it's back. Ones made before the reward was switched on, or while the
  whole thing was switched off, are not.
- It adds exactly the time set, like Hell's Slophouse's game time: the cap, stop at zero and freezes apply; bonfire
  sales, double time, drops and the timebomb don't react to it.
- Rejected redemptions add nothing. Rejecting one after its time was added refunds the points but never takes the time
  back off.
- Kick only lets an app accept redemptions of rewards the same app created. For a reward made on Kick's own site the time
  is still added, but the redemption stays in Kick's request queue unless the reward is set to skip it. While the timer
  is stopped at zero nothing is accepted, so those can be refunded.
- Everything is logged in `back/kick-redemptions.log` (one JSON object per line; **download log** on the tab saves a copy):
  when each redemption was made and by whom, whether it was waiting in Kick's queue or already accepted, the timer before
  and after, why one didn't count, accepts, settings changes and outages. No keys or tokens are in it.

## Local Voices (the schizo prize's voice)

The schizo prize can read chat in Local Voices (the TTS app on the voice PC, the one bits/tips/resub TTS already goes
through) instead of the mystery box source's built-in browser voice. Every stream, not only Hell's Slophouse nights.

1. On the Local Voices dashboard, press **Pair a game** in the "Slopscape 2 game link" box. It shows a 6-digit code
   (lasts 5 minutes, works once).
2. On the timer: Settings → Connections → **Local Voices (schizo prize)**, type the code, **Pair**. It shows how many
   Chatterbox voices it found. (Or copy the link from the same box, `http://<pc>:7861/#k=...`, paste it, **Connect**.)
3. **Read the schizo prize in Local Voices** is the switch. It can be flipped mid-prize, from the next line.

While it's on, each line goes to Local Voices' game TTS queue in a random Chatterbox voice (never trained, Tacotron,
game-only or Brian voices) and plays through the normal TTS overlay after any paid TTS, through its word filter. One line
waits there at a time; if chat is faster than the voice, the newest two are kept. If Local Voices can't be reached,
has no Chatterbox voices switched on, or won't take a line, that line and the next ones go to the browser voice until
a check (every minute, or **check again**) finds it working, so the prize is never silent and no line is read twice.
The prize itself (when it runs, for how long, which lines) is unchanged. The timer machine has to be able to reach the
voice PC on port 7861; if it can't, pairing by code uses Local Voices' internet address instead. That address changes
when Local Voices restarts, and the timer finds the new one by itself (paired by code only, not with a pasted link).
Emoji-only lines are skipped. When a prize starts in the browser voice, the dashboard's terminal says why.

## Box profiles that follow the Twitch category

A prize on the Mystery Box tab can belong to a **profile**, and only the prizes in the profile being played (plus the
ones in no profile) can be won. Changing category on Twitch can switch the profile by itself.

1. Settings → Connections → **Twitch — active subs** has to be authorized. If it already is, there's nothing to redo.
2. Settings → **Mystery Box** → *Switch profile with the Twitch category*: search for a category, or **Add current
   category**, and pick the profile it plays.
3. Turn the switch on.

- It switches the mystery box and the wonder box; untick either to leave it alone.
- A category that isn't linked keeps whatever is playing, unless **Any other category** is set to switch to a profile.
  Having no category at all changes nothing.
- A profile picked by hand stays until the category next changes. A reconnect, a restart or a new stream title doesn't
  undo it. A category changed while the timer was down is picked up when it's back.
- Turning it on, or changing which profile the current category plays, applies right away.
- A box that's already spinning finishes on the prizes it started with. Boxes and items people hold aren't touched, and
  nothing here changes the clock.
- Both tabs show the profile in play and whether the category or a person set it. Each switch is a line in the log.
- Michelin boxes have no profiles. During Twitch Plays they're still the ones that open; the mystery and wonder box
  profiles can switch in the background and are ready when it ends.
- Changes come in over the Twitch connection that hears channel points, usually within seconds, and the category is
  also read once a minute in case one was missed. No public address is needed.

## Fourthwall checkout messages (read out loud)

When a buyer fills in "Leave a message" at the Fourthwall checkout, Local Voices can read it on stream:
"*nickname* says, *message*". It uses the order poll the timer already does, so there's no webhook to set up.

1. Pair Local Voices if it isn't yet (section above). The schizo prize's switch doesn't have to be on.
2. On the timer: Settings → Connections → **Fourthwall**, switch on **Read out checkout messages** (off by default).
3. **read a test message** there plays one through the overlay, on stream. It adds no time.

- It goes through the same queue as the schizo prize: a random Chatterbox voice, Local Voices' word filter, the normal
  TTS overlay, after any paid TTS. It's sent about 5 seconds after the purchase alert so the alert's sound finishes first.
- The name is the nickname the buyer typed. If that's blank, or it's an email or the name on their address, it's
  "someone". Links, emails and long numbers in the message aren't read, repeated spam is shortened, and it's cut to
  about 200 characters. The whole message is read in one voice (`voice:` tags don't work here).
- Each order is read once. Orders from before it was switched on, or from while the timer was down, aren't read.
- If Local Voices can't be reached, the message waits and is retried for 30 minutes, then dropped with a line in the
  Terminal. It's never read in the browser voice, because that has no word filter. A timer restart forgets waiting messages.
- The time a purchase adds doesn't change, and orders without a message work as before.

## Michelin boxes (Hell's Slophouse's Twitch Plays)

A third box next to the mystery box and the wonder box (Settings → **Michelin Box**). It spins on the same
**/mysterybox** source with the same reel, in a kitchen look (Michelin stars, a checked rail, plate tiles), and has its
own wallet and its own chat command, `!mib` (`!mib open`, and `!mib` or `!mib count` for what you hold; mods get give / take / stop / test, and the
Terminal takes `mib …`). Its items are Hell's Slophouse's kitchen events: Nyquil Gordon, Cursed Recipe, Nice Gordon,
Buzz Lightyear: Wired, Ray Gun, Extra Time, Laxative Round, Surprise Delivery and more. Each has a rarity, a switch, a length
(for Extra Time, how much time it adds), a name, a line under the name, art and a sound, all on the tab.

- **Which boxes are on.** While the game says its kitchen is open (the stream is in Twitch Plays), Michelin boxes are on and
  mystery and wonder boxes are off. The rest of the time it's the other way round. The game says so on every read of
  the timer (every few seconds, game 0.8.5 and newer). A game that stops reading counts as closed after 90 seconds, so
  the timer always falls back to ordinary mystery boxes. The tab can also force it **On** or **Off**. Boxes people hold
  are never touched: they keep being earned and banked and wait for their half of the stream.
- **What a box does.** The item it lands on goes to the game, which runs that event with the viewer who opened it. If the
  kitchen can't run it (busy for 8 minutes, nobody who can give birth), or the game never picks it up (3 minutes), the
  box goes back to the opener's wallet and the bot says so. One box goes to the kitchen at a time.
- **What earns one.** The game's own box rewards (a perfect plate, the episode MVP, the break's top helper, `!mib buy` with
  game credit) put a box in the viewer's wallet here. Raffles, drops, box games and timed events can pay Michelin boxes:
  pick it as their box kind. **Gifted subs** earn Michelin boxes during Twitch Plays and mystery
  boxes the rest of the time; the subs per box, the batch/cumulative mode and the mystery box's own gift switch stay on
  the Mystery Box tab. Switch it off on the Michelin Box tab and they earn mystery boxes during Twitch Plays too.
- **Weapons.** The box can also land on the timer's own prizes. **Weapon items** (ray gun shots, thunder gun, fuck you gun,
  first aid, ice staff, monkey bomb, PHD Flopper) give charges into the *same* stock the mystery box fills. **Event
  items** (nuke, time bomb, hot potato) run in the kitchen. During Twitch Plays every held weapon works **only in the
  kitchen**: `!raygun name` benches that cook instead of timing them out, `!icestaff` plants a donation-streak bomb on
  the pass instead of freezing the timer, and so on. Hell's Slophouse's desk has the bench lengths (Timer weapons). A
  PHD Flopper blocks the next kitchen hit too (the thunder gun goes through it, as in chat). A weapon the kitchen can't
  use (nobody by that name in it) is handed back. Outside Twitch Plays the weapons work exactly as before.
- The switch **Michelin boxes on** turns the whole feature off: nothing switches over, and `!mib` is left to the game.

The game's side: `GET /api/slophouse/timer?open=1|0&v=<version>` (the read it already makes) reports the kitchen and gets
`michelin: {managed, live, command, opens: [...]}` back. `POST /api/slophouse/michelin` with the same key and
`{"id","state":"taken"|"started"|"refund","why"}` reports on a box or a weapon (`opens` items with `kind:"weapon"`, a
`target` and `blocked`), `{"shield":{"id","login"}}` spends a PHD Flopper (the read lists holders in `shields`), or
`{"grant":{"id","login","name","n","why"}}` puts boxes in a viewer's wallet (each grant id counts once; 409 means Michelin boxes are off here and the game keeps the box).

## Hell's Slophouse (game time, added automatically)

The game works out the subathon time chat earns (tips, mystery boxes) and sends it here as it's earned, so
nobody copies it over by hand. Each bit of time is added once: the game retries anything that didn't get through,
and the timer ignores a repeat it has already added. Caps and stop at zero apply like they do to a donation. Game time never sets off a prize (bonfire sale, double
time, drops, timebomb), and nothing about the mystery boxes changes.
From game 0.8.2 the game also reads the timer back, so its desk and moderator link show the real timer counting.

**On the timer** (Settings → Connections → Hell's Slophouse):

1. Press **Set up**. That makes a key and switches the link on.
2. Copy the **Address**. It's the address the dashboard is open at plus `/api/slophouse/time?key=<key>` (click it to
   reveal the key; it's hidden because this page is often on stream).

**On the game PC** (the desk, `http://127.0.0.1:11300/desk` → Time to settle this week → Live timer link). This works on
the game versions already out (0.8.0, 0.8.1); no game update is needed:

1. If the box above shows time still owed, press **I added it to the timer** first if you already added it by hand.
2. Timer: **Live**. How it gets there: **The game sends it to an address on my side**.
3. Address: the one you copied. Method: **POST**. Body: **blank**. **Save timer link**.
4. **Send a test**. The Connections tab shows "Last test from the desk" (tests never change the clock). If it doesn't
   arrive, the game PC can't reach that address: use the timer machine's own address instead, port 3080 (the front
   end, which forwards `/api/slophouse` to the backend) or 3003 (the backend directly), same path and `?key=`.

Game 0.8.2 and newer can also take the address without `?key=` and the key in the desk's **Timer key** box, and then
show this timer live on the game's desk and moderator link.

Switching the link off on the timer makes the game hold the time it earns and send it once it's back on. **new key**
stops the old key at once; paste the new one into the desk.

For other tools: `POST /api/slophouse/time` with `Authorization: Bearer <key>` (or `?key=<key>`) and the game's event JSON
(`{"id":42,"seconds":38,"by":"name","reason":"…","at":"…"}`) adds time; `GET /api/slophouse/timer` with the same
header returns `{"timer":{"remainingMs","paused","boost","stoppedAtZero",…},"events":[…]}`; `events` is a read-only list of the
last 100 things the timer did (`add`, `double`, `freeze`, `resume`, `box`, `schizo`). Both answer on the backend's port 3003
and, through the front end, on 3080.

