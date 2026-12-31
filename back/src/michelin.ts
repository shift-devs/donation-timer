import { TimerUserSession } from "./types";
import { BOX_GAMES, GAME_BOX_IDS, gamePrizes, normalizeGameBoxes } from "./michelinGames";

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
// type "event": the game runs it in the kitchen. type "weapon": the box hands the opener charges of one of the timer's
// held weapons (the SAME stock as the mystery box's: a ray gun is a ray gun), which work in the kitchen during twitch
// plays and as they always have the rest of the time. `charges` is how many it gives.
export type MichelinItem = { id: string, name: string, weight: number, seconds: number, blurb: string, type?: "event" | "weapon", charges?: number };
export const MICHELIN_ITEMS: MichelinItem[] = [
    { id: "nyquil", name: "NYQUIL GORDON", weight: 3, seconds: 300, blurb: "Gordon is out cold. The opener runs the pass." },
    { id: "cursed", name: "CURSED RECIPE", weight: 2, seconds: 180, blurb: "Every order comes out cursed." },
    { id: "nice", name: "NICE GORDON", weight: 2, seconds: 300, blurb: "Gordon is nice. It's unsettling." },
    { id: "buzz", name: "BUZZ LIGHTYEAR: SPACE COKE", weight: 2, seconds: 150, blurb: "Buzz sells space coke for $20. !buy" },
    // (SHiFT 2026-12-17: "all the weapon counters stay the same") no separate 60 s "ray" event any more: a box's ray gun
    // is RAY GUN SHOTS below, the same ray gun stock as the mystery box's
    // extra: no event runs, the crew's subathon time goes up. "seconds" is how much it adds.
    { id: "extra", name: "EXTRA TIME", weight: 1, seconds: 300, blurb: "The crew gets extra subathon time." },
    { id: "laxative", name: "LAXATIVE ROUND", weight: 1, seconds: 120, blurb: "Customers bolt for the loo." },
    { id: "birth", name: "SURPRISE DELIVERY", weight: 1, seconds: 45, blurb: "Somebody is having a baby. Push!" },
    // (HenBasket 2026-12-17) Gordon live on network TV: anything stronger than "bitch" is bleeped. Hell's Slophouse 0.8.9+;
    // an older game refunds the box ("the game has no event called broadcast")
    { id: "broadcast", name: "LIVE ON NETWORK TV", weight: 2, seconds: 180, blurb: "Gordon is on network TV. Anything stronger than bitch gets bleeped." },
    // (2026-12-18) Head Chef Swap: the opener runs the pass and Gordon cooks for them, paying their last 15 min of tips in 5.
    // Hell's Slophouse 0.8.10+; an older game refunds the box ("the game has no event called swap")
    { id: "swap", name: "HEAD CHEF SWAP", weight: 2, seconds: 300, blurb: "The opener runs the pass. Gordon cooks for them and pays them their last 15 minutes of tips." },
    // Hell's Slophouse 0.9.9+; an older game refunds the box
    { id: "purge", name: "THE PURGE", weight: 2, seconds: 90, blurb: "All crime is legal. !steal <name>" },
    { id: "poison", name: "POISONED PLATE", weight: 2, seconds: 150, blurb: "One of the next six plates is poisoned." },
    { id: "hostage", name: "HOSTAGE", weight: 2, seconds: 120, blurb: "Cook his dinner or he shoots a customer." },
    { id: "twogordons", name: "TWO GORDONS", weight: 2, seconds: 150, blurb: "They fight. Chat picks who stays." },
    { id: "special", name: "SPECIAL OF THE DAY", weight: 2, seconds: 120, blurb: "A customer is missing. Who is on the menu?" },
    // the timer's own prizes, kitchen versions (SHiFT: "this is also how we get mystery box weapons usable on hells kitchen")
    { id: "nuke", name: "NUKE", weight: 1, seconds: 60, blurb: "Every other cook's order tips go to the opener." },
    { id: "timebomb", name: "TIME BOMB", weight: 1, seconds: 25, blurb: "Every donation resets the fuse. Let it blow and the line goes up." },
    { id: "potato", name: "HOT POTATO", weight: 1, seconds: 60, blurb: "@ a cook to pass it. Hold it at the end and your tips go to whoever started it." },
    { id: "raygun", name: "RAY GUN SHOTS", weight: 1, seconds: 0, blurb: "!raygun <name>", type: "weapon", charges: 3 },
    { id: "thundergun", name: "THUNDER GUN", weight: 1, seconds: 0, blurb: "!thundergun <name>", type: "weapon", charges: 1 },
    { id: "fuckyougun", name: "FUCK YOU GUN", weight: 1, seconds: 0, blurb: "!fuckyougun <name>", type: "weapon", charges: 1 },
    { id: "firstaid", name: "FIRST AID", weight: 1, seconds: 0, blurb: "!firstaid <name>", type: "weapon", charges: 2 },
    { id: "icestaff", name: "ICE STAFF", weight: 1, seconds: 0, blurb: "!icestaff", type: "weapon", charges: 1 },
    { id: "monkeybomb", name: "MONKEY BOMB", weight: 1, seconds: 0, blurb: "!monkey", type: "weapon", charges: 1 },
    { id: "shield", name: "PHD FLOPPER", weight: 1, seconds: 0, blurb: "Blocks the next hit on you", type: "weapon", charges: 1 },
];
// what the timer's held weapons are called when one is used in the kitchen
export const KITCHEN_WEAPONS = ["raygun", "thundergun", "fuckyougun", "firstaid", "icestaff", "monkeybomb"];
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
    // gifted subs earn michelin boxes while they're on, in place of mystery boxes. the rest of the time they earn
    // mystery boxes as the mystery box tab says. how many subs make a box, and whether it's one gift or a running
    // tally, is set on that tab for both.
    giftSubs: true,
    // blank = the mystery box's spin music
    music: "",
    volume: 0.7,
    // the reel's title and the colour it pulses in: michelin red by default
    titleColor: "#ffffff",
    pulseColor: "#e4002b",
    prizes: [] as any[],   // filled by normalizeMichelinPrizes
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

