import test from "node:test";
import assert from "node:assert/strict";
import { bus } from "../src/bus";
import { sessions } from "../src/session";
import { tickTimerEvents } from "../src/scheduler";

const HOUR = 3600_000, MIDNIGHT = Date.parse("2026-12-30T05:00:00Z");
const clip = (id: string, extra: any) => ({
    id, name: id, enabled: true, mediaKind: "video", mediaSrc: `http://media/${id}.mp4`, volume: 1,
    triggers: [{ id: "t", type: "daily", dailyTime: "00:00", tz: "America/New_York" }], ...extra,
});
// the way the midnight clips are set up: one per range of hours left on the timer
const clips = [
    clip("under50", { maxRemainingMs: 50 * HOUR }),
    clip("50to100", { minRemainingMs: 50 * HOUR + 1, maxRemainingMs: 100 * HOUR }),
    clip("over100", { minRemainingMs: 100 * HOUR + 1 }),
];

// run the scheduler's own five-second tick across midnight with `hours` left at midnight, optionally adding
// time partway through. returns what was played and what was loaded ahead.
function night(hours: number, addAt = 0, addHours = 0) {
    const real = Date.now, played: string[] = [], early: string[] = [];
    const onPlay = (_: number, p: any) => played.push(p.id), onEarly = (_: number, p: any) => early.push(p.id);
    const session: any = { userId: 990000 + Math.floor(Math.random() * 9999), timerEvents: clips, endTime: MIDNIGHT + hours * HOUR };
    bus.on("playEvent", onPlay); bus.on("preloadEvent", onEarly);
    sessions.push(session);
    try {
        for (let t = MIDNIGHT - 10 * 60_000 + 2000; t < MIDNIGHT + 10 * 60_000; t += 5000) {
            if (addHours && t >= addAt) { session.endTime += addHours * HOUR; addHours = 0; }
            Date.now = () => t;
            tickTimerEvents();
        }
    } finally {
        Date.now = real;
        sessions.splice(sessions.indexOf(session), 1);
        bus.off("playEvent", onPlay); bus.off("preloadEvent", onEarly);
    }
    return { played, early: Array.from(new Set(early)) };
}

test("exactly one midnight clip plays, the one for the hours left", () => {
    for (const [hours, want] of [[3, "under50"], [49.9, "under50"], [50.1, "50to100"], [99.9, "50to100"], [100.1, "over100"], [108, "over100"], [400, "over100"]] as [number, string][])
        assert.deepEqual(night(hours).played, [want], `${hours} hours left`);
});

test("the clip loaded ahead is the one that plays", () => {
    for (const hours of [3, 75, 108]) {
        const n = night(hours);
        assert.deepEqual(n.early, n.played);
    }
});

test("time added just before midnight still switches to the right clip", () => {
    const n = night(99.5, MIDNIGHT - 60_000, 2); // loaded the under-100 clip, then two hours went on
    assert.deepEqual(n.played, ["over100"]);
    assert.deepEqual(n.early, ["50to100", "over100"]);
    assert.deepEqual(night(99.5, MIDNIGHT - 2000, 2).played, ["over100"]); // no time left to load it ahead
});
