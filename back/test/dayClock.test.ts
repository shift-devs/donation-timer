import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_DAY_CLOCK, normalizeWidgetSettings, patchDayClock } from "../src/widgetSettings";
import { dayClockDay } from "../../front/src/dayClock";

const at = Date.parse;

test("existing widget settings gain Day Clock defaults", () => {
    const settings = normalizeWidgetSettings({ align: "right", bgColor: "#123456", peakHour: 12 });
    assert.deepEqual(settings.dayClock, DEFAULT_DAY_CLOCK);
    assert.equal(settings.align, "right");
    assert.equal(settings.bgColor, "#123456");
    assert.equal(settings.peakHour, 12);
    for (const dayClock of [null, [], "DAY", true]) {
        assert.deepEqual(normalizeWidgetSettings({ dayClock }).dayClock, DEFAULT_DAY_CLOCK);
    }
});

test("Day Clock settings accept valid fields and round-trip through JSON", () => {
    const dayClock = {
        day: 12, setAt: at("2027-03-14T06:59:59Z"), rollover: "23:59", label: "STREAM DAY",
        hourFormat: "24h", showSeconds: true, fontSize: 80, color: "#Ab1234", bgColor: "transparent",
    };
    const settings = normalizeWidgetSettings(JSON.parse(JSON.stringify({ dayClock })));
    assert.deepEqual(settings.dayClock, dayClock);
    assert.equal(normalizeWidgetSettings({ dayClock: { label: "" } }).dayClock.label, "");
});

test("Day Clock rejects malformed types and values and bounds font size and label", () => {
    const dayClock = normalizeWidgetSettings({ dayClock: {
        day: "12", setAt: -1, rollover: "24:00", label: {}, hourFormat: "am", showSeconds: "false",
        fontSize: "90", color: "transparent", bgColor: "url(example)",
    } }).dayClock;
    assert.deepEqual(dayClock, DEFAULT_DAY_CLOCK);
    for (const day of [0, -1, 1.5, 100001, Infinity, NaN]) {
        assert.equal(normalizeWidgetSettings({ dayClock: { day } }).dayClock.day, 1);
    }
    for (const rollover of ["1:03", "00:60", " 09:00", "12:00:00", "10:00\n"]) {
        assert.equal(normalizeWidgetSettings({ dayClock: { rollover } }).dayClock.rollover, "00:00");
    }
    assert.deepEqual(normalizeWidgetSettings({ dayClock: { fontSize: 999, label: "x".repeat(30) } }).dayClock,
        { ...DEFAULT_DAY_CLOCK, fontSize: 400, label: "x".repeat(24) });
    assert.equal(normalizeWidgetSettings({ dayClock: { fontSize: 2 } }).dayClock.fontSize, 8);
});

test("only a valid day edit stamps server time and partial patches preserve omitted values", () => {
    const setAt = at("2027-01-10T12:00:00Z");
    const now = at("2027-01-12T12:00:00Z");
    const initial = normalizeWidgetSettings({ dayClock: { day: 12, setAt, rollover: "08:00" } }).dayClock;
    const appearance = patchDayClock(initial, { bgColor: "transparent", setAt: 100 }, now);
    assert.deepEqual(appearance, { ...initial, bgColor: "transparent" });
    assert.deepEqual(patchDayClock(appearance, { day: "8", rollover: "garbage" }, now), appearance);
    assert.deepEqual(patchDayClock(appearance, { day: 12, setAt: 100 }, now), { ...appearance, setAt: now });
});

function shown(setAt: string, now: string, rollover = "00:00"): number {
    return dayClockDay({ day: 12, setAt: at(setAt), rollover }, at(now));
}

test("midnight in winter increments at the boundary and counts several missed rollovers", () => {
    const setAt = "2027-01-11T04:59:59.999Z";
    assert.equal(shown(setAt, setAt), 12);
    assert.equal(shown(setAt, "2027-01-11T05:00:00Z"), 13);
    assert.equal(shown(setAt, "2027-01-15T04:59:59Z"), 16);
    assert.equal(shown(setAt, "2027-01-15T05:00:00Z"), 17);
});

test("a non-midnight rollover counts only boundaries strictly after the day was set", () => {
    const rollover = "15:30";
    const boundary = "2027-01-11T20:30:00Z";
    assert.equal(shown("2027-01-11T20:29:59.999Z", boundary, rollover), 13);
    assert.equal(shown(boundary, "2027-01-12T20:29:59Z", rollover), 12);
    assert.equal(shown("2027-01-11T20:30:00.001Z", "2027-01-12T20:29:59Z", rollover), 12);
    assert.equal(shown("2027-01-11T20:30:00.001Z", "2027-01-12T20:30:00Z", rollover), 13);
});

test("midnight rollovers follow the 23-hour and 25-hour Eastern days", () => {
    const spring = "2027-03-14T04:59:59Z";
    assert.equal(shown(spring, "2027-03-14T05:00:00Z"), 13);
    assert.equal(shown(spring, "2027-03-15T03:59:59Z"), 13);
    assert.equal(shown(spring, "2027-03-15T04:00:00Z"), 14);
    const fall = "2027-11-07T03:59:59Z";
    assert.equal(shown(fall, "2027-11-07T04:00:00Z"), 13);
    assert.equal(shown(fall, "2027-11-08T04:59:59Z"), 13);
    assert.equal(shown(fall, "2027-11-08T05:00:00Z"), 14);
});

test("a skipped rollover moves forward by the gap and a repeated rollover occurs once", () => {
    assert.equal(shown("2027-03-14T06:59:59Z", "2027-03-14T07:29:59Z", "02:30"), 12);
    assert.equal(shown("2027-03-14T06:59:59Z", "2027-03-14T07:30:00Z", "02:30"), 13);
    assert.equal(shown("2027-11-07T05:29:59Z", "2027-11-07T05:30:00Z", "01:30"), 13);
    assert.equal(shown("2027-11-07T05:29:59Z", "2027-11-07T06:15:00Z", "01:30"), 13);
    assert.equal(shown("2027-11-07T06:29:59Z", "2027-11-07T06:30:00Z", "01:30"), 12);
    assert.equal(shown("2027-11-07T06:29:59Z", "2027-11-08T06:30:00Z", "01:30"), 13);
});
