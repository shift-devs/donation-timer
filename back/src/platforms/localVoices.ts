import { TimerUserSession } from "../types";
import { emitTerminal, emitSync } from "../bus";

// local voices: the TTS app on the streamer's voice PC, the one his on-stream TTS (bits, tips, resubs) already goes
// through. fourthwall checkout messages use it too (fwMessages.ts); the rest of this is the schizo prize. when the
// streamer switches it on, the chat lines the prize picks are read by a random chatterbox voice there, through his
// normal TTS overlay in OBS, instead of the /mysterybox source's built-in browser voice. on every stream, not only when hell's slophouse is running.
//
// it uses local voices' game TTS queue (POST /__local/api/game-tts, the one hell's slophouse's michelin-star lines
// use): the full word filter, history, and it plays after any paid TTS. it's reached with the same "game link" the
// local voices dashboard hands out (http://<pc>:7861/#k=<key>), or by typing the 6-digit code it shows. the prize itself — when it runs, how long, which
// lines — is the timer's (mysterybox.ts) and doesn't change.
//
// if local voices can't be reached, has no chatterbox voices switched on, or refuses a line, that line (and the
// ones after it, until a check finds it working again) go to the browser voice instead, so the prize is never silent.

export type LocalVoicesConfig = {
    url: string        // origin only, e.g. http://192.168.1.20:7861
    key: string        // the game key from the link (#k=...)
    schizo: boolean    // read the schizo prize here
    id: string         // which install it is, when paired by code: finds it again if its address changes. "" for a pasted link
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
    pairing: boolean   // a typed code is being tried right now
    pairError: string  // why the last code didn't work
};

// voices never used for this: the developer's own, and the old stand-ins the prize is meant to get away from
const INSTALL_ID = /^[0-9a-f]{16}$/;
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
        id: parsed && INSTALL_ID.test(String(r.id || "")) ? String(r.id) : "",
    };
}

const statuses: { [userId: number]: LocalVoicesStatus } = {};

export function localVoicesStatus(session: TimerUserSession): LocalVoicesStatus {
    return statuses[session.userId] || (statuses[session.userId] = {
        ok: false, checkedAt: 0, error: "", voices: [], version: "", sent: 0, failed: 0, last: null, pairing: false, pairError: "",
    });
}

export function localVoicesConfig(session: TimerUserSession): LocalVoicesConfig {
    return normalizeLocalVoices(session.connections && session.connections.localvoices);
}

type Fetch = (url: string, init?: any) => Promise<any>;
let fetchImpl: Fetch = (url, init) => (globalThis as any).fetch(url, init);
export function setLocalVoicesFetch(f: Fetch){ fetchImpl = f; }

export async function callLocalVoices(cfg: LocalVoicesConfig, path: string, body?: any, timeout = 8000): Promise<any> {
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

// ----- pairing with the 6-digit code from its dashboard ("Pair a game"), the way hell's slophouse does it -----
//
// local voices posts where it can be reached (home-network address, and its cloudflare tunnel, which is a new one
// every time it restarts) to a small relay: under the code while one is showing, and under its install id all the
// time. the relay never sees a key. the code is traded for the key with local voices itself, and all of it happens
// here in the backend: the key is only ever stored, never logged, sent to the dashboard or put in a status.

const RELAY = "https://slopscape-relay.firesale-stats.workers.dev";
type Place = { url: string, route: "home network" | "internet", timeout: number };

// only these are ever contacted on the relay's say-so: a home-network address, or a cloudflare quick tunnel
function placesOf(lv: any): Place[] {
    const out: Place[] = [];
    const lan = String(lv && lv.lan || ""), tunnel = String(lv && lv.tunnel || "");
    if (/^http:\/\/(10(\.\d{1,3}){3}|192\.168(\.\d{1,3}){2}|172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2}):\d{1,5}$/.test(lan))
        out.push({ url: lan, route: "home network", timeout: 4000 });
    if (/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(tunnel))
        out.push({ url: tunnel, route: "internet", timeout: 12000 });
    return out;
}

function get(url: string, timeout: number): Promise<any> {
    return fetchImpl(url, { redirect: "error", signal: AbortSignal.timeout(timeout) });
}

