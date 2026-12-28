// box profiles that follow the twitch category, run against a small fake of twitch's api and eventsub socket
import test, { before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "http";
import WebSocket from "ws";
import { AddressInfo } from "net";
import { TimerUserSession } from "../src/types";
import { bus } from "../src/bus";
import { connectTwitchPoints } from "../src/platforms/twitchPoints";
import { connectTwitchCategory, readCategory, searchCategories } from "../src/platforms/twitchCategory";
import { TWITCH_HOSTS } from "../src/platforms/twitchSubs";
import { normalizeBoxCategories, noteCategory, pickBoxProfile, setBoxCategories } from "../src/boxCategories";
import { normalizeMichelinBox } from "../src/michelin";
import { normalizeMysteryBox, normalizeWonderBox, openMysteryBox, openBlockedBy, getMysteryBox, endMysteryBox } from "../src/mysterybox";

const DOOM = "100", TETRIS = "200", CHAT = "300";
let fake: { category: { id: string, name: string }, scopes: string[], subs: string[], valid: string, minted: number, refuse: string, reads: number, dead: string };
let server: http.Server;
let wss: WebSocket.Server;
let open: { disconnect: () => void }[] = [];
const hosts = { ...TWITCH_HOSTS };

before(async () => {
    server = http.createServer(async (req, res) => {
        let body = "";
        for await (const c of req) body += c;
        const u = new URL(req.url || "/", "http://x");
        const out = (status: number, data: any) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };
        if (u.pathname === "/token"){
            fake.valid = `token-${++fake.minted}`;
            return out(200, { access_token: fake.valid });
        }
        if (u.pathname === "/validate")
            return out(200, { scopes: fake.scopes });
        if (u.pathname === "/eventsub/subscriptions"){
            const b = JSON.parse(body);
            if (b.type === fake.refuse)
                return out(403, { message: "no" });
            assert.equal(b.condition.broadcaster_user_id, "42");
            fake.subs.push(`${b.type}@${b.version}`);
            return out(202, {});
        }
        if (fake.dead && req.headers.authorization === `Bearer ${fake.dead}`)
            return out(401, { message: "Invalid OAuth token" });
        if (u.pathname === "/channels"){
            fake.reads++;
            assert.equal(u.searchParams.get("broadcaster_id"), "42");
            return out(200, { data: [{ game_id: fake.category.id, game_name: fake.category.name }] });
        }
        if (u.pathname === "/search/categories")
            return out(200, { data: [{ id: DOOM, name: `Found ${u.searchParams.get("query")}`, box_art_url: "x" }] });
        out(404, {});
    });
    wss = new WebSocket.Server({ server });
    wss.on("connection", (s) => s.send(JSON.stringify({ metadata: { message_type: "session_welcome" }, payload: { session: { id: "S", keepalive_timeout_seconds: 10 } } })));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const at = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    Object.assign(TWITCH_HOSTS, { helix: `http://${at}`, oauth: `http://${at}`, eventsub: `ws://${at}/ws` });
});
after(() => {
    Object.assign(TWITCH_HOSTS, hosts);
    wss.close();
    server.close();
});
beforeEach(() => {
    fake = { category: { id: DOOM, name: "DOOM" }, scopes: ["channel:read:redemptions"], subs: [], valid: "", minted: 0, refuse: "", reads: 0, dead: "" };
});
afterEach(() => {
    open.forEach((c) => c.disconnect());
    open = [];
});

let nextId = 8000;
function session(categories: any = {}): TimerUserSession {
    const prize = (id: string, profile: string) => ({ id, name: id, profile, weight: 10, wonderWeight: 10, effect: { kind: "none" } });
    const s: any = {
        userId: nextId++, name: "test", endTime: Date.now() + 3600_000,
        connections: { twitch: { channel: "test" }, twitchSubs: { clientId: "c", clientSecret: "s", refreshToken: "r", broadcasterId: "42" } },
        mysteryBoxSettings: normalizeMysteryBox({ spinSec: 1, revealHoldSec: 1, activeProfile: "Tetris", prizes: [prize("shotgun", "Doom"), prize("block", "Tetris")] }),
        michelinBoxSettings: normalizeMichelinBox({}),
        mysteryBoxes: { bob: { name: "Bob", count: 2 } }, wonderBoxes: { amy: { name: "Amy", count: 1 } }, michelinBoxes: {}, michelinPending: [],
        rayguns: { bob: { name: "Bob", count: 3 } },
        boxCategories: normalizeBoxCategories({
            enabled: true,
            links: [{ id: DOOM, name: "DOOM", profile: "Doom" }, { id: TETRIS, name: "Tetris", profile: "Tetris" }],
            ...categories,
        }),
    };
    s.wonderBoxSettings = normalizeWonderBox({}, s.mysteryBoxSettings);
    return s;
}
const playing = (s: TimerUserSession) => [s.mysteryBoxSettings.activeProfile, s.wonderBoxSettings.activeProfile];
async function until(what: string, ok: () => boolean){
    for (let i = 0; i < 300 && !ok(); i++)
        await new Promise((r) => setTimeout(r, 10));
    assert.ok(ok(), what);
}
function connect(s: TimerUserSession){
    const category = connectTwitchCategory(s);
    open.push(category, connectTwitchPoints(s, category.check));
}
let messages = 0;
function update(id: string, name: string){
    const text = JSON.stringify({ metadata: { message_type: "notification", message_id: `m${++messages}`, subscription_type: "channel.update" }, payload: { event: { title: "x", category_id: id, category_name: name } } });
    wss.clients.forEach((c) => c.send(text));
}

