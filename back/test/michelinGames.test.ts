// every game of hell's slophouse has its own michelin boxes: which list is in play, what's on it, and what chat is told
import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { TimerUserSession } from "../src/types";
import { bus } from "../src/bus";
import { normalizeMichelinBox, normalizeMichelinPending, noteGameOpen, boxGame, michelinPrizes, michelinPending, michelinForGame, MICHELIN_IDS } from "../src/michelin";
import { BOX_GAMES, GAME_BOX_IDS } from "../src/michelinGames";
import { boxWinLine } from "../src/platforms/slophouse";
import {
    normalizeMysteryBox, normalizeWonderBox, openMysteryBox, testMysteryBox, grantMysteryBox, openBlockedBy, mysteryBoxView, creditChannelPoints,
    settleMichelinOpen, boxCount, endMysteryBox,
} from "../src/mysterybox";

let nextId = 9000;
function session(mi: any = {}): TimerUserSession {
    const s: any = {
        userId: nextId++, name: "test", endTime: Date.now() + 3600_000, connections: {},
        mysteryBoxSettings: normalizeMysteryBox({ spinSec: 1, revealHoldSec: 1, pointsEnabled: true, pointsReward: "Mystery Box", prizes: [{ name: "Nothing", weight: 10, effect: { kind: "none" } }] }),
        michelinBoxSettings: normalizeMichelinBox(mi), mysteryBoxes: {}, wonderBoxes: {}, michelinBoxes: {}, michelinPending: [],
    };
    s.wonderBoxSettings = normalizeWonderBox({}, s.mysteryBoxSettings);
    return s;
}
const on = (s: TimerUserSession, game: string, open = "1") => noteGameOpen(s, open, "1.0.4", Date.now(), "0", game);
const land = () => new Promise((r) => setTimeout(r, 1300));
function said(fn: () => void): string {
    const lines: string[] = [];
    const h = (...a: any[]) => { lines.push(JSON.stringify(a)); };
    const emit = bus.emit;
    (bus as any).emit = function (...a: any[]){ h(...a); return (emit as any).apply(bus, a); };
    try { fn(); } finally { (bus as any).emit = emit; }
    return lines.join("\n");
}

test("the tab and the timer have the same game lists", () => {
    const read = (d: string) => fs.readFileSync(path.join(__dirname, "../..", d, "src/michelinGames.ts"), "utf8").replace(/\r/g, "");
    assert.equal(read("back"), read("front"));
});

test("every game has a version of every kitchen event, and its own ones belong to it alone", () => {
    const events = normalizeMichelinBox({}).prizes.filter((p: any) => p.type === "event" && p.id !== "extra").map((p: any) => p.id);
    for (const [game, g] of Object.entries(BOX_GAMES)){
        const shared = g.boxes.filter((b) => !b.own).map((b) => b.id);
        assert.deepEqual([...shared].sort(), [...events].sort(), game);
        for (const b of g.boxes){
            assert.ok(b.name && b.name.length <= 60 && b.blurb && b.blurb.length <= 120, `${game} ${b.id}`);
            assert.ok(b.seconds >= 1 && b.seconds <= 3600);
        }
    }
    assert.equal(new Set(GAME_BOX_IDS).size, GAME_BOX_IDS.length);
    assert.ok(!GAME_BOX_IDS.some((id) => MICHELIN_IDS.includes(id)));
});

test("the list follows the game that's on; a game that doesn't say is the kitchen", () => {
    const s = session();
    assert.equal(boxGame(s), "kitchen");
    noteGameOpen(s, "1", "1.0.3");
    assert.equal(boxGame(s), "kitchen");
    for (const game of Object.keys(BOX_GAMES)){
        assert.equal(on(s, game), true, "a new game tells the overlay and the tab");
        assert.equal(on(s, game), false);
        const list = michelinPrizes(s);
        for (const b of BOX_GAMES[game].boxes)
            assert.equal(list.find((p) => p.id === b.id).name, b.name);
        assert.ok(list.some((p) => p.id === "raygun" && p.type === "weapon") && list.some((p) => p.id === "extra"));
        assert.deepEqual(mysteryBoxView(s).prizes.filter((p: any) => GAME_BOX_IDS.includes(p.id)).map((p: any) => p.id), BOX_GAMES[game].boxes.filter((b) => b.own).map((b) => b.id));
    }
    on(s, "kitchen");
    assert.deepEqual(michelinPrizes(s), (s as any).michelinBoxSettings.prizes);
});

