import test from "node:test";
import assert from "node:assert/strict";
import { TimerUserSession } from "../src/types";
import { bus } from "../src/bus";
import { startSlophouseFeed, feedEvents, observeState, sourceOf, byOf, markGameRead, schizoByGame } from "../src/platforms/slophouseFeed";

const sessions: { [id: number]: TimerUserSession } = {};
startSlophouseFeed((id) => sessions[id]);
let nextId = 5000;
function session(): TimerUserSession {
    const s = { userId: nextId++, endTime: Date.now() + 3600_000, mysterybox: { isTest: false } } as any;
    sessions[s.userId] = s;
    return s;
}
const log = (s: TimerUserSession, action: string, addedMs: number, newMs = 3600_000) =>
    bus.emit("logEntry", s.userId, { t: Date.now(), action, oldMs: newMs - addedMs, newMs, addedMs });

test("time added is reported with how much, from whom, from where, and the clock after", () => {
    const s = session();
    log(s, "[twitch] Tier 1 sub (ann)", 70_000, 3670_000);
    log(s, "[twitch] Cheer 500 bits (Bob_99)", 70_000);
    log(s, "[streamlabs] Donation $5 from carl", 70_000);
    log(s, "[fourthwall] order $20 from dee (x2 double time)", 560_000);
    log(s, "mystery box: +5 MINUTES", 300_000);
    log(s, "[slophouse] tips from ann, bob (game #3)", 16_000);
    const e = feedEvents(s.userId);
    assert.deepEqual(e.map((x) => [x.kind, x.source, x.by || "", x.seconds]), [
        ["add", "sub", "ann", 70], ["add", "bits", "Bob_99", 70], ["add", "tip", "carl", 70],
        ["add", "shop", "dee", 560], ["add", "box", "", 300], ["add", "slophouse", "ann", 16],
    ]);
    assert.equal(e[0].clockSec, 3670);
    assert.equal(e[3].item, "double time");
    assert.ok(e.every((x) => typeof x.id === "string" && x.at > 0));
    assert.equal(new Set(e.map((x) => x.id)).size, e.length, "ids never repeat");
});

test("a dashboard 'set the time' and a change of nothing aren't events", () => {
    const s = session();
    log(s, "Manual change", 999_000);
    log(s, "[twitch] Tier 1 sub (ann)", 0); // stopped at zero: nothing landed
    assert.equal(feedEvents(s.userId).length, 0);
});

test("a box landing is one event with the prize and the opener, and its time prize is credited to them", () => {
    const s = session();
    const view = { phase: "reveal", nonce: 7, opener: "Zed", kind: "mystery", prize: { id: "raygun", name: "RAYGUN" } };
    bus.emit("mysterybox", s.userId, { ...view, phase: "spinning" });
    bus.emit("mysterybox", s.userId, view);
    bus.emit("mysterybox", s.userId, view); // the same reveal pushed again (a sync) is not a second box
    log(s, "mystery box: +5 MINUTES", 300_000);
    const e = feedEvents(s.userId);
    assert.deepEqual(e.map((x) => [x.kind, x.source, x.item, x.by]), [["box", "mystery", "RAYGUN", "Zed"], ["add", "box", undefined, "Zed"]]);
    bus.emit("mysterybox", s.userId, { ...view, nonce: 8, kind: "wonder", prize: { id: "snap", name: "THE SNAP" } });
    assert.equal(feedEvents(s.userId).at(-1)!.source, "wonder");
});

test("the dashboard's test box is not reported", () => {
    const s = session();
    (s as any).mysterybox.isTest = true;
    bus.emit("mysterybox", s.userId, { phase: "reveal", nonce: 1, opener: "x", prize: { name: "BYE-BYE" } });
    assert.equal(feedEvents(s.userId).length, 0);
});

test("freezes and boosts are reported when they start and when they end", () => {
    const s = session();
    const now = Date.now();
    (s as any).timerPause = { until: now + 60_000, reason: "TIME BOMB", remainingMs: 1800_000 };
    bus.emit("sync", s.userId);
    bus.emit("sync", s.userId); // still frozen: nothing new
    (s as any).timeBoost = { until: now + 60_000, factor: 2, reason: "bonfire sale" };
    observeState(s);
    (s as any).timerPause = undefined;
    (s as any).timeBoost = undefined;
    observeState(s);
    const e = feedEvents(s.userId);
    assert.deepEqual(e.map((x) => [x.kind, x.item, x.on]), [
        ["freeze", "TIME BOMB", undefined], ["double", "x2 bonfire sale", true],
        ["resume", undefined, undefined], ["double", "x2 bonfire sale", false],
    ]);
    assert.equal(e[0].clockSec, 1800);
});

