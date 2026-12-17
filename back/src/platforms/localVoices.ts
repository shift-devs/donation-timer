import { TimerUserSession } from "../types";

// local voices: the TTS app on the streamer's voice PC, the one his on-stream TTS (bits, tips, resubs) already goes
// through. the timer uses it for one thing: the schizo prize. when the streamer switches it on, the chat lines the
// prize picks are read by a random chatterbox voice there, through his normal TTS overlay in OBS, instead of the
// /mysterybox source's built-in browser voice. on every stream, not only when hell's slophouse is running.
//
// it uses local voices' game TTS queue (POST /__local/api/game-tts, the one hell's slophouse's michelin-star lines
// use): the full word filter, history, and it plays after any paid TTS. it's reached with the same "game link" the
// local voices dashboard hands out (http://<pc>:7861/#k=<key>). the prize itself — when it runs, how long, which
// lines — is the timer's (mysterybox.ts) and doesn't change.
//
// if local voices can't be reached, has no chatterbox voices switched on, or refuses a line, that line (and the
// ones after it, until a check finds it working again) go to the browser voice instead, so the prize is never silent.

export type LocalVoicesConfig = {
    url: string        // origin only, e.g. http://192.168.1.20:7861
    key: string        // the game key from the link (#k=...)
    schizo: boolean    // read the schizo prize here
};

export type LocalVoicesStatus = {
    ok: boolean
    checkedAt: number
    error: string
    voices: string[]   // chatterbox voices switched on, the ones a line can be read in
    version: string
    sent: number
    failed: number
    last: { by: string, voice: string, at: number } | null
};

// voices never used for this: the developer's own, and the old stand-ins the prize is meant to get away from
const NEVER = new Set(["jame", "brian", "sam", "microsoft_sam"]);
const CHECK_EVERY_MS = 60_000;      // re-check while switched on (and sooner after a failure)
const RECHECK_AFTER_FAIL_MS = 20_000;
const STALE_MS = 5 * 60_000;        // a check older than this doesn't count as "working"
const WAIT_MAX_MS = 90_000;         // stop waiting on a line local voices never moves on from
const KEEP = 2;                     // newest chat lines kept waiting: chat doesn't wait for the voice

