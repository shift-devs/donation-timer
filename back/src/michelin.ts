import { TimerUserSession } from "./types";

// the michelin box: a third box, next to the mystery box and the wonder box, for hell's slophouse (SHiFT's twitch
// plays cooking game). it spins on the same /mysterybox source with the same reel, and it's kept in its own wallet
// and opened with its own command (!mib). what it lands on isn't a timer prize: it's one of the kitchen's events
// (gordon on nyquil, a cursed recipe, buzz lightyear...), which the game runs with whoever opened the box.
//
// THE SWITCH-OVER. while the game says its kitchen is open (the stream is in twitch plays), michelin boxes are on
// and mystery and wonder boxes can't be opened; the rest of the time it's the other way round. nothing anybody holds
// is touched either way: boxes keep being earned and banked, they just wait for their half of the stream.
//
// the game tells the timer whether its kitchen is open every time it reads the clock (every few seconds, see
// slophouse.ts). a game that stops reading — closed, crashed, an old version that doesn't say — counts as closed
// after GAME_FRESH_MS, so the timer always falls back to the ordinary mystery boxes.
//
// THE HAND-OVER. a michelin box that lands goes into session.michelinPending (persisted). the game picks it up on its
// next read, says it has it ("taken"), runs it when the kitchen is free, and says "started" — or "refund" when it
// can't run it, which puts the box back in the opener's wallet. one the game never picks up is refunded too. a box
// is never spent on an event that didn't happen.

// the kitchen's events, as hell's slophouse names them (MICHELIN_EVENTS in its kitchen.mjs). the ids are the game's
// and can't change; the rest is a starting point the streamer retunes on the tab.
export const MICHELIN_ITEMS: { id: string, name: string, weight: number, seconds: number, blurb: string }[] = [
    { id: "nyquil", name: "NYQUIL GORDON", weight: 3, seconds: 300, blurb: "Gordon is out cold. The opener runs the pass." },
    { id: "cursed", name: "CURSED RECIPE", weight: 2, seconds: 180, blurb: "Every order comes out cursed." },
    { id: "nice", name: "NICE GORDON", weight: 2, seconds: 180, blurb: "Gordon is nice. It's unsettling." },
    { id: "buzz", name: "BUZZ LIGHTYEAR: WIRED", weight: 2, seconds: 150, blurb: "Buzz sells WIRED for $20. !buy" },
    { id: "ray", name: "RAY GUN", weight: 1, seconds: 60, blurb: "Only the opener can !shoot Gordon." },
    // extra: no event runs, the crew's subathon time goes up. "seconds" is how much it adds.
    { id: "extra", name: "EXTRA TIME", weight: 1, seconds: 300, blurb: "The crew gets extra subathon time." },
    { id: "laxative", name: "LAXATIVE ROUND", weight: 1, seconds: 120, blurb: "Customers bolt for the loo." },
    { id: "birth", name: "SURPRISE DELIVERY", weight: 1, seconds: 45, blurb: "Somebody is having a baby. Push!" },
];
export const MICHELIN_IDS = MICHELIN_ITEMS.map((i) => i.id);

export const MICHELIN_MODES = ["auto", "on", "off"];

export const DEFAULT_MICHELINBOX = {
    // the whole feature. off = the timer never switches over, mystery boxes stay on as they always were, and
    // "!mib" is left alone (the game answers it itself)
    enabled: true,
    // auto = on while the game's kitchen is open (twitch plays). on / off = by hand, whatever the game says.
    mode: "auto",
    allowOpening: true,
    cooldownSec: 0,
    command: "mib",
    // gifted subs earn michelin boxes while they're on, and NOTHING the rest of the time: this replaces the mystery
    // box's "gifted subs earn boxes" (SHiFT: "completely disable mystery box gifts"). how many subs make a box, and
    // whether it's one gift or a running tally, is still set on the mystery box tab.
    giftSubs: true,
    // blank = the mystery box's spin music
    music: "",
    volume: 0.7,
    // the reel's title and the colour it pulses in: michelin red by default
    titleColor: "#ffffff",
    pulseColor: "#e4002b",
    prizes: MICHELIN_ITEMS.map((i) => ({ ...i, enabled: true, image: "", sound: "", volume: 1 })),
};

const HEX = /^#[0-9a-fA-F]{6}$/;
const MAX_COOLDOWN_SEC = 3600;

