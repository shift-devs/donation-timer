import { TimerUserSession } from "../types";
import { emitSync, emitTerminal, reportError } from "../bus";
import { callLocalVoices, checkLocalVoices, localVoicesConfig, localVoicesStatus, pickVoice } from "./localVoices";

// reads out the message a buyer leaves at the fourthwall checkout ("Leave a message for ..."). fourthwall hands it
// over on the order itself (OrderV1's `message` and `username`), so it arrives with the order poll that already runs.
//
// it's spoken by local voices, through the same game TTS queue as the schizo prize: its word filter, its history,
// the normal TTS overlay, after any paid TTS. there is deliberately no browser-voice fallback. a schizo line has
// already been through twitch's chat filter, but this is raw text from a checkout form and nothing else checks it.
// so if local voices can't be reached the message waits and is tried again, and is dropped after a while.
//
// only the nickname the buyer typed is ever used. their email, address and real name are never read out, logged
// or shown from here.

export type FwMessagesConfig = {
    on: boolean
    seen: string[]     // order ids already dealt with, oldest first. saved, so a restart can't repeat one
};

export type FwMessagesStatus = {
    waiting: number
    read: number
    error: string      // why the waiting messages aren't being read right now
    last: { by: string, at: number, result: string } | null
};

const SEEN_KEEP = 200;
const MAX_NAME = 25;
const MAX_MESSAGE = 200;      // with the name and voice tag, inside the 256 characters local voices takes
const MAX_WAITING = 50;

export const timing = {
    afterAlertMs: 5000,       // lets the purchase alert's sound finish first
    retryMs: 15_000,          // local voices didn't take it: try again
    followMs: 1500,           // how often a line waiting at local voices is looked at
    followMaxMs: 120_000,     // stop waiting on a line it never moves on from
    freshMs: 60_000,          // how long a check of local voices counts
    giveUpMs: 30 * 60_000,    // a message older than this isn't worth reading any more
};

export function normalizeFwMessages(raw: any): FwMessagesConfig {
    const r = raw && typeof raw === "object" ? raw : {};
    return {
        on: r.on === true,
        seen: (Array.isArray(r.seen) ? r.seen : [])
            .filter((id: any) => typeof id === "string" && id && id.length <= 100)
            .slice(-SEEN_KEEP),
    };
}

function cfgOf(session: TimerUserSession): FwMessagesConfig {
    const c = session.connections || (session.connections = {});
    if (!c.fwMessages || !Array.isArray(c.fwMessages.seen))
        c.fwMessages = normalizeFwMessages(c.fwMessages);
    return c.fwMessages;
}

// ----- what gets said -----

const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/g;
const LINK = /\b(?:https?:\/\/|www\.)\S+|\b(?:[a-z0-9-]+\.)+(?:com|net|org|gg|tv|io|co|ly|me|xyz|ru|info|shop|app|dev|link|site|online|live|uk|us|se)\b(?:\/\S*)?/gi;

function tidy(v: any): string {
    return (typeof v === "string" ? v : "")
        .slice(0, 2000)
        .normalize("NFKC")
        .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g, "")
        .replace(/\s+/g, " ")
        .replace(/[\u0000-\u001f\u007f]/g, "")
        .trim();
}

function cut(s: string, max: number): string {
    if (s.length <= max)
        return s;
    const head = s.slice(0, max + 1);
    const space = head.lastIndexOf(" ");
    return (space > max / 2 ? head.slice(0, space) : head.slice(0, max)).trim();
}

// the message as it's read, or "" when there's nothing to say in it
export function spokenMessage(raw: any): string {
    let s = tidy(raw)
        .replace(EMAIL, "an email address")
        .replace(LINK, "a link")
        // phone and order numbers: nobody wants those on stream
        .replace(/\+?\d(?:[\s().-]*\d){6,}/g, "a number")
        // "word:" picks a voice in local voices. the whole message is read in one voice, so colons go
        .replace(/(\d)[:：](?=\d)/g, "$1 ")
        .replace(/[:：]/g, ",");
    // spam: "aaaaaaaa" and "lol lol lol lol lol" are read three times at most
    s = s.replace(/([^\d\s])\1{3,}/gu, "$1$1$1")
        .replace(/(?<!\S)(\S+(?: \S+){0,4}?)(?: \1){3,}(?!\S)/giu, "$1 $1 $1");
    s = cut(s, MAX_MESSAGE);
    return /[A-Za-z0-9]/.test(s) ? s : "";
}

