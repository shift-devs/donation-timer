// the chat seam: everything this app SAYS or DOES in twitch chat, and the roster of who is talking.
//
// reading chat needs no identity — tmi.js connects anonymously and that's what platforms/twitch.ts does. but
// saying something, or timing somebody out, needs an account, and timing out needs that account to be a mod
// in the channel. that's the bot connection (platforms/twitchBot.ts), and until one is authorized everything
// here reports to the dashboard terminal instead of happening, rather than failing silently.
//
// none of it goes through the chat socket. twitch removed moderation commands over IRC in february 2023, so
// a "/timeout" sent down it is simply ignored now; it has to be helix. messages go the same way for the sake
// of one credential path (see the note in twitchBot.ts).
//
// callers ask for what they want — say this, time that person out — and never touch a client or a token, so
// none of the above is visible from the prizes that use it.

import { TimerUserSession } from "./types";
import { emitTerminal, emitSync } from "./bus";
import { Ledger, ledgerCount, ledgerGrant } from "./ledger";
import { twitchBotReady, botSay, botAnnounce, botTimeout, resolveUserIds, reportBotError, describeError } from "./platforms/twitchBot";

const MAX_CHATTERS = 2000;       // roster ceiling; the oldest are dropped past it
const MAX_TIMEOUT_SEC = 24 * 3600; // twitch's own ceiling for a timeout is 2 weeks; this is ours (the fuck you gun's day)
// how far back somebody must have spoken to count as "in chat right now". a minute is too short (plenty of
// people are reading, not typing) and an hour is too long (it would sweep up people who left before the
// stream's last break).
export const ACTIVE_WINDOW_MS = 10 * 60 * 1000;
// how long somebody stays on the roster after they last typed. longer than the active window, so "!raygun
// random" can reach back further than the prizes that act on chat right now.
export const ROSTER_KEEP_MS = 60 * 60 * 1000;

// say something in chat. with no bot authorized this lands on the dashboard terminal, where the operator can
// read it out — which is worth more than silently dropping it.
export function chatSay(session: TimerUserSession, message: string){
    const text = String(message || "").slice(0, 450); // twitch cuts a message off around 500
    if (!text)
        return;
    if (!twitchBotReady(session)){
        emitTerminal(session.userId, `CHAT (would say): ${text}`);
        return;
    }
    // nothing awaits this: a chat line is not worth holding up the prize, the sub handler or the reel that
    // triggered it, and a failure has somewhere to go on its own
    botSay(session, text).catch((err) => reportBotError(session, "saying something in chat", err));
}

// say something as an announcement — twitch's highlighted /announce line — so it stands out from the chatter
// around it. same contract as chatSay: to the terminal without a bot, fired and not awaited with one. if
// twitch won't take it as an announcement (see botAnnounce) it still goes out as a plain message.
export function chatAnnounce(session: TimerUserSession, message: string, color = "primary"){
    const text = String(message || "").slice(0, 450);
    if (!text)
        return;
    if (!twitchBotReady(session)){
        emitTerminal(session.userId, `CHAT (would announce): ${text}`);
        return;
    }
    botAnnounce(session, text, color).catch((err) => reportBotError(session, "announcing in chat", err));
}

// ---------------------------------------------------------------------------
// timeout shields (the "PHD Flopper" prize)
// ---------------------------------------------------------------------------
//
// a viewer holding a shield shrugs off the next timeout the bot would have given them — a nuke, a ray gun
// shot, an infection, a hot potato, a vote. it lives HERE, at the one door every timeout goes through, so a
// game added later is covered without having to know shields exist.
//
// only spent when the timeout would really have happened: no bot connected means nothing was going to land,
// and a mod can't be timed out anyway (twitch refuses), so neither costs a shield.

export function shieldLedger(session: TimerUserSession): Ledger {
    return session.shields || (session.shields = {});
}