test("the feed keeps only the last hundred", () => {
    const s = session();
    for (let i = 0; i < 130; i++)
        log(s, `[twitch] Tier 1 sub (u${i})`, 70_000);
    const e = feedEvents(s.userId);
    assert.equal(e.length, 100);
    assert.equal(e.at(-1)!.by, "u129");
});

test("labels: sources and names", () => {
    assert.equal(sourceOf("[twitch] 5x Tier 1 gift sub from Gifty"), "sub");
    assert.equal(byOf("[twitch] 5x Tier 1 gift sub from Gifty"), "Gifty");
    assert.equal(sourceOf("[twitch] Command: sub t1 1"), "manual");
    assert.equal(sourceOf("[youtube] Super Chat $5.00 from Yo"), "tip");
    assert.equal(sourceOf("wonder box: +10 MINUTES"), "box");
    assert.equal(byOf("[slophouse] game time (game #4)"), "");
});

// the streamer picked the game's voices, and the game is reading with its voices connected
function gameVoices(s: TimerUserSession){
    (s as any).connections = { slophouse: { schizoVoice: "game" } };
    markGameRead(s.userId, true);
}

test("the schizo prize: its start, each line it reads, and its end", () => {
    const s = session();
    gameVoices(s);
    const now = Date.now();
    (s as any).schizo = { nonce: 1, startedAt: now, until: now + 90_000, name: "SCHIZO CHAT" };
    bus.emit("mysterybox", s.userId, { phase: "idle" });
    bus.emit("schizoLine", s.userId, { nonce: 1, name: "Ann", text: "hello gordon", t: now });
    bus.emit("schizoLine", s.userId, { nonce: 1, name: "Bob", text: "   ", t: now }); // nothing to read
    (s as any).schizo.nonce = 2; // a second one landed: it runs longer, and says so
    (s as any).schizo.until = now + 150_000;
    observeState(s);
    (s as any).schizo = undefined;
    bus.emit("mysterybox", s.userId, { phase: "idle" });
    const e = feedEvents(s.userId);
    assert.deepEqual(e.map((x) => [x.kind, x.on, x.item, x.text, x.by]), [
        ["schizo", true, "SCHIZO CHAT", undefined, undefined],
        ["schizo", undefined, undefined, "hello gordon", "Ann"],
        ["schizo", true, "SCHIZO CHAT", undefined, undefined],
        ["schizo", false, undefined, undefined, undefined],
    ]);
    assert.ok(e[0].seconds! >= 89 && e[0].seconds! <= 90);
    assert.ok(e[2].seconds! >= 149);
});

test("a schizo line that arrives before its start was seen still sends the start first", () => {
    const s = session();
    gameVoices(s);
    (s as any).schizo = { nonce: 1, until: Date.now() + 60_000, name: "Schizo" };
    bus.emit("schizoLine", s.userId, { name: "Ann", text: "first" });
    assert.deepEqual(feedEvents(s.userId).map((x) => [x.on, x.text]), [[true, undefined], [undefined, "first"]]);
});

test("schizo lines go to the game only when it's picked and the game is reading with its voices; otherwise the browser keeps them", () => {
    const s = session();
    const now = Date.now();
    (s as any).schizo = { nonce: 1, until: now + 60_000, name: "Schizo" };
    const lines = () => feedEvents(s.userId).filter((x) => x.text).length;
    const say = (t: string) => bus.emit("schizoLine", s.userId, { name: "Ann", text: t, t: Date.now() });

    say("browser voice is the default"); // no choice made
    assert.equal(schizoByGame(s), false);
    (s as any).connections = { slophouse: { schizoVoice: "game" } };
    say("picked, but the game never read"); // game closed
    markGameRead(s.userId, false);
    say("game reading, Local Voices offline");
    assert.equal(lines(), 0);
    assert.ok(feedEvents(s.userId).some((x) => x.kind === "schizo" && x.on === true), "the start still goes out (gordon can react)");

    markGameRead(s.userId, true);
    assert.equal(schizoByGame(s), true);
    say("the game reads this one");
    assert.equal(lines(), 1);
    assert.equal(schizoByGame(s, Date.now() + 16_000), false, "a game that stopped reading 16 s ago hands it back");
    (s as any).connections.slophouse.schizoVoice = "browser";
    say("switched back off");
    assert.equal(lines(), 1);
});