// the nickname the buyer typed, or "someone". one that is an email, a link, a long number, or the same as the name on
// their billing or shipping address isn't used.
export function spokenName(order: any): string {
    const raw = tidy(order && order.username);
    const flat = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    const real = [order && order.billing, order && order.shipping]
        .map((b: any) => flat(tidy(b && b.address && b.address.name)))
        .filter(Boolean);
    if (!raw || /@\S+\./.test(raw) || raw.search(LINK) >= 0 || /\d{7,}/.test(raw) || real.includes(flat(raw)))
        return "someone";
    const name = cut(raw.replace(/[^\p{L}\p{N} _.'-]/gu, " ").replace(/ +/g, " ").trim(), MAX_NAME);
    return /[A-Za-z0-9]/.test(name) ? name : "someone";
}

// ----- the queue -----

type Waiting = { name: string, text: string, readyAt: number, giveUpAt: number, test: boolean };
type State = { lines: Waiting[], pumping: boolean, recheck: boolean, lastVoice: string, status: FwMessagesStatus };
const states: { [userId: number]: State } = {};

function stateOf(session: TimerUserSession): State {
    return states[session.userId] || (states[session.userId] = {
        lines: [], pumping: false, recheck: false, lastVoice: "", status: { waiting: 0, read: 0, error: "", last: null },
    });
}

export function fwMessagesView(session: TimerUserSession){
    const st = stateOf(session);
    return { on: cfgOf(session).on, ...st.status, waiting: st.lines.length };
}

export function resetFwMessages(userId: number){
    if (states[userId])
        states[userId].lines.length = 0;
    delete states[userId];
}

function add(session: TimerUserSession, name: string, text: string, delay: number, test: boolean){
    const st = stateOf(session);
    if (st.lines.length >= MAX_WAITING){
        emitTerminal(session.userId, `Fourthwall message from ${name} not read: ${MAX_WAITING} are already waiting`);
        return;
    }
    const now = Date.now();
    st.lines.push({ name, text, readyAt: now + delay, giveUpAt: now + timing.giveUpMs, test });
    void pump(session).catch((err) => reportError(session.userId, "reading a Fourthwall message", err));
}

// called once for every order the poll hands over. `alerted`: a purchase alert was just sent for it.
export function readOrderMessage(session: TimerUserSession, order: any, alerted: boolean){
    try {
        const text = spokenMessage(order && order.message);
        const id = String((order && order.id) || "");
        if (!text || !id)
            return;
        const cfg = cfgOf(session);
        if (cfg.seen.includes(id))
            return;
        // remembered even while switched off, so switching it on can't bring an older order back
        cfg.seen.push(id);
        if (cfg.seen.length > SEEN_KEEP)
            cfg.seen.splice(0, cfg.seen.length - SEEN_KEEP);
        if (cfg.on)
            add(session, spokenName(order), text, alerted ? timing.afterAlertMs : 0, false);
    } catch (err) {
        reportError(session.userId, "reading a Fourthwall message", err);
    }
}

export function testFwMessage(session: TimerUserSession){
    add(session, "Test", "this is a test of the Fourthwall shop messages.", 0, true);
}

export function setFwMessages(session: TimerUserSession, on: boolean){
    cfgOf(session).on = on;
    const st = stateOf(session);
    st.status.error = "";
    if (!on)
        st.lines = st.lines.filter((l) => l.test);
}

const sleep = (ms: number) => new Promise<void>((r) => { const t = setTimeout(r, ms); if (t.unref) t.unref(); });

// the request certainly never arrived, so sending the line again can't read it twice
function neverArrived(err: any): boolean {
    const code = String((err && err.cause && err.cause.code) || "");
    return ["ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"].includes(code);
}

type Sent = { result: "read" | "drop" | "retry", why: string, id?: string };

async function send(session: TimerUserSession, line: Waiting): Promise<Sent> {
    const cfg = localVoicesConfig(session);
    if (!cfg.url)
        return { result: "retry", why: "Local Voices isn't connected" };
    let lv = localVoicesStatus(session);
    const st = stateOf(session);
    if (!lv.ok || st.recheck || Date.now() - lv.checkedAt >= timing.freshMs)
        lv = await checkLocalVoices(session);
    if (!lv.ok)
        return { result: "retry", why: lv.error || "Local Voices isn't answering" };
    st.recheck = false;
    const voice = pickVoice(lv.voices, st.lastVoice);
    let status = 0, res: any = null;
    try {
        const r = await callLocalVoices(localVoicesConfig(session), "/__local/api/game-tts",
            { user: line.name, voice, text: `${line.name} says, ${line.text}` }, 15000);
        status = r.status;
        res = await r.json().catch(() => null);
    } catch (err: any) {
        st.recheck = true; // look again before the next one
        return neverArrived(err)
            ? { result: "retry", why: "Can't reach Local Voices" }
            : { result: "drop", why: "lost contact with Local Voices while sending it, so it may or may not have been read" };
    }
    const state = String((res && res.state) || "");
    if (state === "queued"){
        st.lastVoice = voice;
        return { result: "read", why: "", id: /^[0-9a-f]{12}$/.test(String(res.id)) ? String(res.id) : "" };
    }
    if (state === "blocked")
        return { result: "drop", why: "stopped by Local Voices' word filter" };
    st.recheck = true;
    if (state === "refused" && status === 400 && !/no voice called/.test(String(res.error)))
        return { result: "drop", why: "Local Voices wouldn't read it" };
    if (["refused", "full", "unavailable"].includes(state))
        return { result: "retry", why: `Local Voices didn't take it (${String(res.error || state).slice(0, 150)})` };
    return { result: "drop", why: `Local Voices gave an unexpected answer (${status})` };
}

// waits until local voices has started on a line, so they go over one at a time and never fill up its queue
async function follow(session: TimerUserSession, id: string){
    const until = Date.now() + timing.followMaxMs;
    while (Date.now() < until && !session.loggedOut){
        let state = "";
        try {
            const r = await callLocalVoices(localVoicesConfig(session), `/__local/api/game-tts/${id}`);
            state = r.ok ? String((await r.json()).state || "") : "";
        } catch {}
        if (state !== "queued")
            return;
        await sleep(timing.followMs);
    }
}

async function pump(session: TimerUserSession){
    const st = stateOf(session);
    if (st.pumping)
        return;
    st.pumping = true;
    const status = st.status;
    try {
        while (st.lines.length && !session.loggedOut){
            const line = st.lines[0];
            const wait = line.readyAt - Date.now();
            if (wait > 0){
                await sleep(Math.min(wait, 1000)); // in short steps: it can be switched off meanwhile
                continue;
            }
            const sent = await send(session, line);
            const at = st.lines.indexOf(line);
            // a test is one try: nobody wants it turning up on stream twenty minutes later
            if (sent.result === "retry" && !line.test && Date.now() + timing.retryMs < line.giveUpAt){
                if (at < 0) // switched off while it was being tried
                    continue;
                if (status.error !== sent.why)
                    emitTerminal(session.userId, `Fourthwall message from ${line.name} is waiting: ${sent.why}`);
                status.error = sent.why;
                emitSync(session.userId);
                line.readyAt = Date.now() + timing.retryMs;
                continue;
            }
            if (at >= 0)
                st.lines.splice(at, 1);
            status.error = sent.result === "retry" ? sent.why : "";
            status.last = { by: line.name, at: Date.now(), result: sent.result === "read" ? "" : sent.why };
            if (sent.result === "read")
                status.read++;
            else
                emitTerminal(session.userId, `Fourthwall message from ${line.name} not read: ${sent.why}`);
            emitSync(session.userId);
            if (sent.id)
                await follow(session, sent.id);
        }
    } finally {
        st.pumping = false;
    }
}
