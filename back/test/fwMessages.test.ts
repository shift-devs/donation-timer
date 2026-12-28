import test from "node:test";
import assert from "node:assert/strict";
import axios from "axios";
import { TimerUserSession, TimerEvent } from "../src/types";
import { bus } from "../src/bus";
import { normalizeConnections } from "../src/connections";
import { normalizeLocalVoices, resetLocalVoices, setLocalVoicesFetch } from "../src/platforms/localVoices";
import { connectFourthwall } from "../src/platforms/fourthwall";
import {
    fwMessagesView, normalizeFwMessages, readOrderMessage, resetFwMessages, setFwMessages, spokenMessage, spokenName,
    testFwMessage, timing,
} from "../src/platforms/fwMessages";

Object.assign(timing, { afterAlertMs: 0, retryMs: 30, followMs: 5, followMaxMs: 500 });

const terminal: string[] = [];
bus.on("terminalLine", (_id: number, m: string) => terminal.push(m));

const json = (status: number, body: any) => ({ ok: status < 400, status, json: async () => body });
const down = (code: string) => Object.assign(new TypeError("fetch failed"), { cause: { code } });

// local voices, as far as this uses it. `post` answers (or throws for) each line sent to it
function fakeVoices(post: (body: any, n: number) => any = () => json(200, { state: "queued", id: "0123456789ab" }), states: string[] = []){
    const sent: any[] = [];
    let tries = 0;
    setLocalVoicesFetch(async (url, init) => {
        if (url.endsWith("/state"))
            return json(200, { version: "1.3.18", voices: [{ tag: "patrick", enabled: true, engine: "chatterbox" }] });
        if (/game-tts\/[0-9a-f]{12}$/.test(url))
            return json(200, { state: states.shift() || "playing" });
        const body = JSON.parse(init.body);
        const r = post(body, ++tries);
        if (r.ok && (await r.json()).state === "queued")
            sent.push(body);
        return r;
    });
    return { sent, tries: () => tries };
}

let nextId = 9500;
function session(on = true): TimerUserSession {
    const connections: any = normalizeConnections({ fwMessages: { on }, fourthwall: { username: "u", password: "p" } }, "shift", "");
    connections.localvoices = normalizeLocalVoices({ url: "http://192.168.1.20:7861", key: "k".repeat(40) });
    return { userId: nextId++, name: "shift", connections, rates: {}, fwActivity: [] } as any;
}
const order = (id: string, message: any, more: any = {}) => ({ id, message, username: "Otter", email: "jo@example.com", ...more });
const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));

test("a message is read once, with the nickname, and the same order never again, even after a restart", async () => {
    const lv = fakeVoices();
    const s = session();
    readOrderMessage(s, order("a", "love the stream"), true);
    readOrderMessage(s, order("a", "love the stream"), true);
    await settle();
    assert.deepEqual(lv.sent, [{ user: "Otter", voice: "patrick", text: "Otter says, love the stream" }]);
    const restarted = session();
    restarted.connections = normalizeConnections(JSON.parse(JSON.stringify(s.connections)), "shift", "");
    readOrderMessage(restarted, order("a", "love the stream"), true);
    await settle();
    assert.equal(lv.sent.length, 1);
    assert.equal(fwMessagesView(s).read, 1);
});

test("off by default; an order from while it was off isn't read when it's switched on", async () => {
    const lv = fakeVoices();
    assert.equal(normalizeFwMessages(undefined).on, false);
    const s = session(false);
    readOrderMessage(s, order("a", "hi"), true);
    setFwMessages(s, true);
    readOrderMessage(s, order("a", "hi"), true);
    readOrderMessage(s, order("b", "second"), true);
    await settle();
    assert.deepEqual(lv.sent.map((b) => b.text), ["Otter says, second"]);
});

test("nothing is said for a blank, missing or unsayable message", async () => {
    const lv = fakeVoices();
    const s = session();
    for (const [i, m] of ["", "   ", undefined, null, 5, "🔥🔥", "?!"].entries())
        readOrderMessage(s, order(`x${i}`, m), true);
    await settle(60);
    assert.equal(lv.tries(), 0);
});

test("the name is only ever the typed nickname, never the email or the name on the address", () => {
    assert.equal(spokenName({ username: "Otter" }), "Otter");
    for (const username of [undefined, null, "", "  ", "jo@example.com", "🔥", "555 0100200300", "https://spam.example/x"])
        assert.equal(spokenName({ username, email: "jo@example.com", billing: { address: { name: "Jo Real" } } }), "someone", String(username));
    assert.equal(spokenName({ username: "jo  REAL", shipping: { address: { name: "Jo Real" } } }), "someone");
    assert.equal(spokenName({ username: "gordon: hi" }), "gordon hi", "can't pick a voice");
    assert.ok(spokenName({ username: "x".repeat(300) }).length <= 25);
});

