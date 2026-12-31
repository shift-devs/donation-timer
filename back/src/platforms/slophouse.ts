import crypto from "crypto";
import { TimerUserSession, TimerEvent } from "../types";
import { CHAT_CMD_MAX_TIME } from "../config";
import { emitSync, emitTerminal } from "../bus";
import { isStoppedAtZero, timerPauseView, timeBoostView } from "../timer";
import { feedEvents, observeState } from "./slophouseFeed";
import { noteGameOpen, michelinLive, michelinForGame, miSettings, michelinChatCommand } from "../michelin";
import { grantMysteryBox, settleMichelinOpen, pushMysteryBox, expireMichelinOpens, spendShieldForGame } from "../mysterybox";
import { chatSay } from "../chat";

// Hell's Slophouse: the overnight chat cooking game. chat earns subathon time in it (tips from plates, mystery
// boxes), and its "live timer link" hands that time over as it's earned instead of somebody copying a number off
// the game's desk by hand.
//
// the game PUSHES here: it only listens on its own machine's loopback, so the timer can't ask it for anything.
// one request per event, oldest first, one at a time:
//
//     POST /api/slophouse/time
//     Authorization: Bearer <the key from the Connections tab>
//     {"type":"add_time","id":42,"seconds":38,"minutes":0.6,"reason":"tips from a, b","by":"a",
//      "week":"2026-12-09","at":"2026-12-12T02:31:07.120Z"}
//
// any 2xx means "the timer has it" and the game marks it settled; anything else and it keeps the time and sends the
// SAME event again later (2s, 4s, 8s ... a minute). so the two things this file has to get right are:
//   - never add one event twice: retries carry the same id, so a seen id answers 200 and adds nothing.
//   - never answer 2xx for time that wasn't taken for a reason the operator would want fixed (link switched off,
//     bad event). those answer non-2xx so the game holds on to the time until it can land.
// a timer stopped at zero, or sitting at its cap, is NOT one of those: that's the owner's own rule, and it applies
// to game time exactly the way it applies to a donation.
//
// game time is plain time: it never counts as a contribution, so no bonfire sale, double time prize, drop or
// timebomb reacts to it. the prize systems stay exactly as they are; this only carries the game's time over.

const MAX_SEEN = 2000;   // remembered event keys. the game sends one event per ~10s, so this is hours of retries
const MAX_TEXT = 120;
const MAX_BODY = 16 * 1024;

export type SlophouseConfig = {
    enabled: boolean
    // the shared key: generated here, pasted into the game desk's "Timer key". it is the only thing that says
    // which timer a request is for, so it's random, long, and compared in constant time.
    secret: string
    // keys of events already applied, oldest first. persisted with the rest of the connections, in the same row
    // write as the end time, so a restart can't forget an event whose time it kept.
    seen: string[]
};

export function newSlophouseSecret(): string {
    return crypto.randomBytes(24).toString("base64url");
}

export function normalizeSlophouse(raw: any): SlophouseConfig {
    const r = raw && typeof raw === "object" ? raw : {};
    const secret = typeof r.secret === "string" && /^[A-Za-z0-9_-]{16,128}$/.test(r.secret) ? r.secret : "";
    const seen = Array.isArray(r.seen) ? r.seen.filter((k: any) => typeof k === "string" && k.length <= 200) : [];
    return {
        enabled: Boolean(r.enabled) && !!secret,
        secret,
        seen: seen.slice(-MAX_SEEN),
    };
}

function cfgOf(session: TimerUserSession): SlophouseConfig {
    const c = session.connections || (session.connections = {});
    if (!c.slophouse || !Array.isArray(c.slophouse.seen))
        c.slophouse = normalizeSlophouse(c.slophouse);
    return c.slophouse;
}

function cleanText(v: any): string {
    return String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, MAX_TEXT);
}