test("shared items start from the kitchen's setup; a change to one game stays in that game and survives a save", () => {
    const own = BOX_GAMES.gta.boxes.find((b) => b.own)!.id;
    let cfg = normalizeMichelinBox({ prizes: [{ id: "nuke", weight: 7, enabled: false }], games: { gta: { nuke: { enabled: true, name: "BOOM" }, [own]: { weight: 55 }, bad: "x" }, nosuch: { nuke: { weight: 1 } } } });
    cfg = normalizeMichelinBox(JSON.parse(JSON.stringify(cfg)));
    assert.deepEqual(cfg.games, { gta: { nuke: { name: "BOOM", enabled: true }, [own]: { weight: 55 } } });
    const s = session(cfg);
    const nuke = (g: string) => michelinPrizes(s, g).find((p) => p.id === "nuke");
    assert.equal(nuke("gta").name, "BOOM");
    assert.equal(nuke("gta").weight, 7);
    assert.equal(nuke("gta").enabled, true);
    assert.equal(nuke("slopmon").enabled, false);
    assert.equal(michelinPrizes(s, "gta").find((p) => p.id === own).weight, 55);
});

test("a box lands on the list it was opened on, even when the game changes while it spins", async () => {
    const own = BOX_GAMES.gta.boxes.find((b) => b.own)!;
    const all: any = {};
    for (const p of normalizeMichelinBox({}).prizes)
        all[p.id] = { enabled: false };
    for (const b of BOX_GAMES.gta.boxes)
        all[b.id] = { enabled: b.id === own.id };
    const s = session({ games: { gta: all } });
    grantMysteryBox(s, "ann", "Ann", 1, "", "michelin");
    on(s, "gta");
    assert.equal(openMysteryBox(s, "ann", "Ann", "michelin").ok, true);
    on(s, "slopmon");
    assert.ok(mysteryBoxView(s).prizes.some((p: any) => p.id === own.id));
    await land();
    assert.equal(mysteryBoxView(s).prize.name, own.name);
    assert.equal(michelinForGame(s).opens[0].item, own.id);
    assert.equal(normalizeMichelinPending(JSON.parse(JSON.stringify(michelinPending(s)))).length, 1, "kept over a restart");
    endMysteryBox(s);
});

test("no box opens while the lobby picks the next game, and the test button only knows the game that's on", () => {
    const s = session();
    on(s, "lobby");
    assert.match(openBlockedBy(s, "michelin"), /next game is being picked/);
    on(s, "slopmon");
    assert.equal(openBlockedBy(s, "michelin"), "");
    assert.equal(testMysteryBox(s, BOX_GAMES.gta.boxes.find((b) => b.own)!.id, "michelin").ok, false);
});

test("chat isn't told to type a command that would be refused", () => {
    const s = session();
    on(s, "gta");
    const during = said(() => creditChannelPoints(s, "ann", "Ann", "Mystery Box"));
    assert.match(during, /opens when Twitch Plays is over/);
    assert.doesNotMatch(during, /Type !mb open/);
    on(s, "tv", "0");
    assert.match(said(() => creditChannelPoints(s, "bob", "Bob", "Mystery Box")), /Type !mb open/);
    assert.match(boxWinLine("ann", 1, "perfect plate", 1, "mb"), /Type !mb open to use it/);
    assert.match(boxWinLine("ann", 2, "perfect plate", 2, "mib", false), /They open once Twitch Plays is back/);
    michelinPending(s).push({ id: "x", item: "nuke", title: "NUKE", login: "ann", by: "Ann", seconds: 60, at: Date.now() });
    const back = said(() => settleMichelinOpen(s, "x", "refund", "show on"));
    assert.equal(boxCount(s, "ann", "michelin"), 1);
    assert.match(back, /opens again once Twitch Plays is back/);
    assert.doesNotMatch(back, /open to try again/);
});
