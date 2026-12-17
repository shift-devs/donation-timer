// the michelin box: a third box for hell's slophouse's twitch plays, switched on and off by the game's kitchen
import test from "node:test";
import assert from "node:assert/strict";
import http from "http";
import { AddressInfo } from "net";
import { TimerUserSession } from "../src/types";
import { normalizeSlophouse, newSlophouseSecret, handleSlophouseHttp, SLOPHOUSE_TIMER_PATH, SLOPHOUSE_MICHELIN_PATH } from "../src/platforms/slophouse";
import { normalizeMichelinBox, noteGameOpen, michelinLive, michelinPending, GAME_FRESH_MS, UNTAKEN_REFUND_MS, MICHELIN_IDS } from "../src/michelin";
import {
    normalizeMysteryBox, normalizeWonderBox, openMysteryBox, boxCount, grantMysteryBox, openBlockedBy, endMysteryBox,
    creditGiftedSubs, handleMysteryBoxChat, expireMichelinOpens, settleMichelinOpen, normalizePrizes, getMysteryBox,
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

test("the item list is always the game's eight events, in its order, keeping what the streamer set", () => {
    const cfg = normalizeMichelinBox({ command: "!MIB", prizes: [{ id: "ray", weight: 9, seconds: 30, name: "ZAP" }, { id: "bogus", weight: 5 }] });
    assert.deepEqual(cfg.prizes.map((p: any) => p.id), MICHELIN_IDS);
    assert.deepEqual(MICHELIN_IDS, ["nyquil", "cursed", "nice", "buzz", "ray", "extra", "laxative", "birth"]);
    const ray = cfg.prizes.find((p: any) => p.id === "ray");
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
    assert.match(openBlockedBy(s, "mystery"), /off while the kitchen is open.*!mib open/);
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
    const s = session({ prizes: [{ id: "nyquil", weight: 1, seconds: 240 }, ...["cursed", "nice", "buzz", "ray", "extra", "laxative", "birth"].map((id) => ({ id, weight: 0 }))] });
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
        assert.match(openBlockedBy(s, "michelin"), /hasn't reached the kitchen/, "one box in the kitchen at a time");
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
    const s = session({ mode: "on" });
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
    } finally {
        server.close();
    }
});

test("gifted subs earn Michelin boxes in Twitch Plays and nothing otherwise; with the switch off, mystery boxes as before", () => {
    const gift = (n: number) => ({ platform: "twitch", kind: "sub", gifted: true, gifter: "Dee", count: n } as any);
    const s = session();
    creditGiftedSubs(s, gift(10));
    assert.equal(boxCount(s, "dee"), 0, "no mystery boxes for gifts any more");
    assert.equal(boxCount(s, "dee", "michelin"), 0, "and no michelin boxes outside twitch plays");
    noteGameOpen(s, "1");
    creditGiftedSubs(s, gift(10));
    assert.equal(boxCount(s, "dee", "michelin"), 2);
    assert.equal(boxCount(s, "dee"), 0);
    const old = session({ giftSubs: false });
    creditGiftedSubs(old, gift(10));
    assert.equal(boxCount(old, "dee"), 2);
});

test("chat: !mib opens in the kitchen; !mib buy is left to the game; with Michelin off, !mib isn't the timer's", async () => {
    const s = session({ mode: "on" });
    grantMysteryBox(s, "eve", "Eve", 1, "", "michelin");
    assert.equal(handleMysteryBoxChat(s, "eve", "Eve", "!mib buy", false), true);
    assert.equal(boxCount(s, "eve", "michelin"), 1, "buy does nothing here");
    assert.equal(handleMysteryBoxChat(s, "eve", "Eve", "!mib", false), true);
    assert.equal(boxCount(s, "eve", "michelin"), 1, "a plain !mib is a count, as it was in the game");
    assert.equal(handleMysteryBoxChat(s, "eve", "Eve", "!mib open", false), true);
    assert.equal(boxCount(s, "eve", "michelin"), 0);
    await land();
    endMysteryBox(s);
    const off = session({ enabled: false });
    assert.equal(handleMysteryBoxChat(off, "eve", "Eve", "!mib open", false), false);
});
