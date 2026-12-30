import test from "node:test";
import assert from "node:assert/strict";
import { preloadDue as due } from "../src/scheduler";

const HOUR = 3600_000;
const preloadDue = (ev: any, now: number, endTime = now + 100 * HOUR) => due(ev, now, endTime);

const event = (trigger: any, extra: any = {}) => ({
    enabled: true, mediaSrc: "/media/clip.mp4", mediaKind: "video", triggers: [{ id: "t", ...trigger }], ...extra,
});
const midnight = { type: "daily", dailyTime: "00:00", tz: "America/New_York" };
const at = (iso: string) => Date.parse(iso);

test("a midnight clip is sent ahead in the last five minutes of the day before", () => {
    assert.equal(preloadDue(event(midnight), at("2026-12-30T04:54:59Z")), false);
    assert.equal(preloadDue(event(midnight), at("2026-12-30T04:55:00Z")), true);
    assert.equal(preloadDue(event(midnight), at("2026-12-30T04:59:59Z")), true);
    assert.equal(preloadDue(event(midnight), at("2026-12-30T05:00:00Z")), false);
});

test("a midnight clip is still sent ahead on the days the clocks change", () => {
    assert.equal(preloadDue(event(midnight), at("2027-03-14T04:57:00Z")), true);  // EST into the 23-hour day
    assert.equal(preloadDue(event(midnight), at("2027-03-15T03:57:00Z")), true);  // EDT out of it
});

test("one-off clips are sent ahead, past ones aren't", () => {
    const now = at("2026-12-30T12:00:00Z");
    assert.equal(preloadDue(event({ type: "once", onceAt: now + 60_000 }), now), true);
    assert.equal(preloadDue(event({ type: "once", onceAt: now - 60_000 }), now), false);
});

test("nothing to send for youtube, disabled, raffle-only or platform-triggered events", () => {
    const now = at("2026-12-30T04:57:00Z");
    assert.equal(preloadDue(event(midnight, { mediaKind: "youtube" }), now), false);
    assert.equal(preloadDue(event(midnight, { enabled: false }), now), false);
    assert.equal(preloadDue(event(midnight, { mediaSrc: "" }), now), false);
    assert.equal(preloadDue(event({ type: "gift" }), now), false);
});

test("of several clips at the same time, only the one whose hours-remaining window fits is sent", () => {
    const now = at("2026-12-30T04:57:00Z"), instant = at("2026-12-30T05:00:00Z");
    const low = event(midnight, { maxRemainingMs: 100 * HOUR }), high = event(midnight, { minRemainingMs: 100 * HOUR + 1 });
    assert.equal(preloadDue(low, now, instant + 50 * HOUR), true);
    assert.equal(preloadDue(high, now, instant + 50 * HOUR), false);
    assert.equal(preloadDue(low, now, instant + 108 * HOUR), false);
    assert.equal(preloadDue(high, now, instant + 108 * HOUR), true);
});
