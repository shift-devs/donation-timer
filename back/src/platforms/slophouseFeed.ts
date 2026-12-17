import { TimerUserSession } from "../types";
import { bus } from "../bus";

// a read-only feed of what the timer is doing, for hell's slophouse to react to live (gordon reacting to a sub, a
// freeze, a box). it OBSERVES: it listens to what the timer already broadcasts — the log line every time change
// writes, the mystery box reel's state, the sync after anything changes — and never touches the timer, the boxes or
// their settings. the game reads it alongside the clock (GET /api/slophouse/timer, see slophouse.ts).
//
// kept in memory: a restart empties it, which is fine for something only meant to be reacted to as it happens.
// ids carry the server's boot time, so a game that saw "...-5" before a restart doesn't skip the new "...-5".

export type FeedEvent = {
    id: string
    kind: "add" | "double" | "freeze" | "resume" | "box" | "schizo"
    seconds?: number      // add: what it actually moved the clock (after caps; negative when a prize took time)
    by?: string           // who it's from, when the timer knows
    source?: string       // add: sub | bits | tip | shop | box | firesale | drop | revive | manual | slophouse | other
                          // box: mystery | wonder
    item?: string         // box: the prize; double: "x2 <reason>"; freeze: the reason; add: "double time" if one was spent;
                          // schizo: the prize's name
    on?: boolean          // double/schizo: true when it starts, false when it ends
    text?: string         // schizo: one chat line the prize is reading out (no "on": a line, not a start or stop)
    clockSec?: number     // the timer's remaining seconds right after it happened
    at: number            // ms, timer server clock
};

const MAX_EVENTS = 100;
const BOOT = Date.now().toString(36);
let serial = 0;
const feeds: { [userId: number]: FeedEvent[] } = {};
// what the last look at each session found, so a change can be told from a repeat
const seen: { [userId: number]: { paused: boolean, boost: string, boxNonce: number, opener: string, openerAt: number, schizo: string } } = {};

function state(userId: number){
    return seen[userId] || (seen[userId] = { paused: false, boost: "", boxNonce: -1, opener: "", openerAt: 0, schizo: "" });
}

export function pushFeedEvent(userId: number, e: Omit<FeedEvent, "id" | "at"> & { at?: number }): FeedEvent {
    const list = feeds[userId] || (feeds[userId] = []);
    const out: FeedEvent = { id: `${BOOT}-${++serial}`, at: e.at || Date.now(), ...e } as FeedEvent;
    for (const k of Object.keys(out))
        if ((out as any)[k] === undefined || (out as any)[k] === "")
            delete (out as any)[k];
    list.push(out);
    if (list.length > MAX_EVENTS)
        list.splice(0, list.length - MAX_EVENTS);
    return out;
}

export function feedEvents(userId: number): FeedEvent[] {
    return (feeds[userId] || []).slice();
}

export function resetFeed(userId: number){
    delete feeds[userId];
    delete seen[userId];
    delete reads[userId];
}

function remainingSec(session: TimerUserSession, now = Date.now()): number {
    const p = session.timerPause;
    const ms = p && p.until > now ? p.remainingMs : session.endTime - now;
    return Math.max(0, Math.round(ms / 1000));
}

// where a time change came from, read off the label the timer logged it with
export function sourceOf(action: string): string {
    const a = String(action || "");
    const plat = (/^\[(\w+)\]/.exec(a) || [])[1] || "";
    if (plat === "slophouse")
        return "slophouse";
    if (/^\[\w+\] Command:/.test(a) || /^Command:/.test(a))
        return "manual";
    if (/\b(mystery|wonder) box\b/i.test(a))
        return "box";
    if (/fire ?sale/i.test(a))
        return "firesale";
    if (/\bdrop\b/i.test(a))
        return "drop";
    if (/revive/i.test(a))
        return "revive";
    if (/\bbits?\b|cheer/i.test(a))
        return "bits";
    if (/\bsub\b|subs\b|resub|membership|member\b/i.test(a))
        return "sub";
    if (plat === "fourthwall")
        return /donation/i.test(a) ? "tip" : "shop";
    if (plat === "streamlabs")
        return /merch/i.test(a) ? "shop" : "tip";
    if (/super (chat|sticker)|donation|tip/i.test(a))
        return "tip";
    return "other";
}

