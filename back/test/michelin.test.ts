// the michelin box: a third box for hell's slophouse's twitch plays, switched on and off by the game's kitchen
import test from "node:test";
import assert from "node:assert/strict";
import http from "http";
import { AddressInfo } from "net";
import { TimerUserSession } from "../src/types";
import { bus } from "../src/bus";
import { normalizeSlophouse, newSlophouseSecret, handleSlophouseHttp, SLOPHOUSE_TIMER_PATH, SLOPHOUSE_MICHELIN_PATH } from "../src/platforms/slophouse";
import { normalizeMichelinBox, noteGameOpen, gameOnTv, michelinLive, michelinForGame, michelinPending, GAME_FRESH_MS, UNTAKEN_REFUND_MS, MICHELIN_IDS } from "../src/michelin";
import {
    normalizeMysteryBox, normalizeWonderBox, openMysteryBox, boxCount, grantMysteryBox, openBlockedBy, endMysteryBox,
    creditGiftedSubs, handleMysteryBoxChat, remindUnopened, expireMichelinOpens, settleMichelinOpen, normalizePrizes, getMysteryBox,
} from "../src/mysterybox";

let nextId = 5000;
function session(mi: any = {}): TimerUserSession {
    const s: any = {
        userId: nextId++,
        name: "test",
        endTime: Date.now() + 3600_000,
        connections: { slophouse: normalizeSlophouse({ secret: newSlophouseSecret(), enabled: true }) },
        mysteryBoxSettings: normalizeMysteryBox({ spinSec: 1, revealHoldSec: 1, giftSubsEnabled: true, giftSubsPerBox: 5, prizes: [{ name: "Nothing", weight: 10, effect: { kind: "none" } }] }),
        michelinBoxSettings: normalizeMichelinBox(mi),
        mysteryBoxes: {}, wonderBoxes: {}, michelinBoxes: {}, michelinPending: [],
    };
    s.wonderBoxSettings = normalizeWonderBox({}, s.mysteryBoxSettings);
    return s;
}
const land = () => new Promise((r) => setTimeout(r, 1300));

test("the item list is always the game's fourteen events, in its order, keeping what the streamer set", () => {
    const cfg = normalizeMichelinBox({ command: "!MIB", prizes: [{ id: "ray", weight: 4 }, { id: "nuke", weight: 9, seconds: 30, name: "ZAP" }, { id: "bogus", weight: 5 }] });
    assert.deepEqual(cfg.prizes.map((p: any) => p.id), MICHELIN_IDS);
    assert.deepEqual(MICHELIN_IDS.slice(0, 14), ["nyquil", "cursed", "nice", "buzz", "extra", "laxative", "birth", "broadcast", "swap", "purge", "poison", "hostage", "twogordons", "special"]);
    assert.deepEqual(MICHELIN_IDS.slice(14), ["nuke", "timebomb", "potato", "raygun", "thundergun", "fuckyougun", "firstaid", "icestaff", "monkeybomb", "shield"]);
    const ray = cfg.prizes.find((p: any) => p.id === "nuke");
    assert.ok(!cfg.prizes.some((p: any) => p.id === "ray"), "the old separate ray gun event is gone: a box's ray gun is the shared RAY GUN SHOTS");
    assert.equal(ray.weight, 9);
    assert.equal(ray.seconds, 30);
    assert.equal(ray.name, "ZAP");
    assert.equal(cfg.command, "mib");
    assert.equal(cfg.mode, "auto");
    // box games can pay michelin boxes
    assert.equal(normalizePrizes([{ name: "cup", weight: 1, effect: { kind: "cup", boxKind: "michelin" } }])[0].effect.boxKind, "michelin");
});

test("auto: on only while the game says its kitchen is open, and off again when the game goes quiet", () => {
    const s = session();
    const t = Date.now();
    assert.equal(michelinLive(s, t), false, "never heard from the game");
    noteGameOpen(s, undefined, "", t);
    assert.equal(michelinLive(s, t), false, "an old game that doesn't say changes nothing");
    noteGameOpen(s, "1", "0.8.5", t);
    assert.equal(michelinLive(s, t), true);
    assert.equal(michelinLive(s, t + GAME_FRESH_MS + 1), false, "a game that stopped reading counts as closed");
    noteGameOpen(s, "0", "0.8.5", t);
    assert.equal(michelinLive(s, t), false);
    assert.equal(michelinLive(session({ mode: "on" })), true, "on by hand");
    const off = session({ mode: "off" });
    noteGameOpen(off, "1", "", t);
    assert.equal(michelinLive(off, t), false, "off by hand");
    const disabled = session({ enabled: false });
    noteGameOpen(disabled, "1", "", t);
    assert.equal(michelinLive(disabled, t), false);
});