function secretMatches(given: string, secret: string): boolean {
    if (!given || !secret)
        return false;
    const a = Buffer.from(given);
    const b = Buffer.from(secret);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// the session a key belongs to (several streamers can share one timer server, each with their own key)
export function sessionForKey(sessions: TimerUserSession[], key: string): TimerUserSession | undefined {
    for (const s of sessions){
        const c = s.connections && s.connections.slophouse;
        if (c && secretMatches(key, c.secret))
            return s;
    }
    return undefined;
}

// what the dashboard shows about the link. transient: rebuilt as events arrive, empty again after a restart.
export type SlophouseStatus = {
    lastOkAt: number
    lastError: string
    lastErrorAt: number
    last: { id: string, seconds: number, by: string, reason: string, at: number } | null
    lastTestAt: number
    received: number
    duplicates: number
};

const statuses: { [userId: number]: SlophouseStatus } = {};

export function slophouseStatus(session: TimerUserSession): SlophouseStatus {
    return statuses[session.userId] || (statuses[session.userId] = {
        lastOkAt: 0, lastError: "", lastErrorAt: 0, last: null, lastTestAt: 0, received: 0, duplicates: 0,
    });
}

function fail(session: TimerUserSession, status: number, error: string){
    const st = slophouseStatus(session);
    // the game retries the same event every minute at worst, so only a NEW reason is worth a terminal line
    if (st.lastError !== error)
        emitTerminal(session.userId, `Hell's Slophouse: ${error}`);
    st.lastError = error;
    st.lastErrorAt = Date.now();
    emitSync(session.userId);
    return { status, body: { ok: false, error } };
}

export type SlophouseResult = { status: number, body: any };

// the subathon timer as the game shows it on stream: what's left, whether it's held still or boosted. the game
// counts it down itself between reads; `now` lets it correct for its own clock being off from this server's.
// it's read with the same key the game sends with, and works whether or not adding time is switched on.
export function slophouseClock(session: TimerUserSession, now = Date.now()){
    const pause = timerPauseView(session);
    const boost = timeBoostView(session);
    const st = slophouseStatus(session);
    return {
        now,
        endTime: session.endTime,
        remainingMs: pause ? pause.remainingMs : Math.max(0, session.endTime - now),
        // held still by a prize (a freeze, a timebomb): show the number without counting it down
        paused: pause ? { until: pause.until, reason: pause.reason } : null,
        boost: boost ? { factor: boost.factor, until: boost.until, reason: boost.reason } : null,
        stoppedAtZero: isStoppedAtZero(session),
        capSeconds: session.capSeconds || 0,
        // the game's own time landing, so its screen can say what just went on
        last: st.last ? { id: st.last.id, seconds: st.last.seconds, by: st.last.by, at: st.last.at } : null,
    };
}

// one event from the game, already matched to its session by key. `apply` is the central event handler
// (events.ts); it's a parameter so the rules here can be tested without a database behind the timer.
export function receiveSlophouseEvent(session: TimerUserSession, input: any, apply: (s: TimerUserSession, e: TimerEvent) => void): SlophouseResult {
    const cfg = cfgOf(session);
    if (!cfg.enabled)
        return fail(session, 503, "the link is switched off on the timer's Connections tab, so the game is holding the time until it's back on");
    const e = input && typeof input === "object" ? input : {};

    const id = cleanText(e.id);
    if (!id || id.length > 64)
        return fail(session, 400, "an event arrived without an id, so it can't be checked for repeats");
    const seconds = Number(e.seconds);
    if (!Number.isInteger(seconds) || seconds < 1)
        return fail(session, 400, `event #${id} has no whole number of seconds to add (${cleanText(e.seconds) || "none"})`);
    if (seconds > CHAT_CMD_MAX_TIME)
        return fail(session, 400, `event #${id} asks for ${seconds}s, more than the ${CHAT_CMD_MAX_TIME}s one change may add — add it by hand if it's right`);

    // the id counts up and never repeats on the game's side; `at` is when the game queued it and rides along
    // unchanged on every retry. keying on both means a game whose save was wiped (ids back at 1) is a new stream
    // of events rather than one the timer quietly ignores.
    const key = `${id}@${cleanText(e.at)}`;
    const st = slophouseStatus(session);
    if (cfg.seen.includes(key)){
        st.duplicates++;
        st.lastOkAt = Date.now();
        st.lastError = "";
        emitSync(session.userId);
        return { status: 200, body: { ok: true, duplicate: true, id, timer: slophouseClock(session) } };
    }

    const by = cleanText(e.by);
    const reason = cleanText(e.reason);
    const test = e.test === true || e.test === "true";
    // mark it seen BEFORE applying: the handler contains its own failures and never throws, and an event that
    // fails inside it must not be re-applied by the retry either
    cfg.seen.push(key);
    if (cfg.seen.length > MAX_SEEN)
        cfg.seen.splice(0, cfg.seen.length - MAX_SEEN);

    st.received++;
    st.lastOkAt = Date.now();
    st.lastError = "";
    if (!session.lastEventAt)
        session.lastEventAt = {};
    session.lastEventAt.slophouse = st.lastOkAt;

    // the desk's "Send a test" button: proves the address and the key, and never touches the clock (the game
    // doesn't count it as owed time either)
    if (test){
        st.lastTestAt = st.lastOkAt;
        emitTerminal(session.userId, `Hell's Slophouse: test #${id} received (${seconds}s, not added). The link works.`, true);
        emitSync(session.userId);
        return { status: 200, body: { ok: true, test: true, id } };
    }

    st.last = { id, seconds, by, reason, at: st.lastOkAt };
    const label = `${reason || (by ? `time from ${by}` : "game time")} (game #${id})`;
    apply(session, {
        platform: "slophouse",
        kind: "time",
        seconds,
        from: by,
        contribution: false,
        label,
    });
    emitSync(session.userId);
    return { status: 200, body: { ok: true, id, seconds, timer: slophouseClock(session) } };
}

// ---------------------------------------------------------------------------
// http
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// michelin boxes (michelin.ts): the game reporting on a box it was handed, or handing a viewer a box
// ---------------------------------------------------------------------------
//
//     POST /api/slophouse/michelin   (same key)
//     {"id":"<a box's id from the timer read>","state":"taken"|"started"|"refund","why":"..."}
//     {"grant":{"id":"<the game's own id for it>","login":"ann","name":"Ann","n":1,"why":"perfect plate"}}
//
// a grant is the game's own michelin box triggers (a perfect plate, the episode's MVP, !mib buy) putting the box in
// the timer's wallet instead of the game's. retried with the same id until it lands, so each id counts once. 409 =
// the timer isn't running michelin boxes (switched off on its tab): the game keeps the box itself.
//
//     {"mystery":{"id":"<the game's own id for it>","login":"ann","name":"Ann","n":3,"why":"Gassy Show #1"}}
//
// a prize paid in MYSTERY boxes (the clip show's top three), into the same wallet as every other mystery box. its own
// key rather than a flag on "grant", so a timer without this refuses it instead of handing out michelin boxes.

const LOGIN = /^[a-zA-Z0-9_]{1,25}$/;

export function receiveSlophouseMichelin(session: TimerUserSession, input: any): SlophouseResult {
    const e = input && typeof input === "object" ? input : {};
    // {"shield":{"id","login"}}: one of the game's own hits (a nuke, a monkey bomb, the hot potato, LeMickey) met a PHD
    // Flopper: spend it. once per id. spent:false = they had none left, so the hit lands.
    if (e.shield && typeof e.shield === "object"){
        const id = cleanText(e.shield.id);
        const login = String(e.shield.login || "").trim().replace(/^@/, "");
        if (!id || id.length > 64 || !LOGIN.test(login))
            return { status: 400, body: { ok: false, error: "a shield use needs an id and a twitch login" } };
        const cfg = cfgOf(session);
        const key = `mib-shield:${id}`;
        if (cfg.seen.includes(key))
            return { status: 200, body: { ok: true, duplicate: true, id } };
        cfg.seen.push(key);
        if (cfg.seen.length > MAX_SEEN)
            cfg.seen.splice(0, cfg.seen.length - MAX_SEEN);
        return { status: 200, body: { ok: true, id, spent: spendShieldForGame(session, login) } };
    }
    if (e.mystery && typeof e.mystery === "object"){
        const g = e.mystery;
        const id = cleanText(g.id);
        const login = String(g.login || "").trim().replace(/^@/, "");
        const n = Number(g.n === undefined ? 1 : g.n);
        if (!id || id.length > 64 || !LOGIN.test(login) || !Number.isInteger(n) || n < 1 || n > 10)
            return { status: 400, body: { ok: false, error: "a mystery box prize needs an id, a twitch login and 1 to 10 boxes" } };
        const cfg = cfgOf(session);
        const key = `mb-grant:${id}`;
        if (cfg.seen.includes(key))
            return { status: 200, body: { ok: true, duplicate: true, id } };
        cfg.seen.push(key);
        if (cfg.seen.length > MAX_SEEN)
            cfg.seen.splice(0, cfg.seen.length - MAX_SEEN);
        const name = cleanText(g.name).slice(0, 25) || login;
        const why = cleanText(g.why).slice(0, 60) || "won in Hell's Slophouse";
        const held = grantMysteryBox(session, login, name, n, why);
        chatSay(session, `@${login} won ${n === 1 ? "a mystery box" : `${n} mystery boxes`} (${why})! ${n === 1 ? "It's" : "They're"} in your wallet${held > n ? ` (${held} held)` : ""}.`);
        return { status: 200, body: { ok: true, id, held } };
    }
    if (e.grant && typeof e.grant === "object"){
        const g = e.grant;
        const mi = miSettings(session);
        if (!mi.enabled)
            return { status: 409, body: { ok: false, managed: false, error: "Michelin boxes are switched off on the timer: keep the box in the game" } };
        const id = cleanText(g.id);
        const login = String(g.login || "").trim().replace(/^@/, "");
        const n = Number(g.n === undefined ? 1 : g.n);
        if (!id || id.length > 64)
            return { status: 400, body: { ok: false, error: "a box grant needs an id" } };
        if (!LOGIN.test(login))
            return { status: 400, body: { ok: false, error: "a box grant needs the viewer's twitch login" } };
        if (!Number.isInteger(n) || n < 1 || n > 10)
            return { status: 400, body: { ok: false, error: "a box grant is 1 to 10 boxes" } };
        const cfg = cfgOf(session);
        const key = `mib-grant:${id}`;
        if (cfg.seen.includes(key))
            return { status: 200, body: { ok: true, duplicate: true, id } };
        cfg.seen.push(key);
        if (cfg.seen.length > MAX_SEEN)
            cfg.seen.splice(0, cfg.seen.length - MAX_SEEN);
        const name = cleanText(g.name).slice(0, 25) || login;
        const why = cleanText(g.why).slice(0, 60) || "earned in Hell's Slophouse";
        const held = grantMysteryBox(session, login, name, n, why, "michelin");
        const command = michelinChatCommand(session);
        // (owner 2026-12-17: "it should say in chat when someone wins a box") chat hears about it, not only the game screen
        chatSay(session, boxWinLine(login, n, why, held, command, michelinLive(session)));
        return { status: 200, body: { ok: true, id, held, command } };
    }
    const id = cleanText(e.id);
    if (!id)
        return { status: 400, body: { ok: false, error: "say which box (id) and what happened to it (state)" } };
    const r = settleMichelinOpen(session, id, String(e.state || ""), cleanText(e.why));
    return { status: r.ok ? 200 : 400, body: { ...r, id } };
}

// the chat line for a box the game handed out: who, why, and the command that opens it right now
export function boxWinLine(login: string, n: number, why: string, held: number, command: string, live = true): string {
    const box = n === 1 ? "a Michelin box" : `${n} Michelin boxes`;
    return `@${login} won ${box} (${why})! ${live ? `Type !${command} open to use it` : `${n === 1 ? "It opens" : "They open"} once Twitch Plays is back`}${held > n ? ` (${held} held)` : ""}.`;
}

export const SLOPHOUSE_MICHELIN_PATH = "/api/slophouse/michelin";
// the game's chat replies (TTS Michelin stars "!ms", its Michelin box lookups), said by quicksterbot instead of the game's
// own bot account (owner 2026-12-17: "include the !ms stuff with quicksterbot"). Only the game's own reply kinds, each
// one @ the viewer it answers, no links and no commands but its own, rate-limited: the key can't make the bot say anything.
export const SLOPHOUSE_SAY_PATH = "/api/slophouse/say";
const SAY_KINDS = new Set(["mib-status", "mib-result", "mib-failure", "michelin-open", "star-check", "star-queued", "star-blocked", "star-played", "drops-status"]);
const SAY_PER_LOGIN_MS = 8000, SAY_PER_MINUTE = 20;
const sayState: { [userId: number]: { ids: string[], at: number[], last: { [login: string]: number } } } = {};
export function receiveSlophouseSay(session: TimerUserSession, e: any, now = Date.now()): { status: number, body: any } {
    const id = String(e?.id ?? "").replace(/[^\w-]/g, "").slice(0, 40);
    const kind = String(e?.kind ?? "");
    const login = String(e?.login ?? "").toLowerCase();
    const text = String(e?.text ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
    if (!SAY_KINDS.has(kind))
        return { status: 400, body: { ok: false, error: "not one of the game's reply kinds" } };
    if (!/^[a-z0-9_]{1,25}$/.test(login) || !text || text.length > 300)
        return { status: 400, body: { ok: false, error: "say who it answers (login) and the line (text, up to 300 characters)" } };
    const lower = text.toLowerCase();
    if (!lower.startsWith("@" + login + " ") && !lower.startsWith("@" + login + "'s "))
        return { status: 400, body: { ok: false, error: "a reply starts with @ the viewer it answers" } };
    if (/https?:|www\.|\.(?:com|net|org|gg|tv|ly)\b/i.test(text) || /(?:^|\s)[!/.](?!(?:ms|mib|mb)\b)[a-z]/i.test(text.slice(login.length + 2)))
        return { status: 400, body: { ok: false, error: "no links or commands but the game's own (!ms, !mib, !mb)" } };
    const st = sayState[session.userId] || (sayState[session.userId] = { ids: [], at: [], last: {} });
    if (id && st.ids.includes(id))
        return { status: 200, body: { ok: true, duplicate: true } };
    st.at = st.at.filter((t) => now - t < 60000);
    if (st.at.length >= SAY_PER_MINUTE || now - (st.last[login] ?? -Infinity) < SAY_PER_LOGIN_MS)
        return { status: 429, body: { ok: false, error: "too many replies right now" } };
    st.at.push(now); st.last[login] = now;
    if (id){ st.ids.push(id); if (st.ids.length > 200) st.ids.splice(0, st.ids.length - 200); }
    chatSay(session, text);
    return { status: 200, body: { ok: true } };
}
export const SLOPHOUSE_PATH = "/api/slophouse/time";
export const SLOPHOUSE_TIMER_PATH = "/api/slophouse/timer";

function bearer(req: any, query: URLSearchParams): string {
    const h = String((req.headers && req.headers.authorization) || "");
    const m = /^Bearer\s+(.+)$/i.exec(h.trim());
    // the game can also be set up with GET and placeholders in the address, where a header still comes along;
    // ?key= is for hand testing with a browser or curl
    return m ? m[1].trim() : (query.get("key") || "");
}

function readBody(req: any): Promise<string> {
    return new Promise((resolve, reject) => {
        let size = 0;
        const parts: Buffer[] = [];
        req.on("data", (c: Buffer) => {
            size += c.length;
            if (size > MAX_BODY){
                reject(new Error("body too large"));
                req.destroy();
                return;
            }
            parts.push(c);
        });
        req.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
        req.on("error", reject);
    });
}

function reply(res: any, r: SlophouseResult){
    res.writeHead(r.status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(r.body));
}

// the http side: find whose key it is, read the event (JSON body, or the query string for a GET), hand it on
export async function handleSlophouseHttp(req: any, res: any, sessions: TimerUserSession[], apply: (s: TimerUserSession, e: TimerEvent) => void){
    try {
        const u = new URL(req.url || "/", "http://timer");
        if (u.pathname === SLOPHOUSE_TIMER_PATH){
            if (req.method !== "GET")
                return reply(res, { status: 405, body: { ok: false, error: "use GET" } });
            const s = sessionForKey(sessions, bearer(req, u.searchParams));
            if (!s || s.loggedOut)
                return reply(res, { status: 401, body: { ok: false, error: "unknown key" } });
            // the clock, and what the timer has been doing lately (slophouseFeed.ts) for the game to react to. the
            // game keeps its own list of the ids it has seen; this just hands over the last hundred.
            observeState(s);
            // the game says whether its kitchen is open (twitch plays), which is what switches michelin boxes on
            // and mystery boxes off (michelin.ts). a game too old to say leaves it as it was.
            if (noteGameOpen(s, u.searchParams.get("open"), u.searchParams.get("v"), Date.now(), u.searchParams.get("tv"), u.searchParams.get("game"))){
                pushMysteryBox(s);
                emitSync(s.userId);
            }
            expireMichelinOpens(s);
            return reply(res, { status: 200, body: { ok: true, timer: slophouseClock(s), events: feedEvents(s.userId), michelin: michelinForGame(s) } });
        }
        if (u.pathname === SLOPHOUSE_SAY_PATH){
            if (req.method !== "POST")
                return reply(res, { status: 405, body: { ok: false, error: "use POST" } });
            const s = sessionForKey(sessions, bearer(req, u.searchParams));
            if (!s || s.loggedOut)
                return reply(res, { status: 401, body: { ok: false, error: "unknown key" } });
            let input: any = {};
            try {
                const text = await readBody(req);
                input = text.trim() ? JSON.parse(text) : {};
            } catch {
                return reply(res, { status: 400, body: { ok: false, error: "the body isn't JSON" } });
            }
            return reply(res, receiveSlophouseSay(s, input));
        }
        if (u.pathname === SLOPHOUSE_MICHELIN_PATH){
            if (req.method !== "POST")
                return reply(res, { status: 405, body: { ok: false, error: "use POST" } });
            const s = sessionForKey(sessions, bearer(req, u.searchParams));
            if (!s || s.loggedOut)
                return reply(res, { status: 401, body: { ok: false, error: "unknown key" } });
            let input: any = {};
            try {
                const text = await readBody(req);
                input = text.trim() ? JSON.parse(text) : {};
            } catch {
                return reply(res, { status: 400, body: { ok: false, error: "the body isn't JSON" } });
            }
            return reply(res, receiveSlophouseMichelin(s, input));
        }
        if (u.pathname !== SLOPHOUSE_PATH)
            return reply(res, { status: 404, body: { ok: false, error: "not found" } });
        if (req.method !== "POST" && req.method !== "GET")
            return reply(res, { status: 405, body: { ok: false, error: "use POST (or GET)" } });
        const session = sessionForKey(sessions, bearer(req, u.searchParams));
        if (!session || session.loggedOut)
            return reply(res, { status: 401, body: { ok: false, error: "unknown key: copy the key from the timer's Connections tab into the game desk's Timer key" } });
        let input: any = {};
        if (req.method === "POST"){
            const text = await readBody(req);
            try {
                input = text.trim() ? JSON.parse(text) : {};
            } catch {
                return reply(res, fail(session, 400, "the game sent a body that isn't JSON: leave the desk's Body field blank"));
            }
        } else {
            for (const [k, v] of u.searchParams)
                if (k !== "key")
                    input[k] = v;
        }
        reply(res, receiveSlophouseEvent(session, input, apply));
    } catch (err: any) {
        console.log("Hell's Slophouse request failed:", err);
        try {
            reply(res, { status: 500, body: { ok: false, error: "server error" } });
        } catch {}
    }
}