// what chat calls it — the prize's own name, so the line in chat matches the word on the reel
function shieldName(session: TimerUserSession): string {
    const mb = session.mysteryBoxSettings;
    const wb = session.wonderBoxSettings;
    const prizes: any[] = (mb && Array.isArray(mb.prizes) ? mb.prizes : []).concat(wb && Array.isArray(wb.prizes) ? wb.prizes : []);
    const p = prizes.find((x: any) => x && x.effect && x.effect.kind === "shield" && x.name);
    return p ? p.name : "timeout shield";
}

// spend one of their shields if they have one. true = the timeout is blocked; the block is said in chat.
function spendShield(session: TimerUserSession, login: string): boolean {
    const held = shieldLedger(session);
    if (ledgerCount(held, login) < 1)
        return false;
    const roster = chatters(session)[login];
    if (roster && roster.mod)
        return false; // twitch was going to refuse it anyway — don't burn their shield on nothing
    const row = held[login];
    const name = (row && row.name) || (roster && roster.name) || login;
    const left = ledgerGrant(held, login, row && row.name, -1);
    emitSync(session.userId);
    const what = shieldName(session);
    emitTerminal(session.userId, `SHIELD — ${name}'s ${what} blocked a timeout${left ? ` (${left} left)` : ""}.`, true);
    chatSay(session, `${what}! @${name} shrugged off the timeout.${left ? ` ${left} more block${left === 1 ? "" : "s"} left.` : " That was their last one."}`);
    return true;
}

// time a batch of people out. taken as a batch rather than one at a time because helix works in user IDS,
// not logins — resolving them is one request for up to a hundred people, against one per person.
// returns what was attempted; the caller does the reporting, since one terminal line per person during a
// nuke would bury everything else.
export async function chatTimeoutMany(session: TimerUserSession, logins: string[], seconds: number, reason: string): Promise<number> {
    const secs = Math.min(MAX_TIMEOUT_SEC, Math.max(1, Math.trunc(seconds)));
    const clean = logins.map((l) => String(l || "").replace(/^@/, "").trim().toLowerCase()).filter(Boolean);
    if (!clean.length || !twitchBotReady(session))
        return 0;
    let done = 0;
    try {
        const ids = await resolveUserIds(session, clean);
        for (const login of clean){
            if (ids[login] && spendShield(session, login))
                continue;
            const id = ids[login];
            if (!id)
                continue; // renamed, deleted, or never existed — drop them rather than fail the batch
            try {
                await botTimeout(session, id, secs, reason);
                done++;
            } catch (err: any) {
                // one refusal must not cost the rest of the batch. twitch refuses a mod or the broadcaster
                // with a 400, which is expected enough not to be worth a line of its own.
                if (!(err && err.response && err.response.status === 400))
                    reportBotError(session, `timing out ${login}`, err);
            }
        }
    } catch (err) {
        reportBotError(session, "timing out a batch of chatters", err);
    }
    return done;
}

// one person, with a reason when it doesn't work. the batch version above swallows refusals because a nuke
// has thirty of them and nobody wants thirty lines; a ray gun shot is a single deliberate act by a viewer
// who spent something on it, so it owes them an answer — and lets the caller hand the charge back.
// `blocked` = it would have landed, but they spent a shield on it.
// `ignoreShield`: for first aid, whose 1 second "timeout" is a heal — it mustn't use up the target's shield — and
// for the guns that shoot through one.
export async function chatTimeoutOne(session: TimerUserSession, login: string, seconds: number, reason: string, ignoreShield = false): Promise<{ ok: boolean, message: string, blocked?: boolean }> {
    const who = String(login || "").replace(/^@/, "").trim().toLowerCase();
    const secs = Math.min(MAX_TIMEOUT_SEC, Math.max(1, Math.trunc(seconds)));
    if (!who)
        return { ok: false, message: "nobody was named" };
    if (!twitchBotReady(session))
        return { ok: false, message: "there's no bot account connected" };
    try {
        const ids = await resolveUserIds(session, [who]);
        if (!ids[who])
            return { ok: false, message: `there's nobody on Twitch called ${who}` };
        if (!ignoreShield && spendShield(session, who))
            return { ok: false, message: `${who} blocked it`, blocked: true };
        await botTimeout(session, ids[who], secs, reason);
        return { ok: true, message: "" };
    } catch (err: any) {
        // twitch refuses a moderator or the broadcaster with a 400, which isn't a fault worth reporting as
        // one — it's the answer to the question
        if (err && err.response && err.response.status === 400)
            return { ok: false, message: `${who} can't be timed out` };
        reportBotError(session, `timing out ${who}`, err);
        return { ok: false, message: describeError(err) };
    }
}

