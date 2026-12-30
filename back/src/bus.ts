import { EventEmitter } from "events";

// decouples timer/log from the WS layer: timer/log emit here, api subscribes + broadcasts.
// replaces the old gWSSync/gWSLog globals.
export const bus = new EventEmitter();

export function emitSync(userId: number) {
    bus.emit("sync", userId);
}

export function emitLog(userId: number, entry: any) {
    bus.emit("logEntry", userId, entry);
}

// tell this user's /events browser source(s) to play a clip. api.ts routes it to page=events clients only.
export function emitPlayEvent(userId: number, payload: any) {
    bus.emit("playEvent", userId, payload);
}

// tell the same source(s) a clip is due shortly, so they can download it before it's needed.
export function emitPreloadEvent(userId: number, payload: any) {
    bus.emit("preloadEvent", userId, payload);
}

// purchase alert for this user's /fwalert browser source(s). api.ts routes it to page=fwalert clients only.
export function emitFwAlert(userId: number, payload: any) {
    bus.emit("fwAlert", userId, payload);
}

// live entry for this user's /fwactivity feed page(s). api.ts routes it to page=fwactivity clients only.
export function emitFwActivity(userId: number, entry: any) {
    bus.emit("fwActivityEntry", userId, entry);
}

// firesale state for this user's /firesale browser source(s). api.ts routes it to page=firesale clients, and
// also to the dashboard so the Firesale tab can show the run live.
export function emitFiresale(userId: number, payload: any) {
    bus.emit("firesale", userId, payload);
}

// raffle state for this user's /raffle browser source(s), and the dashboard's Raffle tab. same route as the
// firesale's.
export function emitRaffle(userId: number, payload: any) {
    bus.emit("raffle", userId, payload);
}

// mystery box state for this user's /mysterybox browser source(s). api.ts routes it to page=mysterybox
// clients, and also to the dashboard so the Mystery Box tab can watch the reel spin.
export function emitMysteryBox(userId: number, payload: any) {
    bus.emit("mysterybox", userId, payload);
}

// one chat line for this user's /mysterybox browser source(s) to read aloud, while a schizo prize runs.
// api.ts routes it to page=mysterybox clients only — the voice is in the source, the tab has no use for it.
export function emitSchizoLine(userId: number, payload: any) {
    bus.emit("schizoLine", userId, payload);
}

// quick revive state for this user's /mysterybox browser source(s) and the dashboard's Mystery Box tab —
// the challenge runs on that same source, so it goes wherever the reel goes.
export function emitQuickRevive(userId: number, payload: any) {
    bus.emit("quickRevive", userId, payload);
}

// a line for this user's dashboard terminal. api.ts routes it to page=settings clients only. ok=true prints it
// green, for the things that go right and still deserve to be visible (a mod's chat command landing).
export function emitTerminal(userId: number, message: string, ok = false) {
    bus.emit("terminalLine", userId, message, ok);
}

// the one way to report a recovered error: full detail to the server console, a short red line to the
// dashboard terminal. used wherever a sub-event / timer-change failure must be visible to the operator.
export function reportError(userId: number, context: string, err: any) {
    console.log(`ERROR ${context}:`, err);
    emitTerminal(userId, `ERROR ${context}: ${(err && err.message) || String(err)}`);
}