// who, when the label says: "... from name", "... (name)", or the slophouse's "tips from a, b"
export function byOf(action: string): string {
    const a = String(action || "");
    const from = /\bfrom @?([A-Za-z0-9_]{2,25})\b/.exec(a);
    if (from && !/^(the|a|an)$/i.test(from[1]))
        return from[1];
    const paren = /\(([A-Za-z0-9_]{2,25})\)\s*(?:\(x\d.*)?$/.exec(a);
    if (paren && !/^x\d/.test(paren[1]) && !/^game$/i.test(paren[1]))
        return paren[1];
    return "";
}

// a logged time change (bus "logEntry"). a dashboard "set the time" isn't something chat did, so it's left out.
export function observeLog(session: TimerUserSession, entry: any){
    if (!session || !entry || entry.action === "Manual change")
        return;
    const added = Math.round((Number(entry.addedMs) || 0) / 1000);
    if (!added)
        return;
    const source = sourceOf(entry.action);
    const st = state(session.userId);
    let by = byOf(entry.action);
    // a box's time prize is logged without a name; the box that just landed says whose it was
    if (!by && source === "box" && Date.now() - st.openerAt < 120000)
        by = st.opener;
    pushFeedEvent(session.userId, {
        kind: "add",
        seconds: added,
        by,
        source,
        item: /\(x2 double time\)/.test(entry.action) ? "double time" : undefined,
        clockSec: Math.round((Number(entry.newMs) || 0) / 1000),
        at: Number(entry.t) || Date.now(),
    });
}

// the mystery/wonder box reel (bus "mysterybox"): one event when a real box lands on its prize
export function observeBox(session: TimerUserSession, view: any){
    if (!session || !view || view.phase !== "reveal" || !view.prize)
        return;
    const st = state(session.userId);
    if (view.nonce === st.boxNonce)
        return;
    st.boxNonce = view.nonce;
    if (session.mysterybox && session.mysterybox.isTest) // the dashboard's rehearsal isn't something that happened
        return;
    st.opener = String(view.opener || "");
    st.openerAt = Date.now();
    pushFeedEvent(session.userId, {
        kind: "box",
        source: view.kind === "wonder" ? "wonder" : "mystery",
        item: String(view.prize.name || view.prize.id || ""),
        by: st.opener,
        clockSec: remainingSec(session),
    });
}

// freezes and boosts live on the session; compare with the last look (bus "sync", and every time the game reads)
export function observeState(session: TimerUserSession, now = Date.now()){
    if (!session || !session.userId)
        return;
    const st = state(session.userId);
    const p = session.timerPause;
    const paused = !!(p && p.until > now);
    if (paused !== st.paused){
        st.paused = paused;
        pushFeedEvent(session.userId, paused
            ? { kind: "freeze", item: p ? p.reason : "", clockSec: remainingSec(session, now) }
            : { kind: "resume", clockSec: remainingSec(session, now) });
    }
    const b = session.timeBoost;
    const boost = b && b.until > now ? `x${b.factor} ${b.reason || "boost"}`.trim() : "";
    if (boost !== st.boost){
        if (st.boost && !boost)
            pushFeedEvent(session.userId, { kind: "double", on: false, item: st.boost, clockSec: remainingSec(session, now) });
        if (boost)
            pushFeedEvent(session.userId, { kind: "double", on: true, item: boost, clockSec: remainingSec(session, now) });
        st.boost = boost;
    }
    // the schizo prize (chat read aloud): its start and its end. "seconds" is how long it has left when it starts or
    // is extended by a second one landing.
    const z = session.schizo;
    const schizo = z && z.until > now ? `${z.nonce}` : "";
    if (schizo !== st.schizo){
        if (schizo)
            pushFeedEvent(session.userId, { kind: "schizo", on: true, item: z!.name, seconds: Math.max(1, Math.round((z!.until - now) / 1000)) });
        else
            pushFeedEvent(session.userId, { kind: "schizo", on: false });
        st.schizo = schizo;
    }
}

// who reads the schizo prize's chat out loud: the /mysterybox source in the browser's own voice (as it always has),
// or, when the streamer picks "game" on the connection, hell's slophouse in its local voices. the game only takes
// over while it's actually reading this feed with its voices connected (it says so on each read); the moment it
// stops, the browser voice is back on the next line, so a closed game or an offline voice PC never means silence.
const GAME_READ_FRESH_MS = 15000;
const reads: { [userId: number]: { at: number, voices: boolean } } = {};

export function markGameRead(userId: number, voices: boolean, now = Date.now()){
    reads[userId] = { at: now, voices };
}

export function gameRead(userId: number): { at: number, voices: boolean } | null {
    return reads[userId] || null;
}

export function schizoByGame(session: TimerUserSession, now = Date.now()): boolean {
    const c: any = session && session.connections && session.connections.slophouse;
    if (!c || c.schizoVoice !== "game")
        return false;
    const r = reads[session.userId];
    return !!(r && r.voices && now - r.at < GAME_READ_FRESH_MS);
}

// a chat line the schizo prize is reading out (bus "schizoLine", the same line the /mysterybox source would get), so
// the game can read it in one of its own voices instead — only while the game is the one reading (above). the prize, its clock and what it lets through are the timer's.
export function observeSchizoLine(session: TimerUserSession, line: any){
    if (!session || !line)
        return;
    const text = String(line.text || "").trim();
    if (!text)
        return;
    observeState(session); // a line means it's running: make sure its start went out first
    if (!schizoByGame(session))
        return; // the browser voice has this one
    pushFeedEvent(session.userId, { kind: "schizo", text, by: String(line.name || ""), at: Number(line.t) || Date.now() });
}

// wired once at startup (api.ts). listeners only: nothing here sends anything back into the timer.
export function startSlophouseFeed(getSession: (userId: number) => TimerUserSession | undefined){
    const live = (id: number) => {
        const s = getSession(id);
        return s && s.userId ? s : undefined;
    };
    const guard = (f: () => void) => {
        try { f(); } catch (err) { console.log("slophouse feed:", err); }
    };
    bus.on("logEntry", (id: number, entry: any) => guard(() => { const s = live(id); if (s) observeLog(s, entry); }));
    bus.on("mysterybox", (id: number, view: any) => guard(() => { const s = live(id); if (s) observeBox(s, view); }));
    bus.on("mysterybox", (id: number) => guard(() => { const s = live(id); if (s) observeState(s); })); // schizo starts/ends push this
    bus.on("sync", (id: number) => guard(() => { const s = live(id); if (s) observeState(s); }));
    bus.on("schizoLine", (id: number, line: any) => guard(() => { const s = live(id); if (s) observeSchizoLine(s, line); }));
}