// whether a batch of timeouts will actually happen, so the caller can say which it is
export function canTimeout(session: TimerUserSession): boolean {
    return twitchBotReady(session);
}

// ---------------------------------------------------------------------------
// who is in chat right now
// ---------------------------------------------------------------------------
//
// built from the messages we already read, because there is no reliable way to ask: twitch's viewer list
// endpoint is gone for third parties, and the JOIN/PART membership events only cover small channels and lag
// badly. so "active chatter" means what it says — somebody who has actually typed recently — which is also
// the fairer definition for a prize that punishes chat.
//
// transient, like a firesale run: a restart empties it and the next few minutes of chat fill it back in.

export function chatters(session: TimerUserSession): { [login: string]: { name: string, t: number, mod: boolean } } {
    if (!session.chatters || typeof session.chatters !== "object")
        session.chatters = {};
    return session.chatters;
}

export function recordChatter(session: TimerUserSession, login: string, displayName: string, isMod: boolean){
    const key = String(login || "").toLowerCase().trim();
    if (!key)
        return;
    const list = chatters(session);
    list[key] = { name: String(displayName || login).slice(0, 25), t: Date.now(), mod: !!isMod };
    if (Object.keys(list).length <= MAX_CHATTERS)
        return;
    // over the ceiling: drop the ones who spoke longest ago, since they're the least likely to still be here
    const stale = Object.keys(list).sort((a, b) => list[a].t - list[b].t);
    for (const k of stale.slice(0, stale.length - MAX_CHATTERS))
        delete list[k];
}

// everyone who has spoken inside the window and can actually be timed out. MODS AND THE BROADCASTER ARE
// LEFT OUT on purpose: twitch refuses a timeout on them, so counting them would make "half of chat" a lie —
// the prize would report ten and hit six.
export function activeChatters(session: TimerUserSession, windowMs = ACTIVE_WINDOW_MS): string[] {
    const list = chatters(session);
    const cutoff = Date.now() - windowMs;
    return Object.keys(list).filter((k) => list[k].t >= cutoff && !list[k].mod);
}

// the login behind a DISPLAY name, for anyone who has spoken. twitch's own autocomplete inserts the display
// name, which for most accounts is the login with different capitals — but an account with a localised name
// ("さくら" for the login "sakura123") has no relationship between the two at all, and typing what chat
// actually shows you would otherwise always miss.
export function chatterByDisplayName(session: TimerUserSession, name: any): string {
    const want = String(name || "").trim().toLowerCase();
    if (!want)
        return "";
    const list = chatters(session);
    for (const login of Object.keys(list))
        if (String(list[login].name || "").trim().toLowerCase() === want)
            return login;
    return "";
}

export function chatterName(session: TimerUserSession, login: string): string {
    const row = chatters(session)[String(login || "").toLowerCase()];
    return (row && row.name) || login;
}

// drop everyone who has gone quiet, so a session that has been up for weeks isn't carrying a roster of
// people who left on day one. called from the roster write path, which is the only thing that grows it.
export function pruneChatters(session: TimerUserSession, windowMs = ACTIVE_WINDOW_MS){
    const list = chatters(session);
    const cutoff = Date.now() - windowMs;
    for (const k of Object.keys(list))
        if (list[k].t < cutoff)
            delete list[k];
}