export function parseLocalVoicesLink(link: any): { url: string, key: string } | null {
    try {
        const u = new URL(String(link || "").trim());
        if (!/^https?:$/.test(u.protocol))
            return null;
        const key = decodeURIComponent((/(?:^|[#&])k=([^&]+)/.exec(u.hash) || [])[1] || "");
        if (!/^[A-Za-z0-9_-]{8,200}$/.test(key))
            return null;
        return { url: u.origin, key };
    } catch {
        return null;
    }
}

export function normalizeLocalVoices(raw: any): LocalVoicesConfig {
    const r = raw && typeof raw === "object" ? raw : {};
    const parsed = typeof r.url === "string" && typeof r.key === "string" ? parseLocalVoicesLink(`${r.url}/#k=${encodeURIComponent(r.key)}`) : null;
    return {
        url: parsed ? parsed.url : "",
        key: parsed ? parsed.key : "",
        schizo: Boolean(r.schizo) && !!parsed,
    };
}

const statuses: { [userId: number]: LocalVoicesStatus } = {};

export function localVoicesStatus(session: TimerUserSession): LocalVoicesStatus {
    return statuses[session.userId] || (statuses[session.userId] = {
        ok: false, checkedAt: 0, error: "", voices: [], version: "", sent: 0, failed: 0, last: null,
    });
}

function cfgOf(session: TimerUserSession): LocalVoicesConfig {
    return normalizeLocalVoices(session.connections && session.connections.localvoices);
}

type Fetch = (url: string, init?: any) => Promise<any>;
let fetchImpl: Fetch = (url, init) => (globalThis as any).fetch(url, init);
export function setLocalVoicesFetch(f: Fetch){ fetchImpl = f; }

async function call(cfg: LocalVoicesConfig, path: string, body?: any, timeout = 8000): Promise<any> {
    const headers: any = { "X-Local-Voices-Key": cfg.key };
    const init: any = { headers, redirect: "error", signal: AbortSignal.timeout(timeout) };
    if (body !== undefined){
        init.method = "POST";
        headers["Content-Type"] = "application/json";
        headers.Origin = cfg.url;
        init.body = JSON.stringify(body);
    }
    return fetchImpl(cfg.url + path, init);
}

// the chatterbox voices a line can be read in, from local voices' game view of its library
export function pickableVoices(state: any): string[] {
    const rows = state && Array.isArray(state.voices) ? state.voices : [];
    return rows
        .filter((v: any) => v && v.enabled && !v.game_only && v.engine === "chatterbox")
        .map((v: any) => String(v.tag || ""))
        .filter((t: string) => /^[a-z0-9_-]{1,48}$/i.test(t) && !NEVER.has(t.toLowerCase()));
}

export async function checkLocalVoices(session: TimerUserSession): Promise<LocalVoicesStatus> {
    const st = localVoicesStatus(session);
    const cfg = cfgOf(session);
    st.checkedAt = Date.now();
    if (!cfg.url){
        Object.assign(st, { ok: false, error: "", voices: [], version: "" });
        return st;
    }
    try {
        const r = await call(cfg, "/__local/api/state");
        if (r.status === 403)
            throw new Error("Local Voices didn't accept the key: copy a fresh game link from its dashboard");
        if (!r.ok)
            throw new Error(`Local Voices answered ${r.status}`);
        const j = await r.json();
        const voices = pickableVoices(j);
        st.version = String(j && j.version || "");
        st.voices = voices;
        st.ok = voices.length > 0;
        st.error = voices.length ? "" : "Local Voices has no Chatterbox voices switched on";
    } catch (err: any) {
        st.ok = false;
        st.voices = [];
        st.error = /didn't accept|answered/.test(String(err && err.message))
            ? err.message
            : `Can't reach Local Voices at ${cfg.url} (${String(err && (err.cause && err.cause.code || err.name || err.message) || "error")})`;
    }
    return st;
}

// should this line go to local voices? only when it's switched on and the last check found it working
export function schizoByLocalVoices(session: TimerUserSession, now = Date.now()): boolean {
    const cfg = cfgOf(session);
    const st = statuses[session.userId];
    return cfg.schizo && !!st && st.ok && st.voices.length > 0 && now - st.checkedAt < STALE_MS;
}

type Line = { name: string, text: string };
const queues: { [userId: number]: { lines: Line[], waitingOn: string, waitingSince: number, lastVoice: string, pumping: boolean } } = {};

function queueOf(userId: number){
    return queues[userId] || (queues[userId] = { lines: [], waitingOn: "", waitingSince: 0, lastVoice: "", pumping: false });
}

export function pickVoice(voices: string[], last: string, random = Math.random): string {
    const from = voices.length > 1 ? voices.filter((v) => v !== last) : voices;
    return from[Math.floor(random() * from.length)] || "";
}

// a schizo line for local voices. `toBrowser` takes it (and anything still waiting) back to the /mysterybox source
// when local voices can't read it.
export function speakSchizoLocal(session: TimerUserSession, line: Line, toBrowser: (line: Line) => void){
    const q = queueOf(session.userId);
    q.lines.push({ name: String(line.name || ""), text: String(line.text || "") });
    while (q.lines.length > KEEP)
        q.lines.shift();
    void pump(session, toBrowser);
}

function giveBack(session: TimerUserSession, toBrowser: (line: Line) => void, why: string){
    const st = localVoicesStatus(session);
    const q = queueOf(session.userId);
    st.ok = false;
    st.error = why;
    st.failed++;
    // checked again soon: until then the browser voice has the lines
    st.checkedAt = Date.now() - CHECK_EVERY_MS + RECHECK_AFTER_FAIL_MS;
    const back = q.lines.splice(0);
    q.waitingOn = "";
    for (const l of back)
        toBrowser(l);
}

async function pump(session: TimerUserSession, toBrowser: (line: Line) => void){
    const q = queueOf(session.userId);
    if (q.pumping)
        return;
    q.pumping = true;
    try {
        while (q.lines.length){
            if (!session.schizo || Date.now() >= session.schizo.until){
                q.lines.length = 0; // the prize ended: nothing left to read
                break;
            }
            const cfg = cfgOf(session);
            if (!schizoByLocalVoices(session)){
                giveBack(session, toBrowser, localVoicesStatus(session).error || "Local Voices is switched off for the schizo prize");
                break;
            }
            // one line waiting at local voices at a time (the one playing can be followed by one being made)
            if (q.waitingOn){
                let state = "";
                try {
                    const r = await call(cfg, `/__local/api/game-tts/${q.waitingOn}`);
                    state = r.ok ? String((await r.json()).state || "") : "";
                } catch {}
                if (state === "queued" && Date.now() - q.waitingSince < WAIT_MAX_MS){
                    await new Promise((r) => setTimeout(r, 1500));
                    continue;
                }
                q.waitingOn = "";
            }
            const line = q.lines.shift()!;
            const st = localVoicesStatus(session);
            const voice = pickVoice(st.voices, q.lastVoice);
            if (!voice){ // never send a line without a voice: local voices would read it in its default one
                q.lines.unshift(line);
                giveBack(session, toBrowser, "Local Voices has no Chatterbox voices switched on");
                break;
            }
            let res: any = null, status = 0;
            try {
                const r = await call(cfg, "/__local/api/game-tts", { user: line.name || "chat", voice, text: line.text }, 15000);
                status = r.status;
                res = await r.json().catch(() => null);
            } catch (err: any) {
                q.lines.unshift(line);
                giveBack(session, toBrowser, `Can't reach Local Voices at ${cfg.url}`);
                break;
            }
            const state = res && res.state;
            if (state === "queued" && /^[0-9a-f]{12}$/.test(String(res.id || ""))){
                q.waitingOn = String(res.id);
                q.waitingSince = Date.now();
                q.lastVoice = voice;
                st.sent++;
                st.last = { by: line.name, voice, at: Date.now() };
                continue;
            }
            if (state === "blocked")
                continue; // local voices' word filter stopped it: it shouldn't air in any voice
            if (state === "refused" && status === 400 && /no voice called/.test(String(res && res.error))){
                // that voice was switched off since the last check: drop it and try the line again
                st.voices = st.voices.filter((v) => v !== voice);
                q.lines.unshift(line);
                continue;
            }
            q.lines.unshift(line);
            giveBack(session, toBrowser, `Local Voices didn't take the line (${state || status}${res && res.error ? `: ${res.error}` : ""})`);
            break;
        }
    } finally {
        q.pumping = false;
    }
}

export function resetLocalVoices(userId: number){
    delete statuses[userId];
    delete queues[userId];
}

// keep the check fresh for everyone who has it switched on, so a line never waits on one
export function startLocalVoicesChecks(getSessions: () => TimerUserSession[]){
    const t = setInterval(() => {
        for (const s of getSessions()){
            if (!s || !s.userId || !cfgOf(s).schizo)
                continue;
            const st = localVoicesStatus(s);
            if (Date.now() - st.checkedAt >= CHECK_EVERY_MS)
                void checkLocalVoices(s).catch(() => {});
        }
    }, 5000);
    if (t.unref)
        t.unref();
}