const NO_CODE = "No Local Voices is showing that code. Check the 6 digits, or press \"Pair a game\" again for a new one (a code lasts 5 minutes and works once).";

// trades the code for { url, key, id }. throws an Error whose message is fit for the dashboard.
export async function pairByCode(code: any): Promise<{ url: string, key: string, id: string }> {
    const clean = String(code ?? "").replace(/[\s-]/g, "");
    if (!/^\d{6}$/.test(clean))
        throw new Error("The code is 6 digits. Press \"Pair a game\" on the Local Voices dashboard to get one.");
    let status = 0, lv: any = null;
    try {
        const r = await get(`${RELAY}/pair/find?code=${clean}`, 8000);
        status = r.status;
        lv = r.ok ? (await r.json()).lv : null;
    } catch {
        throw new Error("Couldn't reach the pairing service. Try again in a minute, or paste the link instead.");
    }
    if (status === 404)
        throw new Error(NO_CODE);
    if (status === 429)
        throw new Error("Too many tries. Wait a while, or paste the link instead.");
    if (!lv)
        throw new Error("The pairing service had a problem. Try again in a minute, or paste the link instead.");
    for (const p of placesOf(lv)){
        let res = 0, j: any = null;
        try {
            const r = await fetchImpl(`${p.url}/__local/api/pair`, {
                method: "POST", headers: { "Content-Type": "application/json" }, redirect: "error",
                body: JSON.stringify({ code: clean, game: "SHiFT's donation timer" }), signal: AbortSignal.timeout(p.timeout),
            });
            res = r.status;
            j = await r.json().catch(() => null);
        } catch {
            continue; // not reachable this way: try the other
        }
        if (res === 403)
            throw new Error("Wrong code. Check the 6 digits on the Local Voices dashboard.");
        if (res === 409)
            throw new Error("That code has run out or was already used. Press \"Pair a game\" on Local Voices again and type the new one.");
        if (res === 429)
            throw new Error("Too fast. Wait a second and try again.");
        const link = res === 200 && j ? parseLocalVoicesLink(`${p.url}/#k=${encodeURIComponent(String(j.key || ""))}`) : null;
        if (link)
            return { ...link, id: INSTALL_ID.test(String(j.id || "")) ? String(j.id) : "" };
    }
    throw new Error("Found Local Voices, but this timer couldn't reach it. Check it's still running, and press any \"Fix it\" button in the box the code is in.");
}

// the dashboard's Pair button. `changed` is called when there's something new to show.
export async function pairLocalVoices(session: TimerUserSession, code: any, changed: () => void){
    const st = localVoicesStatus(session);
    if (st.pairing)
        return;
    const before = localVoicesConfig(session);
    Object.assign(st, { pairing: true, pairError: "" });
    changed();
    try {
        const got = await pairByCode(code);
        const prev = localVoicesConfig(session);
        if (prev.url !== before.url || prev.key !== before.key)
            return; // a link was pasted, or it was disconnected, while this ran: that wins
        session.connections.localvoices = normalizeLocalVoices({ ...got, schizo: prev.url ? prev.schizo : true });
        await checkLocalVoices(session);
    } catch (err: any) {
        st.pairError = err.message;
    } finally {
        st.pairing = false;
        changed();
    }
}

// a paired local voices that stopped answering where it was: ask the relay where that install is now, and move there
// if it really is the same one. asked without the key first, so the key only goes to the install it came from.
async function followLocalVoices(session: TimerUserSession): Promise<boolean> {
    const cfg = localVoicesConfig(session);
    if (!cfg.id)
        return false;
    let lv: any = null;
    try {
        const r = await get(`${RELAY}/lv/where?id=${cfg.id}`, 8000);
        lv = r.ok ? (await r.json()).lv : null;
    } catch {}
    for (const p of placesOf(lv)){
        if (p.url === cfg.url)
            continue;
        try {
            const r = await get(`${p.url}/__local/api/hello`, p.timeout);
            const j = r.ok ? await r.json() : null;
            if (!j || j.app !== "local-voices" || j.id !== cfg.id)
                continue;
        } catch {
            continue;
        }
        const cur = localVoicesConfig(session);
        if (cur.url !== cfg.url || cur.key !== cfg.key)
            return false; // changed on the dashboard meanwhile
        session.connections.localvoices = { ...cur, url: p.url };
        emitSync(session.userId); // the page shows the new address; the next save keeps it
        return true;
    }
    return false;
}