function numIn(v: any, min: number, max: number, fallback: number): number {
    const n = Math.trunc(Number(v));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function str(v: any, max: number): string {
    return typeof v === "string" ? v.slice(0, max) : "";
}

// the item list is always the game's eight, in its order. what's stored only changes how each one is set up.
export function normalizeMichelinPrizes(raw: any): any[] {
    const list = Array.isArray(raw) ? raw : [];
    return MICHELIN_ITEMS.map((item) => {
        const r = list.find((p: any) => p && p.id === item.id) || {};
        return {
            id: item.id,
            // the shape the reel and the rest of the box code read a prize in
            profile: "",
            gag: false,
            effect: { kind: "michelin" },
            name: str(r.name, 60).trim() || item.name,
            enabled: r.enabled === undefined ? true : !!r.enabled,
            weight: numIn(r.weight, 0, 1000, item.weight),
            seconds: numIn(r.seconds, 1, 3600, item.seconds),
            image: str(r.image, 300),
            sound: str(r.sound, 300),
            volume: Math.min(1, Math.max(0, Number.isFinite(Number(r.volume)) ? Number(r.volume) : 1)),
            blurb: typeof r.blurb === "string" ? r.blurb.slice(0, 120) : item.blurb,
        };
    });
}

export function normalizeMichelinBox(raw: any): any {
    const d = DEFAULT_MICHELINBOX;
    const r = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const color = (v: any, f: string) => typeof v === "string" && HEX.test(v) ? v : f;
    return {
        enabled: r.enabled === undefined ? d.enabled : !!r.enabled,
        mode: MICHELIN_MODES.includes(r.mode) ? r.mode : d.mode,
        allowOpening: r.allowOpening === undefined ? d.allowOpening : !!r.allowOpening,
        cooldownSec: numIn(r.cooldownSec, 0, MAX_COOLDOWN_SEC, d.cooldownSec),
        command: (typeof r.command === "string" ? r.command.trim().replace(/^!/, "").toLowerCase().slice(0, 30) : "") || d.command,
        activeProfile: "",
        giftSubs: r.giftSubs === undefined ? d.giftSubs : !!r.giftSubs,
        music: str(r.music, 300),
        volume: Math.min(1, Math.max(0, Number.isFinite(Number(r.volume)) ? Number(r.volume) : d.volume)),
        titleColor: color(r.titleColor, d.titleColor),
        pulseColor: color(r.pulseColor, d.pulseColor),
        prizes: normalizeMichelinPrizes(r.prizes),
    };
}

export function miSettings(session: TimerUserSession): any {
    return session.michelinBoxSettings || (session.michelinBoxSettings = normalizeMichelinBox(null));
}

// ---------------------------------------------------------------------------
// is the kitchen open? (what the game last said)
// ---------------------------------------------------------------------------

// the game reads every ~3 s while its link is live; a minute and a half of silence means it isn't there
export const GAME_FRESH_MS = 90 * 1000;
const gameSeen: { [userId: number]: { open: boolean, at: number, version: string } } = {};

// the game's read said its kitchen is open (or closed). an old game that doesn't say leaves this alone.
export function noteGameOpen(session: TimerUserSession, open: any, version?: any, now = Date.now()){
    if (open === undefined || open === null || open === "")
        return;
    const was = michelinLive(session, now);
    gameSeen[session.userId] = { open: open === true || open === "1" || open === "true", at: now, version: str(version, 20) };
    return was !== michelinLive(session, now);
}

export function gameOpenView(session: TimerUserSession, now = Date.now()): { known: boolean, open: boolean, at: number, version: string } {
    const g = gameSeen[session.userId];
    if (!g || now - g.at >= GAME_FRESH_MS)
        return { known: false, open: false, at: g ? g.at : 0, version: g ? g.version : "" };
    return { known: true, open: g.open, at: g.at, version: g.version };
}

// are michelin boxes the ones in play right now (and mystery/wonder boxes off)?
export function michelinLive(session: TimerUserSession, now = Date.now()): boolean {
    const cfg = miSettings(session);
    if (!cfg.enabled || cfg.mode === "off")
        return false;
    if (cfg.mode === "on")
        return true;
    const g = gameOpenView(session, now);
    return g.known && g.open;
}

export function resetMichelinGame(userId: number){
    delete gameSeen[userId];
}

// ---------------------------------------------------------------------------
// boxes on their way to the kitchen
// ---------------------------------------------------------------------------

export type MichelinOpen = {
    id: string
    item: string        // the event id (nyquil, cursed, ...)
    title: string       // what the reel landed on, as the tab names it
    login: string       // who opened it
    by: string          // their display name
    seconds: number     // how long it runs (extra: how much time it adds)
    at: number          // when it landed
    taken?: number      // when the game said it has it
};

// the game didn't pick it up: the game is gone, so the box goes back
export const UNTAKEN_REFUND_MS = 3 * 60 * 1000;
// the game had it but never said it ran or couldn't (its own wait is far shorter than this)
export const TAKEN_REFUND_MS = 30 * 60 * 1000;

export function michelinPending(session: TimerUserSession): MichelinOpen[] {
    if (!Array.isArray(session.michelinPending))
        session.michelinPending = [];
    return session.michelinPending;
}

export function normalizeMichelinPending(raw: any): MichelinOpen[] {
    if (!Array.isArray(raw))
        return [];
    return raw.filter((o: any) => o && typeof o.id === "string" && MICHELIN_IDS.includes(o.item) && typeof o.login === "string")
        .slice(-20)
        .map((o: any) => ({
            id: o.id.slice(0, 40), item: o.item, title: str(o.title, 60), login: o.login.slice(0, 25), by: str(o.by, 25),
            seconds: numIn(o.seconds, 1, 3600, 60), at: Number(o.at) || Date.now(), ...(o.taken ? { taken: Number(o.taken) } : {}),
        }));
}

let openSerial = 0;
export function addMichelinOpen(session: TimerUserSession, o: Omit<MichelinOpen, "id" | "at">, now = Date.now()): MichelinOpen {
    const open: MichelinOpen = { id: `${now.toString(36)}-${(++openSerial).toString(36)}-${Math.random().toString(36).slice(2, 6)}`, at: now, ...o };
    michelinPending(session).push(open);
    return open;
}

// one the game hasn't said "started" or "refund" for yet: the next box waits for it (one box at a time in the
// kitchen, and a pile of them would be refunded long before the game got to them)
export function waitingForKitchen(session: TimerUserSession): MichelinOpen | null {
    return michelinPending(session)[0] || null;
}

// what the game reads, next to the clock
export function michelinForGame(session: TimerUserSession, now = Date.now()){
    const cfg = miSettings(session);
    return {
        // the timer runs michelin boxes: the game stops handing out its own and sends what it would have handed
        // out here instead. on while the feature is on, whatever the mode.
        managed: cfg.enabled && cfg.mode !== "off",
        live: michelinLive(session, now),
        command: cfg.command,
        opens: michelinPending(session).map((o) => ({ id: o.id, item: o.item, title: o.title, login: o.login, by: o.by, seconds: o.seconds, at: o.at })),
    };
}