const OLD_NAMES = ["BUZZ LIGHTYEAR: WIRED"];
const OLD_BLURBS = ["Buzz sells WIRED for $20. !buy", "@ a cook to pass it. Hold it at the end and get benched."];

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
            // a name saved while it was still an old default follows the new one (Buzz's WIRED is space coke now)
            name: (str(r.name, 60).trim() && !OLD_NAMES.includes(str(r.name, 60).trim()) ? str(r.name, 60).trim() : "") || item.name,
            enabled: r.enabled === undefined ? true : !!r.enabled,
            weight: numIn(r.weight, 0, 1000, item.weight),
            seconds: item.type === "weapon" ? 0 : numIn(r.seconds, 1, 3600, item.seconds),
            type: item.type || "event",
            charges: item.type === "weapon" ? numIn(r.charges, 1, 99, item.charges || 1) : 0,
            image: str(r.image, 300),
            sound: str(r.sound, 300),
            volume: Math.min(1, Math.max(0, Number.isFinite(Number(r.volume)) ? Number(r.volume) : 1)),
            // a blurb saved while it was still the old default text follows the default (the potato no longer benches anyone)
            blurb: typeof r.blurb === "string" && !OLD_BLURBS.includes(r.blurb) ? r.blurb.slice(0, 120) : item.blurb,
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
        // what the streamer changed on the other games' lists (michelinGames.ts)
        games: normalizeGameBoxes(r.games),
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
const gameSeen: { [userId: number]: { open: boolean, at: number, version: string, tv: boolean, game: string } } = {};

// the game's read said its kitchen is open (or closed). an old game that doesn't say leaves this alone.
// tv: the game is showing videos (SlopTV or the clip show) and the kitchen stands still behind them
export function noteGameOpen(session: TimerUserSession, open: any, version?: any, now = Date.now(), tv?: any, game?: any){
    if (open === undefined || open === null || open === "")
        return;
    const was = michelinLive(session, now);
    const wasGame = gameNow(session, now);
    gameSeen[session.userId] = { open: open === true || open === "1" || open === "true", at: now, version: str(version, 20), tv: tv === true || tv === "1" || tv === "true", game: /^[a-z0-9]{1,20}$/.test(String(game || "")) ? String(game) : "" };
    return was !== michelinLive(session, now) || wasGame !== gameNow(session, now);
}

export function gameOpenView(session: TimerUserSession, now = Date.now()): { known: boolean, open: boolean, at: number, version: string } {
    const g = gameSeen[session.userId];
    if (!g || now - g.at >= GAME_FRESH_MS)
        return { known: false, open: false, at: g ? g.at : 0, version: g ? g.version : "" };
    return { known: true, open: g.open, at: g.at, version: g.version };
}

// which of the game's games is on, as it says on every read ("gta", "slopmon", "lobby"...). "" = it didn't say
export function gameNow(session: TimerUserSession, now = Date.now()): string {
    return gameOpenView(session, now).known ? gameSeen[session.userId].game : "";
}