test("kitchen open: mystery and wonder boxes can't be opened, Michelin boxes can; closed: the other way round", () => {
    const s = session();
    grantMysteryBox(s, "ann", "Ann", 1);
    grantMysteryBox(s, "ann", "Ann", 1, "", "michelin");
    noteGameOpen(s, "1");
    assert.match(openBlockedBy(s, "mystery"), /off while the kitchen is open.*!mb open/);
    assert.match(openBlockedBy(s, "wonder"), /off while the kitchen is open/);
    assert.equal(openBlockedBy(s, "michelin"), "");
    const r = openMysteryBox(s, "ann", "Ann", "mystery");
    assert.equal(r.ok, false);
    assert.equal(boxCount(s, "ann"), 1, "kept: nothing anybody holds is touched");
    noteGameOpen(s, "0");
    assert.match(openBlockedBy(s, "michelin"), /only open while the kitchen is open/);
    assert.equal(openBlockedBy(s, "mystery"), "");
    assert.equal(openMysteryBox(s, "ann", "Ann", "michelin").ok, false);
    assert.equal(boxCount(s, "ann", "michelin"), 1);
    endMysteryBox(s);
});

test("an opened Michelin box goes to the game, which takes it, starts it, and only then can the next one open", async () => {
    const s = session({ prizes: MICHELIN_IDS.map((id) => id === "nyquil" ? { id, weight: 1, seconds: 240 } : { id, weight: 0 }) });
    grantMysteryBox(s, "ann", "Ann", 2, "", "michelin");
    const key = s.connections.slophouse.secret;
    const server = http.createServer((req, res) => handleSlophouseHttp(req, res, [s], () => {}));
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const read = async (open = "1") => (await fetch(`${base}${SLOPHOUSE_TIMER_PATH}?open=${open}&v=0.8.5`, { headers: { Authorization: `Bearer ${key}` } })).json();
    const post = async (body: any) => fetch(base + SLOPHOUSE_MICHELIN_PATH, { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    try {
        let j = await read();
        assert.equal(j.michelin.managed, true);
        assert.equal(j.michelin.live, true, "the read that says the kitchen is open switches it on");
        assert.deepEqual(j.michelin.opens, []);
        assert.equal(openMysteryBox(s, "ann", "Ann", "michelin").ok, true);
        assert.equal(getMysteryBox(s).kind, "michelin");
        assert.equal(boxCount(s, "ann", "michelin"), 1, "spent when it opens");
        await land();
        j = await read();
        assert.equal(j.michelin.opens.length, 1);
        const o = j.michelin.opens[0];
        assert.deepEqual([o.item, o.login, o.by, o.seconds], ["nyquil", "ann", "Ann", 240]);
        assert.equal((await post({ id: o.id, state: "taken" })).status, 200);
        endMysteryBox(s);
        assert.match(openBlockedBy(s, "michelin"), /is in the kitchen, waiting for the event that's on to finish/, "one box in the kitchen at a time (taken: it is waiting its turn)");
        assert.equal((await post({ id: o.id, state: "started" })).status, 200);
        assert.equal(michelinPending(s).length, 0);
        assert.equal(openBlockedBy(s, "michelin"), "");
        assert.equal((await post({ id: o.id, state: "started" })).status, 200, "a repeat after a lost reply is fine");
        assert.equal(boxCount(s, "ann", "michelin"), 1, "and gives nothing back");
        assert.equal((await post({ id: o.id, state: "eaten" })).status, 400);
    } finally {
        server.close();
        endMysteryBox(s);
    }
});

test("a box the kitchen can't run, or the game never picks up, goes back to its opener", async () => {
    const s = session({ mode: "on", prizes: MICHELIN_IDS.map((id) => ({ id, weight: id === "cursed" ? 1 : 0 })) });
    grantMysteryBox(s, "bob", "Bob", 1, "", "michelin");
    assert.equal(openMysteryBox(s, "bob", "Bob", "michelin").ok, true);
    await land();
    const [o] = michelinPending(s);
    assert.ok(o);
    assert.equal(boxCount(s, "bob", "michelin"), 0);
    settleMichelinOpen(s, o.id, "refund", "the kitchen is closed");
    assert.equal(boxCount(s, "bob", "michelin"), 1);
    assert.equal(michelinPending(s).length, 0);

    endMysteryBox(s);
    assert.equal(openMysteryBox(s, "bob", "Bob", "michelin").ok, true);
    await land();
    const [o2] = michelinPending(s);
    expireMichelinOpens(s, o2.at + UNTAKEN_REFUND_MS - 1000);
    assert.equal(michelinPending(s).length, 1, "not yet");
    expireMichelinOpens(s, o2.at + UNTAKEN_REFUND_MS + 1);
    assert.equal(michelinPending(s).length, 0);
    assert.equal(boxCount(s, "bob", "michelin"), 1);
    endMysteryBox(s);
});

test("the game's own box triggers land in the timer's wallet, once per id; switched off, the game keeps them", async () => {
    const s = session();
    const off = session({ enabled: false });
    off.connections.slophouse.secret = newSlophouseSecret();
    const server = http.createServer((req, res) => handleSlophouseHttp(req, res, [s, off], () => {}));
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (key: string, body: any) => fetch(base + SLOPHOUSE_MICHELIN_PATH, { method: "POST", headers: { Authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
    try {
        const g = { grant: { id: "g-1", login: "Cara_9", name: "Cara_9", n: 1, why: "perfect plate" } };
        const r = await post(s.connections.slophouse.secret, g);
        assert.equal(r.status, 200);
        assert.equal((await r.json()).held, 1);
        assert.equal((await post(s.connections.slophouse.secret, g)).status, 200);
        assert.equal(boxCount(s, "cara_9", "michelin"), 1, "a retry doesn't add a second");
        assert.equal((await post(s.connections.slophouse.secret, { grant: { id: "g-2", login: "not a login!", n: 1 } })).status, 400);
        assert.equal((await post(off.connections.slophouse.secret, g)).status, 409);
        assert.equal((await post("nope-nope-nope-nope", g)).status, 401);
        // a prize in mystery boxes goes in the mystery wallet, once per id, michelin boxes on or off
        const m = { mystery: { id: "gs-1", login: "Dana_2", name: "Dana_2", n: 3, why: "Gassy Show #1" } };
        assert.equal((await (await post(s.connections.slophouse.secret, m)).json()).held, 3);
        assert.equal((await post(s.connections.slophouse.secret, m)).status, 200);
        assert.equal(boxCount(s, "dana_2"), 3, "a retry doesn't add three more");
        assert.equal(boxCount(s, "dana_2", "michelin"), 0, "and no michelin boxes");
        assert.equal((await post(off.connections.slophouse.secret, m)).status, 200);
        for (const bad of [{ id: "gs-2", login: "not a login!", n: 1 }, { id: "gs-3", login: "ann", n: 11 }, { login: "ann", n: 1 }])
            assert.equal((await post(s.connections.slophouse.secret, { mystery: bad })).status, 400);
    } finally {
        server.close();
    }
});

test("gifted subs earn Michelin boxes in Twitch Plays and mystery boxes otherwise, never both", () => {
    const gift = (n: number) => ({ platform: "twitch", kind: "sub", gifted: true, gifter: "Dee", count: n } as any);
    const s = session();
    creditGiftedSubs(s, gift(10));
    assert.equal(boxCount(s, "dee"), 2, "mystery boxes outside twitch plays");
    assert.equal(boxCount(s, "dee", "michelin"), 0, "and no michelin boxes outside twitch plays");
    noteGameOpen(s, "1");
    creditGiftedSubs(s, gift(10));
    assert.equal(boxCount(s, "dee", "michelin"), 2);
    assert.equal(boxCount(s, "dee"), 2, "no mystery boxes on top while the kitchen is open");
    const noGifts = session();
    noGifts.mysteryBoxSettings.giftSubsEnabled = false;
    creditGiftedSubs(noGifts, gift(10));
    assert.equal(boxCount(noGifts, "dee"), 0, "the mystery box's own gift switch still counts");
    noteGameOpen(noGifts, "1");
    creditGiftedSubs(noGifts, gift(10));
    assert.equal(boxCount(noGifts, "dee", "michelin"), 2);
    const old = session({ giftSubs: false });
    creditGiftedSubs(old, gift(10));
    assert.equal(boxCount(old, "dee"), 2);
});

test("chat: !mib opens in the kitchen; !mib buy is left to the game; with Michelin off, !mib isn't the timer's", async () => {
    const s = session({ mode: "on" });
    grantMysteryBox(s, "eve", "Eve", 1, "", "michelin");
    assert.equal(handleMysteryBoxChat(s, "eve", "Eve", "!mib buy", false), true);
    assert.equal(boxCount(s, "eve", "michelin"), 1, "buy does nothing here");
    assert.equal(handleMysteryBoxChat(s, "eve", "Eve", "!mib count", false), true);
    assert.equal(handleMysteryBoxChat(s, "eve", "Eve", "!mib check", false), true);
    assert.equal(boxCount(s, "eve", "michelin"), 1, "!mib count / !mib check only count");
    assert.equal(handleMysteryBoxChat(s, "eve", "Eve", "!mib", false), true);
    assert.equal(boxCount(s, "eve", "michelin"), 0, "a plain !mib rolls, like !mb (SHiFT 2026-12-17)");
    await land();
    endMysteryBox(s);
    const off = session({ enabled: false });
    assert.equal(handleMysteryBoxChat(off, "eve", "Eve", "!mib open", false), false);
});

test("chat: in Twitch Plays the usual !mb is the Michelin box (open, count, buy); a mod's !mb give is still mystery boxes", async () => {
    const s = session({ mode: "on" });
    grantMysteryBox(s, "eve", "Eve", 2, "", "michelin");
    grantMysteryBox(s, "eve", "Eve", 1, "", "mystery");
    assert.equal(michelinForGame(s).command, "mb", "the game is told to say !mb");
    assert.equal(handleMysteryBoxChat(s, "eve", "Eve", "!mb buy", false), true);
    assert.equal(handleMysteryBoxChat(s, "eve", "Eve", "!mb check", false), true);
    assert.equal(boxCount(s, "eve", "michelin"), 2, "buy and !mb check spend nothing");
    assert.equal(handleMysteryBoxChat(s, "eve", "Eve", "!mb", false), true);
    assert.equal(boxCount(s, "eve", "michelin"), 1, "a plain !mb rolls a Michelin box in the kitchen");
    assert.equal(boxCount(s, "eve", "mystery"), 1, "and left the mystery box alone");
    await land();
    endMysteryBox(s);
    assert.equal(handleMysteryBoxChat(s, "mod", "Mod", "!mb give eve 1", true), true);
    assert.equal(boxCount(s, "eve", "mystery"), 2, "a mod's give still means mystery boxes");
    const after = session({ mode: "off" });
    grantMysteryBox(after, "eve", "Eve", 1, "", "michelin");
    assert.equal(michelinForGame(after).command, "mib");
    handleMysteryBoxChat(after, "eve", "Eve", "!mb open", false);
    assert.equal(boxCount(after, "eve", "michelin"), 1, "outside Twitch Plays !mb is the mystery box again");
    endMysteryBox(after);
});

// ---- the timer's held weapons in the kitchen (SHiFT: "this is also how we get mystery box weapons usable on hells kitchen")

import { shootGun, useIceStaff, grantRaygun, grantShield, grantIceStaff, raygunCount, mbIceStaffs } from "../src/mysterybox";
import { shieldLedger } from "../src/chat";
import { ledgerCount } from "../src/ledger";

test("a Michelin box can land on a weapon: its charges go into the same stock as the mystery box's", async () => {
    const only = (id: string) => ({ prizes: [...MICHELIN_IDS, "nuke", "timebomb", "potato", "raygun", "thundergun", "fuckyougun", "firstaid", "icestaff", "monkeybomb", "shield"].map((x) => ({ id: x, weight: x === id ? 1 : 0, charges: 4 })), mode: "on" });
    const s = session(only("raygun"));
    grantMysteryBox(s, "gus", "Gus", 1, "", "michelin");
    grantRaygun(s, "gus", "Gus", 1);   // one from a mystery box already
    assert.equal(openMysteryBox(s, "gus", "Gus", "michelin").ok, true);
    await land();
    assert.equal(raygunCount(s, "gus"), 5, "4 from the box on top of the 1 they had");
    assert.equal(michelinPending(s).length, 0, "nothing for the kitchen: it's a weapon to hold");
    endMysteryBox(s);
});

test("in Twitch Plays a held weapon works only in the kitchen: no timeout, the game gets it; a PHD Flopper blocks it (not the thunder gun or fuck you gun)", async () => {
    const s = session({ mode: "on" });
    grantRaygun(s, "hal", "Hal", 2);
    let r = await shootGun(s, "raygun", "hal", "Hal", "@Ivy");
    assert.equal(r.ok, true);
    assert.equal(raygunCount(s, "hal"), 1);
    let o = michelinPending(s)[0];
    assert.deepEqual([o.kind, o.item, o.target, o.blocked, o.login], ["weapon", "raygun", "ivy", false, "hal"]);
    assert.equal(openBlockedBy(s, "michelin"), "", "a weapon doesn't hold up the next box");
    settleMichelinOpen(s, o.id, "refund", "nobody called ivy in the kitchen");
    assert.equal(raygunCount(s, "hal"), 2, "a shot the kitchen couldn't use is handed back");
    grantShield(s, "ivy", "Ivy", 1);
    r = await shootGun(s, "raygun", "hal", "Hal", "ivy");
    assert.match(r.message, /PHD Flopper/);
    assert.equal(ledgerCount(shieldLedger(s), "ivy"), 0);
    o = michelinPending(s).at(-1)!;
    assert.equal(o.blocked, true);
    grantShield(s, "ivy", "Ivy", 1);
    grantMysteryBox(s, "hal", "Hal", 0);
    const { grantThundergun, grantFuckYouGun } = require("../src/mysterybox");
    grantThundergun(s, "hal", "Hal", 1);
    await shootGun(s, "thundergun", "hal", "Hal", "ivy");
    assert.equal(michelinPending(s).at(-1)!.blocked, false, "the thunder gun goes through a PHD Flopper, as it does in chat");
    assert.equal(ledgerCount(shieldLedger(s), "ivy"), 1);
    grantFuckYouGun(s, "hal", "Hal", 1);
    await shootGun(s, "fuckyougun", "hal", "Hal", "ivy");
    assert.equal(michelinPending(s).at(-1)!.item, "fuckyougun");
    assert.equal(michelinPending(s).at(-1)!.blocked, false, "the fuck you gun goes through one too");
    assert.equal(ledgerCount(shieldLedger(s), "ivy"), 1, "and doesn't use it up");
    assert.equal((await shootGun(s, "raygun", "hal", "Hal", "gordon")).ok, true, "and Gordon can be shot");
});

test("in Twitch Plays the ice staff still freezes the timer, as it does from a mystery box (never sent to the kitchen)", () => {
    const s = session({ mode: "on" });
    grantIceStaff(s, "jo", "Jo", 1);
    const r = useIceStaff(s, "jo", "Jo");
    assert.equal(michelinPending(s).length, 0, "nothing goes to the kitchen");
    if (r.ok)
        assert.ok(s.timerPause, "the timer is frozen");
    else
        assert.equal(ledgerCount(mbIceStaffs(s), "jo"), 1, "a staff that can't freeze anything is kept");
});

test("the game's own hits can spend a PHD Flopper, once per id", async () => {
    const s = session();
    grantShield(s, "kim", "Kim", 1);
    const server = http.createServer((req, res) => handleSlophouseHttp(req, res, [s], () => {}));
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = async (body: any) => (await fetch(base + SLOPHOUSE_MICHELIN_PATH, { method: "POST", headers: { Authorization: `Bearer ${s.connections.slophouse.secret}` }, body: JSON.stringify(body) })).json();
    try {
        assert.equal((await post({ shield: { id: "s1", login: "kim" } })).spent, true);
        assert.equal((await post({ shield: { id: "s1", login: "kim" } })).duplicate, true);
        assert.equal((await post({ shield: { id: "s2", login: "kim" } })).spent, false, "none left: the hit lands");
    } finally {
        server.close();
    }
});

test("the hot potato's blurb says the holder's tips go to whoever started it, even if the old 'benched' text was saved", () => {
    const potato = (mi: any) => normalizeMichelinBox(mi).prizes.find((p: any) => p.id === "potato");
    assert.match(potato({}).blurb, /tips go to whoever started it/);
    assert.match(potato({ prizes: [{ id: "potato", blurb: "@ a cook to pass it. Hold it at the end and get benched." }] }).blurb, /tips go to whoever started it/);
    assert.equal(potato({ prizes: [{ id: "potato", blurb: "my own words" }] }).blurb, "my own words", "the streamer's own text is kept");
});

import { testMysteryBox } from "../src/mysterybox";
test("(SHiFT 2026-12-17) the tab's Test spin runs the event in the kitchen too, marked test: no box refunded, Nice Gordon 5 min", async () => {
    const s = session({ mode: "on" });
    assert.equal(testMysteryBox(s, "nyquil", "michelin").ok, true);
    await land();
    endMysteryBox(s);
    const open = michelinPending(s).at(-1);
    assert.ok(open, "the test went to the game");
    assert.equal(open?.item, "nyquil");
    assert.equal(open?.test, true);
    assert.equal(michelinForGame(s).opens.at(-1)?.test, true, "the game is told it's a test");
    settleMichelinOpen(s, open!.id, "refund", "the kitchen is closed");
    assert.equal(boxCount(s, "test", "michelin"), 0, "a test that can't run gives nobody a box");
    assert.equal(normalizeMichelinBox({}).prizes.find((p: any) => p.id === "nice").seconds, 300);
});

test("(2026-12-17) Buzz sells space coke on the reel, even over an old saved WIRED name; the wait message says when the box is already in the kitchen", () => {
    const buzz = (mi: any) => normalizeMichelinBox(mi).prizes.find((p: any) => p.id === "buzz");
    assert.equal(buzz({}).name, "BUZZ LIGHTYEAR: SPACE COKE");
    assert.equal(buzz({ prizes: [{ id: "buzz", name: "BUZZ LIGHTYEAR: WIRED", blurb: "Buzz sells WIRED for $20. !buy" }] }).name, "BUZZ LIGHTYEAR: SPACE COKE");
    assert.match(buzz({ prizes: [{ id: "buzz", blurb: "Buzz sells WIRED for $20. !buy" }] }).blurb, /space coke/);
    assert.equal(buzz({ prizes: [{ id: "buzz", name: "My Buzz" }] }).name, "My Buzz", "a name the streamer chose is kept");
    const s = session({ mode: "on" });
    grantMysteryBox(s, "eve", "Eve", 2, "", "michelin");
    s.michelinPending = [{ id: "m1", item: "buzz", title: "BUZZ LIGHTYEAR: SPACE COKE", login: "x", by: "X", seconds: 150, at: Date.now(), taken: Date.now() }] as any;
    assert.match(openBlockedBy(s, "michelin"), /is in the kitchen, waiting for the event that's on to finish/);
    s.michelinPending = [{ id: "m2", item: "buzz", title: "BUZZ", login: "x", by: "X", seconds: 150, at: Date.now() }] as any;
    assert.match(openBlockedBy(s, "michelin"), /hasn't reached the kitchen yet/);
});

// (2026-12-19: "wallet doesnt show how many mibs you have") the game is told how many michelin boxes each viewer holds
test("the game reads each viewer's unopened michelin box count", () => {
    const s = session({ mode: "on" });
    (s as any).michelinBoxes = { ann: { name: "Ann", count: 3 }, bob: { name: "Bob", count: 0 } };
    assert.deepEqual(michelinForGame(s).boxes, { ann: 3 }, "only viewers who hold one");
});

test("nobody is told to send a box to the kitchen while the game shows videos", () => {
    const s = session();
    (s as any).michelinBoxes = { ann: { name: "ann", count: 19 }, bob: { name: "bob", count: 2 } };
    (s as any).mysteryBoxes = { ann: { name: "ann", count: 3 } };
    const said: string[] = [];
    const hear = (id: number, line: string) => { if (id === s.userId) said.push(line); };
    bus.on("terminalLine", hear);
    try {
        noteGameOpen(s, "1", "1.0.1", Date.now(), "1");
        assert.equal(gameOnTv(s), true);
        assert.equal(michelinLive(s), true, "the kitchen still counts as open, so mystery boxes stay off");
        remindUnopened(s, "ann", "ann", "hello");
        assert.deepEqual(said, []);
        // back to cooking: the reminder works again, and the quiet spell didn't use up its turn
        noteGameOpen(s, "1", "1.0.1");
        assert.equal(gameOnTv(s), false);
        remindUnopened(s, "ann", "ann", "hello");
        assert.equal(said.length, 1);
        assert.match(said[0], /19 unopened Michelin boxes/);
    } finally {
        bus.off("terminalLine", hear);
    }
});

// the game reports its kitchen closed during SlopTV (open=0&tv=1), which puts mystery and wonder boxes back on
test("no box reminders while the game shows videos with its kitchen closed", () => {
    const s = session();
    (s as any).mysteryBoxes = { ann: { name: "ann", count: 29 }, bob: { name: "bob", count: 2 } };
    (s as any).wonderBoxes = { ann: { name: "ann", count: 1 } };
    const said: string[] = [];
    const hear = (id: number, line: string) => { if (id === s.userId) said.push(line); };
    bus.on("terminalLine", hear);
    try {
        noteGameOpen(s, "0", "1.0.3", Date.now(), "1");
        assert.equal(michelinLive(s), false);
        remindUnopened(s, "ann", "ann", "hello");
        remindUnopened(s, "bob", "bob", "hello");
        assert.deepEqual(said, []);
        assert.equal(openBlockedBy(s, "mystery"), "", "the boxes themselves still open");
        // videos over and the kitchen still closed: reminders are back, and nobody's turn was used up
        noteGameOpen(s, "0", "1.0.3");
        remindUnopened(s, "ann", "ann", "hello");
        assert.equal(said.length, 1);
        assert.match(said[0], /29 unopened mystery boxes/);
        // the game gone quiet for a while counts as no videos
        noteGameOpen(s, "0", "1.0.3", Date.now() - 10 * 60 * 1000, "1");
        remindUnopened(s, "bob", "bob", "hello");
        assert.equal(said.length, 2);
        assert.match(said[1], /2 unopened mystery boxes/);
    } finally {
        bus.off("terminalLine", hear);
    }
});

test("in chat the thunder gun and fuck you gun go through a PHD Flopper without using it up; the ray gun is blocked", async () => {
    const bot = require("../src/platforms/twitchBot");
    const box = require("../src/mysterybox");
    const real = { ready: bot.twitchBotReady, ids: bot.resolveUserIds, timeout: bot.botTimeout, say: bot.botSay };
    const hits: number[] = [];
    bot.twitchBotReady = () => true;
    bot.resolveUserIds = async (_s: any, logins: string[]) => Object.fromEntries(logins.map((l) => [l, "1"]));
    bot.botTimeout = async (_s: any, _id: string, secs: number) => { hits.push(secs); };
    bot.botSay = async () => {};
    try {
        const s = session({ mode: "off" });
        grantShield(s, "ivy", "Ivy", 1);
        box.grantThundergun(s, "hal", "Hal", 1);
        box.grantFuckYouGun(s, "hal", "Hal", 1);
        grantRaygun(s, "hal", "Hal", 1);
        assert.equal((await shootGun(s, "fuckyougun", "hal", "Hal", "ivy")).ok, true);
        assert.equal((await shootGun(s, "thundergun", "hal", "Hal", "ivy")).ok, true);
        assert.deepEqual(hits, [24 * 3600, 20 * 60]);
        assert.equal(ledgerCount(shieldLedger(s), "ivy"), 1, "the Flopper is still there");
        await shootGun(s, "raygun", "hal", "Hal", "ivy");
        assert.equal(hits.length, 2, "the ray gun was blocked");
        assert.equal(ledgerCount(shieldLedger(s), "ivy"), 0);
    } finally {
        Object.assign(bot, { twitchBotReady: real.ready, resolveUserIds: real.ids, botTimeout: real.timeout, botSay: real.say });
    }
});