export async function checkLocalVoices(session: TimerUserSession): Promise<LocalVoicesStatus> {
    const st = await checkOnce(session);
    // "answered 5xx/404" is what cloudflare says for a tunnel that's gone; a refused key isn't a moved install
    if (!st.ok && /Can't reach|answered/.test(st.error) && await followLocalVoices(session))
        return checkOnce(session);
    return st;
}

async function checkOnce(session: TimerUserSession): Promise<LocalVoicesStatus> {
    const st = localVoicesStatus(session);
    const cfg = localVoicesConfig(session);
    st.checkedAt = Date.now();
    if (!cfg.url){
        Object.assign(st, { ok: false, error: "", voices: [], version: "" });
        return st;
    }
    try {
        const r = await callLocalVoices(cfg, "/__local/api/state");
        if (r.status === 403)
            throw new Error("Local Voices didn't accept the key: pair again with a new code from its dashboard");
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
    const cfg = localVoicesConfig(session);
    const st = statuses[session.userId];
    return cfg.schizo && !!st && st.ok && st.voices.length > 0 && now - st.checkedAt < STALE_MS;
}

// why the prize would be read in the browser voice right now, or "" when local voices has it. shown on the terminal,
// because from the outside the fallback just looks like the prize never changed voice.
export function whyBrowserVoice(session: TimerUserSession): string {
    const cfg = localVoicesConfig(session);
    if (schizoByLocalVoices(session))
        return "";
    if (!cfg.url)
        return "Local Voices isn't connected";
    if (!cfg.schizo)
        return "reading the prize in Local Voices is switched off";
    return localVoicesStatus(session).error || "Local Voices hasn't answered yet";
}

function sayBrowserVoice(session: TimerUserSession, why: string){
    emitTerminal(session.userId, `SCHIZO — using the old browser voice: ${why}. See Settings → Connections → Local Voices.`);
}

// a schizo prize just started: look again right away if the last check failed, so one bad moment earlier doesn't
// cost this prize its voices, and say so on the terminal if the browser voice has it
export async function schizoStarted(session: TimerUserSession){
    if (localVoicesConfig(session).schizo && !schizoByLocalVoices(session))
        await checkLocalVoices(session);
    const why = whyBrowserVoice(session);
    if (why && session.schizo)
        sayBrowserVoice(session, why);
}

type Line = { name: string, text: string };
// local voices refuses a line with nothing to say in it (only emoji or punctuation)
const SAYABLE = /[A-Za-z0-9(]/;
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
    // skipped here, before it can push a real line out of the queue
    if (!SAYABLE.test(String(line.text || "")))
        return;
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
    if (session.schizo && Date.now() < session.schizo.until)
        sayBrowserVoice(session, why);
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
            const cfg = localVoicesConfig(session);
            if (!schizoByLocalVoices(session)){
                giveBack(session, toBrowser, localVoicesStatus(session).error || "Local Voices is switched off for the schizo prize");
                break;
            }
            // one line waiting at local voices at a time (the one playing can be followed by one being made)
            if (q.waitingOn){
                let state = "";
                try {
                    const r = await callLocalVoices(cfg, `/__local/api/game-tts/${q.waitingOn}`);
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
                const r = await callLocalVoices(cfg, "/__local/api/game-tts", { user: line.name || "chat", voice, text: line.text }, 15000);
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
            if (state === "refused" && status === 400)
                continue; // it's this one line it won't read, not local voices being down: carry on with the next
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
            if (!s || !s.userId || !localVoicesConfig(s).schizo)
                continue;
            const st = localVoicesStatus(s);
            if (Date.now() - st.checkedAt >= CHECK_EVERY_MS)
                void checkLocalVoices(s).catch(() => {});
        }
    }, 5000);
    if (t.unref)
        t.unref();
}