// whose michelin boxes are in play: the game that's on, or the kitchen's when it has none of its own (or an older
// version of the game doesn't say)
export function boxGame(session: TimerUserSession, now = Date.now()): string {
    const g = gameNow(session, now);
    return BOX_GAMES[g] ? g : "kitchen";
}

// the michelin prizes of one game, set up the way the streamer has them
export function michelinPrizes(session: TimerUserSession, game = boxGame(session)): any[] {
    const cfg = miSettings(session);
    return gamePrizes(cfg.prizes, cfg.games, game);
}

// is the game showing videos instead of the kitchen? (it says so on every read; silence counts as no)
export function gameOnTv(session: TimerUserSession, now = Date.now()): boolean {
    return gameOpenView(session, now).known && gameSeen[session.userId].tv;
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
    kind?: "box" | "weapon" // box: an event the box landed on; weapon: a held weapon used in the kitchen
    target?: string     // weapon: who it's aimed at (a login, "gordon" or "random")
    blocked?: boolean   // weapon: the target's PHD Flopper took it
    item: string        // the event id (nyquil, cursed, ...)
    title: string       // what the reel landed on, as the tab names it
    login: string       // who opened it
    by: string          // their display name
    seconds: number     // how long it runs (extra: how much time it adds)
    at: number          // when it landed
    taken?: number      // when the game said it has it
    test?: boolean      // a rehearsal from the tab's Test button: runs in the kitchen, but never refunds a box or adds time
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
    return raw.filter((o: any) => o && typeof o.id === "string" && (MICHELIN_IDS.includes(o.item) || GAME_BOX_IDS.includes(o.item) || KITCHEN_WEAPONS.includes(o.item)) && typeof o.login === "string")
        .slice(-20)
        .map((o: any) => ({
            id: o.id.slice(0, 40), item: o.item, title: str(o.title, 60), login: o.login.slice(0, 25), by: str(o.by, 25),
            seconds: numIn(o.seconds, 0, 3600, 60), at: Number(o.at) || Date.now(), ...(o.taken ? { taken: Number(o.taken) } : {}), ...(o.test ? { test: true } : {}),
            ...(o.kind === "weapon" ? { kind: "weapon" as const, target: str(o.target, 25), blocked: !!o.blocked } : {}),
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
    return michelinPending(session).find((o) => o.kind !== "weapon") || null;
}

// what the game reads, next to the clock
// who holds a PHD Flopper (the timer's timeout shield), for the game's own hits: a nuke, a monkey bomb, the hot potato
export function shieldHolders(session: TimerUserSession): { [login: string]: number } {
    const out: { [login: string]: number } = {};
    const led = session.shields || {};
    for (const k of Object.keys(led).slice(0, 500))
        if (led[k] && led[k].count > 0)
            out[k] = led[k].count;
    return out;
}

// (2026-12-19: "wallet doesnt show how many mibs you have") how many unopened michelin boxes each viewer holds here, so the
// game's !wallet can say it. the same ledger !mb counts from.
export function michelinHolders(session: TimerUserSession): { [login: string]: number } {
    const out: { [login: string]: number } = {};
    const led = (session as any).michelinBoxes || {};
    for (const k of Object.keys(led).slice(0, 500))
        if (led[k] && led[k].count > 0)
            out[k] = Math.trunc(Number(led[k].count) || 0);
    return out;
}

// the command chat uses for michelin boxes right now. while they're the ones in play the mystery box is off, so
// its own command (!mb) opens and counts michelin boxes: nobody has to learn a new one for twitch plays. !mib
// keeps working all the time.
export function michelinChatCommand(session: TimerUserSession, now = Date.now()): string {
    return michelinLive(session, now) ? String((session as any).mysteryBoxSettings?.command || "mb") : miSettings(session).command;
}

export function michelinForGame(session: TimerUserSession, now = Date.now()){
    const cfg = miSettings(session);
    return {
        // the timer runs michelin boxes: the game stops handing out its own and sends what it would have handed
        // out here instead. on while the feature is on, whatever the mode.
        managed: cfg.enabled && cfg.mode !== "off",
        live: michelinLive(session, now),
        command: michelinChatCommand(session, now),
        opens: michelinPending(session).map((o) => ({ id: o.id, kind: o.kind || "box", item: o.item, title: o.title, ...(o.test ? { test: true } : {}), login: o.login, by: o.by, seconds: o.seconds, at: o.at,
            ...(o.kind === "weapon" ? { target: o.target || "", blocked: !!o.blocked } : {}) })),
        shields: shieldHolders(session),
        boxes: michelinHolders(session),
    };
}
