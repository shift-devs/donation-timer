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

## Local Voices (the schizo prize's voice)

The schizo prize can read chat in Local Voices (the TTS app on the voice PC, the one bits/tips/resub TTS already goes
through) instead of the mystery box source's built-in browser voice. Every stream, not only Hell's Slophouse nights.

1. On the voice PC, open the Local Voices dashboard and copy the game link from its "Slopscape 2 game link" box
   (`http://<pc>:7861/#k=...`).
2. On the timer: Settings → Connections → **Local Voices (schizo prize)**, paste it, **Connect**. It shows how many
   Chatterbox voices it found.
3. **Read the schizo prize in Local Voices** is the switch. It can be flipped mid-prize, from the next line.

While it's on, each line goes to Local Voices' game TTS queue in a random Chatterbox voice (never trained, Tacotron,
game-only or Brian voices) and plays through the normal TTS overlay after any paid TTS, through its word filter. One line
waits there at a time; if chat is faster than the voice, the newest two are kept. If Local Voices can't be reached,
has no Chatterbox voices switched on, or won't take a line, that line and the next ones go to the browser voice until
a check (every minute, or **check again**) finds it working, so the prize is never silent and no line is read twice.
The prize itself (when it runs, for how long, which lines) is unchanged. The timer machine has to be able to reach the
voice PC on port 7861 (or use Local Voices' internet link from its dashboard instead).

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