test("links, emails, long numbers, voice tags and spam are tidied, and long messages cut", () => {
    assert.equal(spokenMessage("see https://spam.example/a?b and www.x.com or bit.ly/abc"), "see a link and a link or a link");
    assert.equal(spokenMessage("where is my order? jo@example.com +1 (555) 010-0200"), "where is my order? an email address a number");
    assert.equal(spokenMessage("obama: hi at 10:30"), "obama, hi at 10 30");
    assert.equal(spokenMessage("AAAAAAAAAAAA nice"), "AAA nice");
    assert.equal(spokenMessage("lol lol lol lol lol lol"), "lol lol lol");
    assert.equal(spokenMessage("buy now buy now buy now buy now buy now"), "buy now buy now buy now");
    assert.equal(spokenMessage("line one\r\nline\ttwo\u200b"), "line one line two");
    assert.equal(spokenMessage("no no no, 3.50 was fine"), "no no no, 3.50 was fine");
    const long = spokenMessage("word ".repeat(3) + "other things entirely ".repeat(1) + Array.from({ length: 300 }, (_, i) => `w${i}`).join(" "));
    assert.ok(long.length <= 200 && !long.endsWith(" "));
    const start = Date.now();
    for (const evil of ["a.".repeat(2500), "a".repeat(5000), "a-".repeat(2500), "1 ".repeat(2500), "ab cd ".repeat(900), "1.".repeat(2500) + "x"])
        spokenMessage(evil);
    assert.ok(Date.now() - start < 1000, "no slow input");
});

test("while local voices can't be reached the message waits, then is read once", async () => {
    terminal.length = 0;
    const lv = fakeVoices((_b, n) => {
        if (n < 3) throw down("ECONNREFUSED");
        return json(200, { state: "queued", id: "0123456789ab" });
    });
    const s = session();
    readOrderMessage(s, order("a", "hello"), true);
    await settle(20);
    assert.match(fwMessagesView(s).error, /Can't reach/);
    assert.equal(fwMessagesView(s).waiting, 1);
    await settle(300);
    assert.equal(lv.sent.length, 1);
    assert.equal(fwMessagesView(s).error, "");
    assert.equal(terminal.length, 1, "said once, not on every try");
    assert.ok(!terminal.join().includes("example.com"));
});

test("a line that may have got through is never sent twice, and a filtered one isn't retried", async () => {
    const lost = fakeVoices(() => { throw Object.assign(new Error("timeout"), { name: "TimeoutError" }); });
    const s = session();
    readOrderMessage(s, order("a", "hello"), true);
    await settle();
    assert.equal(lost.tries(), 1);
    assert.match(fwMessagesView(s).last!.result, /may or may not/);
    const blocked = fakeVoices(() => json(200, { state: "blocked", why: "x" }));
    readOrderMessage(s, order("b", "hello"), true);
    await settle();
    assert.equal(blocked.tries(), 1);
    assert.match(fwMessagesView(s).last!.result, /word filter/);
});

test("a message is dropped once it's too old, and switching off clears what's waiting", async () => {
    const lv = fakeVoices(() => json(429, { state: "full" }));
    const s = session();
    const was = timing.giveUpMs;
    timing.giveUpMs = 80;
    readOrderMessage(s, order("a", "hello"), true);
    await settle(250);
    timing.giveUpMs = was;
    assert.equal(fwMessagesView(s).waiting, 0);
    readOrderMessage(s, order("b", "hello"), true);
    await settle(20);
    assert.equal(fwMessagesView(s).waiting, 1);
    setFwMessages(s, false);
    const tries = lv.tries();
    await settle();
    assert.equal(fwMessagesView(s).waiting, 0);
    assert.ok(lv.tries() <= tries + 1);
});

test("messages go over one at a time, in order", async () => {
    const lv = fakeVoices(undefined, ["queued", "queued", "queued", "queued", "queued", "playing"]);
    const s = session();
    readOrderMessage(s, order("a", "first"), true);
    readOrderMessage(s, order("b", "second"), true);
    await settle(15);
    assert.equal(lv.sent.length, 1);
    await settle(300);
    assert.deepEqual(lv.sent.map((b) => b.text), ["Otter says, first", "Otter says, second"]);
});

test("the test button works while it's switched off, and is tried only once", async () => {
    const lv = fakeVoices();
    const s = session(false);
    testFwMessage(s);
    await settle();
    assert.equal(lv.sent.length, 1);
    const bad = fakeVoices(() => json(503, { state: "unavailable" }));
    testFwMessage(s);
    await settle();
    assert.equal(bad.tries(), 1);
    assert.equal(fwMessagesView(s).waiting, 0);
});

test("through the real order poll: read once, a reconnect repeats nothing, and the time events are the same either way", async () => {
    const lv = fakeVoices();
    const realGet = axios.get;
    let rows: any[] = [];
    (axios as any).get = async (url: string) => ({ data: { results: url.endsWith("/order") ? rows : [], rows: [] } });
    const make = (id: string, message: string) => ({
        ...order(id, message), createdAt: new Date(Date.now() + 1000).toISOString(), status: "CONFIRMED",
        amounts: { total: { value: 25, currency: "USD" } },
        offers: [{ id: "o1", name: "Shirt", variant: { quantity: 2 } }],
    });
    const run = async (s: TimerUserSession, row: any) => {
        const events: TimerEvent[] = [];
        rows = [row];
        const con = connectFourthwall(s, (e) => events.push(e));
        await settle();
        con.disconnect();
        return events.map((e) => ({ ...e, ref: "" }));
    };
    try {
        const s = session();
        s.fwProductBonuses = { o1: 60 };
        const withMessage = await run(s, make("m1", "great shirt"));
        assert.deepEqual(lv.sent.map((b) => b.text), ["Otter says, great shirt"]);
        await run(s, make("m1", "great shirt")); // reconnected, and handed the same order again
        assert.equal(lv.sent.length, 1);
        const without = await run(s, make("m2", ""));
        assert.equal(lv.sent.length, 1);
        assert.deepEqual(withMessage, without);
        assert.equal(withMessage.length, 2);
    } finally {
        (axios as any).get = realGet;
        resetFwMessages(nextId - 1);
        resetLocalVoices(nextId - 1);
    }
});