test("a linked category switches both boxes, matched by id, and says so in the terminal", () => {
    const s = session();
    const lines: string[] = [];
    const hear = (id: number, line: string) => { if (id === s.userId) lines.push(line); };
    bus.on("terminalLine", hear);
    noteCategory(s, DOOM, "DOOM (renamed on Twitch)");
    bus.off("terminalLine", hear);
    assert.deepEqual(playing(s), ["Doom", "Doom"]);
    assert.equal(s.boxCategories.setBy.mystery.by, "category");
    assert.equal(s.boxCategories.setBy.wonder.category, "DOOM (renamed on Twitch)");
    assert.ok(lines.some((l) => l.includes("Mystery box profile: Doom (Twitch category")), lines.join("\n"));
});

test("a hand-picked profile stays until the category really changes", () => {
    const s = session();
    noteCategory(s, DOOM, "DOOM");
    pickBoxProfile(s, "mystery", "Tetris");
    assert.equal(s.boxCategories.setBy.mystery.by, "person");
    noteCategory(s, DOOM, "DOOM");
    // and through a restart: what's saved goes back in through the normalizer
    s.boxCategories = normalizeBoxCategories(JSON.parse(JSON.stringify(s.boxCategories)));
    noteCategory(s, DOOM, "DOOM");
    assert.deepEqual(playing(s), ["Tetris", "Doom"]);
    noteCategory(s, CHAT, "Just Chatting"); // not linked: keeps what's playing
    assert.deepEqual(playing(s), ["Tetris", "Doom"]);
    assert.equal(s.boxCategories.setBy.mystery.by, "person");
    noteCategory(s, DOOM, "DOOM");
    assert.deepEqual(playing(s), ["Doom", "Doom"]);
});

test("unlinked categories go to the default when one is picked; no category changes nothing", () => {
    const s = session({ useDefault: true, defaultProfile: "" });
    noteCategory(s, CHAT, "Just Chatting");
    assert.deepEqual(playing(s), ["", ""]);
    noteCategory(s, DOOM, "DOOM");
    noteCategory(s, "", "");
    noteCategory(s, undefined, undefined);
    assert.deepEqual(playing(s), ["Doom", "Doom"]);
    assert.equal(s.boxCategories.current.id, DOOM);
});

test("off does nothing but keep track; turning it on applies the current category", () => {
    const s = session({ enabled: false });
    noteCategory(s, DOOM, "DOOM");
    assert.deepEqual(playing(s), ["Tetris", ""]);
    setBoxCategories(s, { boxes: { wonder: false } });
    setBoxCategories(s, { enabled: true });
    assert.deepEqual(playing(s), ["Doom", ""]);
});

test("editing links only switches when it changes what the current category plays", () => {
    const s = session();
    noteCategory(s, DOOM, "DOOM");
    pickBoxProfile(s, "mystery", "Tetris");
    const [doom, tetris] = s.boxCategories.links;
    setBoxCategories(s, { links: [doom, { ...tetris, profile: "Doom" }] });
    assert.deepEqual(playing(s), ["Tetris", "Doom"], "another category's row");
    setBoxCategories(s, { links: [{ ...doom, profile: "" }], current: { id: TETRIS, name: "forged" }, setBy: {} });
    assert.deepEqual(playing(s), ["", ""], "this category's row");
    assert.equal(s.boxCategories.current.id, DOOM, "what twitch said isn't the dashboard's to set");
});

test("links are cleaned: ids only, one per category", () => {
    const c = normalizeBoxCategories({ links: [{ id: DOOM, profile: "a" }, { id: DOOM, profile: "b" }, { id: "DOOM", profile: "c" }, null] });
    assert.deepEqual(c.links, [{ id: DOOM, name: DOOM, profile: "a" }]);
    assert.equal(normalizeBoxCategories(null).enabled, false);
});

test("a box that's spinning finishes on the prize it drew, and nobody loses anything", async () => {
    const s = session();
    const end = s.endTime;
    assert.equal(openMysteryBox(s, "bob", "Bob").ok, true);
    assert.equal(getMysteryBox(s).prizeId, "block");
    const reel = JSON.stringify(getMysteryBox(s).reel);
    noteCategory(s, DOOM, "DOOM");
    assert.deepEqual(playing(s), ["Doom", "Doom"]);
    const won = new Promise<string>((r) => {
        const hear = (id: number, line: string) => { if (id === s.userId && line.includes(" won ")){ bus.off("terminalLine", hear); r(line); } };
        bus.on("terminalLine", hear);
    });
    assert.match(await won, /Bob won block/);
    assert.equal(JSON.stringify(getMysteryBox(s).reel), reel);
    endMysteryBox(s);
    assert.equal(s.mysteryBoxes.bob.count, 1, "only the one he opened");
    assert.equal(s.wonderBoxes.amy.count, 1);
    assert.equal(s.rayguns.bob.count, 3);
    assert.equal(s.endTime, end, "the clock isn't touched");
    assert.equal(openMysteryBox(s, "bob", "Bob").ok, true);
    assert.equal(getMysteryBox(s).prizeId, "shotgun", "the next one is on the new profile");
    endMysteryBox(s);
});

test("michelin boxes keep the stage during twitch plays while the profile switches underneath", () => {
    const s = session();
    s.michelinBoxSettings = normalizeMichelinBox({ mode: "on" });
    const before = JSON.stringify(s.michelinBoxSettings);
    noteCategory(s, DOOM, "DOOM");
    assert.equal(JSON.stringify(s.michelinBoxSettings), before);
    assert.match(openBlockedBy(s, "mystery"), /Michelin/);
    assert.equal(openBlockedBy(s, "michelin"), "");
    s.michelinBoxSettings = normalizeMichelinBox({ mode: "off" });
    assert.equal(openBlockedBy(s, "mystery"), "");
    assert.equal(s.mysteryBoxSettings.activeProfile, "Doom");
});

test("over the wire: read at startup, then switched live; a new title or a lagging read changes nothing", async () => {
    const s = session();
    connect(s);
    await until("startup read", () => playing(s)[0] === "Doom");
    await until("both subscriptions", () => fake.subs.length === 2);
    assert.deepEqual(fake.subs, ["channel.channel_points_custom_reward_redemption.add@1", "channel.update@2"]);
    await until("read again once subscribed", () => fake.reads >= 2);
    update(TETRIS, "Tetris");
    await until("live switch", () => playing(s)[0] === "Tetris");
    await readCategory(s); // helix still says DOOM
    assert.deepEqual(playing(s), ["Tetris", "Tetris"]);
    pickBoxProfile(s, "mystery", "Doom");
    update(TETRIS, "Tetris");
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(playing(s)[0], "Doom", "a repeat of the same category leaves a person's pick alone");
});

test("a change made while the timer was down is picked up, the same category isn't", async () => {
    const down = session({ current: { id: TETRIS, name: "Tetris" } });
    connect(down);
    await until("missed change", () => playing(down)[0] === "Doom");
    const same = session({ current: { id: DOOM, name: "DOOM" } }); // Tetris was picked by hand before the restart
    connect(same);
    await until("read", () => fake.reads >= 4);
    assert.equal(playing(same)[0], "Tetris");
});

test("an authorization from before channel points still hears the category", async () => {
    fake.scopes = [];
    const s = session();
    connect(s);
    await until("category subscription", () => fake.subs.length === 1);
    assert.deepEqual(fake.subs, ["channel.update@2"]);
    assert.match(s.twitchPointsError || "", /Re-authorize/);
    update(TETRIS, "Tetris");
    await until("live switch", () => playing(s)[0] === "Tetris" && s.boxCategories.current.id === TETRIS);
});

test("twitch refusing the category event leaves channel points working", async () => {
    fake.refuse = "channel.update";
    const s = session();
    connect(s);
    await until("points up", () => !!s.twitchPointsStatus);
    assert.equal(playing(s)[0], "Doom", "the plain read still works");
});

test("search, and an expired token is replaced", async () => {
    const s = session();
    assert.deepEqual(await searchCategories(s, " doom "), [{ id: DOOM, name: "Found doom" }]);
    fake.dead = fake.valid;
    assert.equal((await searchCategories(s, "doom")).length, 1);
    assert.equal(fake.minted, 2, "one new token, once");
    assert.deepEqual(await searchCategories(s, " "), []);
    s.connections.twitchSubs.refreshToken = "";
    await assert.rejects(searchCategories(s, "doom"), /Connections tab/);
});
