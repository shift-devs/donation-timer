import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";
import { TimerUserSession } from "../src/types";
import {
    parseLocalVoicesLink, normalizeLocalVoices, pickableVoices, checkLocalVoices, schizoByLocalVoices,
    speakSchizoLocal, localVoicesStatus, pickVoice, resetLocalVoices, schizoStarted,
    pairByCode, pairLocalVoices, setLocalVoicesFetch,
} from "../src/platforms/localVoices";
import { bus } from "../src/bus";

// a stand-in for local voices on the voice pc: its game view of the library, and the game TTS queue
function fakeLocalVoices(opts: { key?: string, voices?: any[], answer?: (body: any) => { status: number, body: any } } = {}){
    const key = opts.key || "k".repeat(40);
    const got: any[] = [];
    const states: { [id: string]: string } = {};
    let n = 0;
    const server = http.createServer((req, res) => {
        const send = (status: number, body: any) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
        if (req.headers["x-local-voices-key"] !== key)
            return send(403, { error: "wrong or missing game key" });
        if (req.method === "GET" && req.url === "/__local/api/state")
            return send(200, { version: "1.2.29", voices: opts.voices || [
                { tag: "patrick", enabled: true, engine: "chatterbox", game_only: false },
                { tag: "obama", enabled: true, engine: "chatterbox", game_only: false },
                { tag: "spongebob", enabled: true, engine: "tacotron", game_only: false },
                { tag: "shadow", enabled: true, engine: "gsv", game_only: false },
                { tag: "gordon", enabled: true, engine: "chatterbox", game_only: true },
                { tag: "krabs", enabled: false, engine: "chatterbox", game_only: false },
                { tag: "jame", enabled: true, engine: "chatterbox", game_only: false },
            ] });
        const st = /^\/__local\/api\/game-tts\/([0-9a-f]{12})$/.exec(req.url || "");
        if (req.method === "GET" && st)
            return send(200, { id: st[1], state: states[st[1]] || "done" });
        if (req.method === "POST" && req.url === "/__local/api/game-tts"){
            let raw = "";
            req.on("data", (c) => raw += c);
            req.on("end", () => {
                const body = JSON.parse(raw);
                got.push({ ...body, origin: req.headers.origin });
                if (opts.answer){
                    const a = opts.answer(body);
                    return send(a.status, a.body);
                }
                const id = (++n).toString(16).padStart(12, "0");
                states[id] = states[id] || "done";
                send(200, { state: "queued", id, position: 1 });
            });
            return;
        }
        send(404, {});
    });
    return { server, key, got, states };
}

async function listen(server: http.Server){
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

let nextId = 9000;
function session(url: string, key: string, schizo = true): TimerUserSession {
    const s = { userId: nextId++, connections: { localvoices: normalizeLocalVoices({ url, key, schizo }) }, schizo: { nonce: 1, until: Date.now() + 120_000 } } as any;
    return s;
}
const settle = () => new Promise((r) => setTimeout(r, 300));

test("the game link from the local voices dashboard is read for its address and key", () => {
    assert.deepEqual(parseLocalVoicesLink("http://192.168.1.20:7861/#k=abcDEF_123-xyz"), { url: "http://192.168.1.20:7861", key: "abcDEF_123-xyz" });
    assert.deepEqual(parseLocalVoicesLink(" https://lv.example.com/__local/#k=abcdefgh12 "), { url: "https://lv.example.com", key: "abcdefgh12" });
    assert.equal(parseLocalVoicesLink("http://192.168.1.20:7861/"), null, "no key");
    assert.equal(parseLocalVoicesLink("ftp://x/#k=abcdefgh12"), null);
    assert.equal(parseLocalVoicesLink("not a link"), null);
    assert.equal(normalizeLocalVoices({ schizo: true }).schizo, false, "can't be on without a link");
});

test("only switched-on chatterbox voices are used: not trained/tacotron ones, game characters, or the developer's own", () => {
    const voices = pickableVoices({ voices: [
        { tag: "patrick", enabled: true, engine: "chatterbox", game_only: false },
        { tag: "spongebob", enabled: true, engine: "tacotron", game_only: false },
        { tag: "shadow", enabled: true, engine: "gsv", game_only: false },
        { tag: "gordon", enabled: true, engine: "chatterbox", game_only: true },
        { tag: "krabs", enabled: false, engine: "chatterbox", game_only: false },
        { tag: "jame", enabled: true, engine: "chatterbox", game_only: false },
        { tag: "brian", enabled: true, engine: "chatterbox", game_only: false },
    ] });
    assert.deepEqual(voices, ["patrick"]);
    assert.notEqual(pickVoice(["a", "b"], "a"), "a", "never the same voice twice in a row");
    assert.equal(pickVoice(["a"], "a"), "a");
    assert.equal(pickVoice([], ""), "");
});

test("lines are read there, each in a chatterbox voice, with the key, and the browser gets none", async () => {
    const lv = fakeLocalVoices();
    const url = await listen(lv.server);
    try {
        const s = session(url, lv.key);
        await checkLocalVoices(s);
        assert.equal(schizoByLocalVoices(s), true);
        assert.deepEqual(localVoicesStatus(s).voices, ["patrick", "obama"]);
        const browser: any[] = [];
        speakSchizoLocal(s, { name: "Ann", text: "gordon your risotto is raw" }, (l) => browser.push(l));
        await settle();
        speakSchizoLocal(s, { name: "Bob", text: "who let the duck in" }, (l) => browser.push(l));
        await settle();
        assert.deepEqual(lv.got.map((g) => [g.user, g.text]), [["Ann", "gordon your risotto is raw"], ["Bob", "who let the duck in"]]);
        assert.ok(lv.got.every((g) => ["patrick", "obama"].includes(g.voice)));
        assert.notEqual(lv.got[0].voice, lv.got[1].voice);
        assert.equal(lv.got[0].origin, url, "posted with its own origin, as local voices expects of a game caller");
        assert.deepEqual(browser, []);
        assert.equal(localVoicesStatus(s).sent, 2);
        resetLocalVoices(s.userId);
    } finally {
        lv.server.close();
    }
});

test("one line waits at local voices at a time; chat piling up keeps only the newest two", async () => {
    const lv = fakeLocalVoices();
    const url = await listen(lv.server);
    try {
        const s = session(url, lv.key);
        await checkLocalVoices(s);
        // the first line sits in local voices' queue (paid TTS ahead of it)
        lv.states["000000000001"] = "queued";
        const browser: any[] = [];
        for (const t of ["one", "two", "three", "four"])
            speakSchizoLocal(s, { name: "Ann", text: t }, (l) => browser.push(l));
        await settle();
        assert.deepEqual(lv.got.map((g) => g.text), ["one"], "nothing more is sent while it's still queued");
        lv.states["000000000001"] = "playing";
        await new Promise((r) => setTimeout(r, 2000));
        assert.deepEqual(lv.got.map((g) => g.text), ["one", "three", "four"], "then the newest two");
        assert.deepEqual(browser, []);
        resetLocalVoices(s.userId);
    } finally {
        lv.server.close();
    }
});

test("when local voices can't take a line, it and the rest go to the browser voice; nothing is lost or doubled", async () => {
    const lv = fakeLocalVoices({ answer: () => ({ status: 503, body: { state: "unavailable", error: "TTS.Monster isn't linked yet" } }) });
    const url = await listen(lv.server);
    try {
        const s = session(url, lv.key);
        await checkLocalVoices(s);
        const browser: any[] = [];
        speakSchizoLocal(s, { name: "Ann", text: "first" }, (l) => browser.push(l));
        await settle();
        assert.deepEqual(browser.map((l) => l.text), ["first"]);
        assert.equal(schizoByLocalVoices(s), false, "the next lines go straight to the browser until a check finds it working");
        assert.match(localVoicesStatus(s).error, /didn't take the line/);
        resetLocalVoices(s.userId);
    } finally {
        lv.server.close();
    }
});

test("a line its word filter blocks is dropped, not handed to the browser voice", async () => {
    const lv = fakeLocalVoices({ answer: () => ({ status: 200, body: { state: "blocked", id: "000000000009", why: "filter" } }) });
    const url = await listen(lv.server);
    try {
        const s = session(url, lv.key);
        await checkLocalVoices(s);
        const browser: any[] = [];
        speakSchizoLocal(s, { name: "Ann", text: "something nasty" }, (l) => browser.push(l));
        await settle();
        assert.deepEqual(browser, []);
        assert.equal(schizoByLocalVoices(s), true, "still working");
        resetLocalVoices(s.userId);
    } finally {
        lv.server.close();
    }
});

test("unreachable, wrong key, no chatterbox voices, or switched off: the browser voice keeps the prize", async () => {
    const off = session("http://127.0.0.1:1", "k".repeat(40));
    await checkLocalVoices(off);
    assert.equal(schizoByLocalVoices(off), false);
    assert.match(localVoicesStatus(off).error, /Can't reach Local Voices/);

    const lv = fakeLocalVoices({ voices: [{ tag: "spongebob", enabled: true, engine: "tacotron", game_only: false }] });
    const url = await listen(lv.server);
    try {
        const wrong = session(url, "w".repeat(40));
        await checkLocalVoices(wrong);
        assert.equal(schizoByLocalVoices(wrong), false);
        assert.match(localVoicesStatus(wrong).error, /didn't accept the key/);
        const none = session(url, lv.key);
        await checkLocalVoices(none);
        assert.equal(schizoByLocalVoices(none), false);
        assert.match(localVoicesStatus(none).error, /no Chatterbox voices/);
    } finally {
        lv.server.close();
    }
    const lv2 = fakeLocalVoices();
    const url2 = await listen(lv2.server);
    try {
        const switchedOff = session(url2, lv2.key, false);
        await checkLocalVoices(switchedOff);
        assert.equal(schizoByLocalVoices(switchedOff), false);
    } finally {
        lv2.server.close();
    }
});

test("an emoji-only line, or one line it refuses, is skipped and the prize stays in local voices", async () => {
    // refuses like the real one: 400 "type a line" when there's nothing to say
    const lv = fakeLocalVoices({ answer: (b) => /[A-Za-z0-9(]/.test(b.text) && b.text !== "refuse me"
        ? { status: 200, body: { state: "queued", id: "00000000000a" } }
        : { status: 400, body: { state: "refused", error: "type a line" } } });
    const url = await listen(lv.server);
    try {
        const s = session(url, lv.key);
        await checkLocalVoices(s);
        const browser: any[] = [];
        for (const text of ["67", "\u{1FAC3}\u{1FAC3}", "???", "refuse me", "waga"]){
            speakSchizoLocal(s, { name: "Ann", text }, (l) => browser.push(l));
            await settle();
        }
        assert.deepEqual(browser, []);
        assert.deepEqual(lv.got.map((g) => g.text), ["67", "refuse me", "waga"], "emoji and punctuation are never sent");
        assert.equal(schizoByLocalVoices(s), true);
        resetLocalVoices(s.userId);
    } finally {
        lv.server.close();
    }
});

test("a prize starting says on the terminal when, and why, the browser voice has it; and looks again first", async () => {
    const said: string[] = [];
    const hear = (_id: number, m: string) => said.push(m);
    bus.on("terminalLine", hear);
    const lv = fakeLocalVoices();
    const url = await listen(lv.server);
    try {
        const unset = session("", "");
        await schizoStarted(unset);
        assert.match(said.pop() || "", /old browser voice: Local Voices isn't connected/);
        await schizoStarted(session(url, lv.key, false));
        assert.match(said.pop() || "", /switched off/);
        await schizoStarted(session(url, "w".repeat(40)));
        assert.match(said.pop() || "", /didn't accept the key/);
        const s = session(url, lv.key); // never checked (or failed earlier), but it answers now
        await schizoStarted(s);
        assert.equal(schizoByLocalVoices(s), true);
        assert.deepEqual(said, [], "nothing to say when local voices has it");
        resetLocalVoices(s.userId);
    } finally {
        bus.off("terminalLine", hear);
        lv.server.close();
    }
});

// ----- pairing by code -----
// a stand-in for the relay and the two ways to a local voices. `at` maps an address to what's there (missing =
// unreachable); every request is kept, so a test can see where the key and the code went.
const LAN = "http://192.168.1.50:7861", TUNNEL = "https://old-words.trycloudflare.com", MOVED = "https://new-words.trycloudflare.com";
const KEY = "s".repeat(43), ID = "0123456789abcdef";
function pairWorld(at: { [base: string]: (path: string, init: any) => [number, any] }, relay: { find?: [number, any], where?: [number, any] } = {}){
    const calls: { url: string, key: string, body: any }[] = [];
    setLocalVoicesFetch(async (url, init = {}) => {
        const u = new URL(url);
        calls.push({ url, key: (init.headers || {})["X-Local-Voices-Key"] || "", body: init.body ? JSON.parse(init.body) : null });
        const reply = ([status, body]: [number, any]) => ({ status, ok: status >= 200 && status < 300, json: async () => JSON.parse(JSON.stringify(body)) });
        if (u.hostname === "slopscape-relay.firesale-stats.workers.dev")
            return reply((u.pathname === "/pair/find" ? relay.find : relay.where) || [404, { error: "no" }]);
        if (!at[u.origin])
            throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
        return reply(at[u.origin](u.pathname, init));
    });
    return calls;
}
const realFetch = (url: string, init?: any) => (globalThis as any).fetch(url, init);
// a working local voices: pairs (once) with 123456, and answers its key
const working = (id = ID) => (path: string, init: any): [number, any] =>
    path === "/__local/api/pair" ? (JSON.parse(init.body).code === "123456" ? [200, { key: KEY, id, port: 7861, name: "voice-pc" }] : [403, { error: "wrong code" }])
    : path === "/__local/api/hello" ? [200, { app: "local-voices", id }]
    : init.headers["X-Local-Voices-Key"] === KEY ? [200, { version: "1.3.7", voices: [{ tag: "obama", enabled: true, engine: "chatterbox" }] }] : [403, {}];
const offer = (lan: any = LAN, tunnel: any = TUNNEL): [number, any] => [200, { lv: { id: ID, name: "voice-pc", lan, tunnel } }];
const unpaired = () => ({ userId: nextId++, connections: { localvoices: normalizeLocalVoices({}) } } as any as TimerUserSession);

test("a code pairs over the home network, switches the prize on, and the key never reaches the status, a log or the relay", async () => {
    const calls = pairWorld({ [LAN]: working(), [TUNNEL]: working() }, { find: offer() });
    const logged: string[] = [], log = console.log;
    console.log = (...a: any[]) => { logged.push(a.map(String).join(" ")); };
    let changes = 0;
    try {
        const s = unpaired();
        await pairLocalVoices(s, "123 456", () => { changes++; });
        assert.deepEqual(s.connections.localvoices, { url: LAN, key: KEY, schizo: true, id: ID });
        assert.equal(schizoByLocalVoices(s), true);
        const st = localVoicesStatus(s);
        assert.equal(st.pairError, "");
        assert.equal(st.pairing, false);
        assert.ok(changes >= 2, "the page hears that it started and how it ended");
        assert.ok(!JSON.stringify(st).includes(KEY) && !logged.join().includes(KEY));
        assert.ok(calls.filter((c) => /slopscape-relay/.test(c.url)).every((c) => !c.key && !c.url.includes(KEY) && !c.body));
        assert.ok(!calls.some((c) => c.url.startsWith(TUNNEL)), "the internet way isn't touched when home works");
    } finally {
        console.log = log;
        setLocalVoicesFetch(realFetch);
    }
});

test("home network not reachable: it pairs over the internet instead", async () => {
    pairWorld({ [TUNNEL]: working() }, { find: offer() });
    try {
        assert.deepEqual(await pairByCode("123456"), { url: TUNNEL, key: KEY, id: ID });
    } finally {
        setLocalVoicesFetch(realFetch);
    }
});

test("each way a code can fail says so plainly, and keeps the connection there already was", async () => {
    const answers = (status: number) => () => [status, { error: "x" }] as [number, any];
    const cases: [string, any, any, RegExp][] = [
        ["12345", {}, {}, /The code is 6 digits/],
        ["abcdef", {}, {}, /The code is 6 digits/],
        ["123456", {}, {}, /No Local Voices is showing that code/],                         // wrong, expired or none open
        ["123456", {}, { find: [429, {}] }, /Too many tries/],
        ["123456", {}, { find: [500, {}] }, /pairing service had a problem/],
        ["999999", { [LAN]: working() }, { find: offer() }, /Wrong code/],
        ["123456", { [LAN]: answers(409) }, { find: offer() }, /run out or was already used/],
        ["123456", { [LAN]: answers(429) }, { find: offer() }, /Too fast/],
        ["123456", {}, { find: offer() }, /couldn't reach it/],
        ["123456", {}, { find: offer(null, null) }, /couldn't reach it/],
    ];
    try {
        for (const [code, at, relay, says] of cases){
            pairWorld(at, relay);
            const s = unpaired();
            const had = s.connections.localvoices = normalizeLocalVoices({ url: "http://192.168.1.9:7861", key: "o".repeat(43), schizo: false });
            await pairLocalVoices(s, code, () => {});
            assert.match(localVoicesStatus(s).pairError, says);
            assert.equal(localVoicesStatus(s).pairing, false);
            assert.equal(s.connections.localvoices, had);
        }
        setLocalVoicesFetch(async () => { throw new TypeError("fetch failed"); });
        await assert.rejects(pairByCode("123456"), /Couldn't reach the pairing service/);
    } finally {
        setLocalVoicesFetch(realFetch);
    }
});

test("an address from the relay that isn't home or a cloudflare tunnel is never contacted", async () => {
    try {
        for (const [lan, tunnel] of [["http://8.8.8.8:7861", "https://evil.example.com"], ["http://127.0.0.1:3003", "https://x.trycloudflare.com.evil.com"], ["http://192.168.1.5:7861@evil.com", "http://a.trycloudflare.com"]]){
            const calls = pairWorld({}, { find: offer(lan, tunnel) });
            await assert.rejects(pairByCode("123456"), /couldn't reach it/);
            assert.equal(calls.length, 1, "only the relay itself");
        }
    } finally {
        setLocalVoicesFetch(realFetch);
    }
});

test("local voices restarted with a new internet address: the timer finds it again and keeps its settings", async () => {
    const synced: number[] = [];
    const hear = (id: number) => synced.push(id);
    bus.on("sync", hear);
    try {
        const s = unpaired();
        s.connections.localvoices = normalizeLocalVoices({ url: TUNNEL, key: KEY, id: ID, schizo: true });
        // the old address answers like cloudflare does for a tunnel that's gone
        pairWorld({ [TUNNEL]: () => [530, {}], [MOVED]: working() }, { where: [200, { lv: { lan: LAN, tunnel: MOVED } }] });
        await checkLocalVoices(s);
        assert.deepEqual(s.connections.localvoices, { url: MOVED, key: KEY, schizo: true, id: ID });
        assert.equal(schizoByLocalVoices(s), true);
        assert.ok(synced.includes(s.userId), "the page is told");
    } finally {
        bus.off("sync", hear);
        setLocalVoicesFetch(realFetch);
    }
});

test("the key is not sent to a different local voices at the new address, and a pasted link isn't looked up", async () => {
    try {
        const s = unpaired();
        s.connections.localvoices = normalizeLocalVoices({ url: TUNNEL, key: KEY, id: ID, schizo: true });
        const calls = pairWorld({ [MOVED]: working("f".repeat(16)) }, { where: [200, { lv: { lan: null, tunnel: MOVED } }] });
        await checkLocalVoices(s);
        assert.equal(s.connections.localvoices.url, TUNNEL);
        assert.ok(calls.some((c) => c.url.startsWith(MOVED)) && !calls.some((c) => c.url.startsWith(MOVED) && c.key));
        const pasted = unpaired();
        pasted.connections.localvoices = normalizeLocalVoices({ url: TUNNEL, key: KEY, schizo: true });
        const calls2 = pairWorld({});
        await checkLocalVoices(pasted);
        assert.ok(!calls2.some((c) => /slopscape-relay/.test(c.url)));
    } finally {
        setLocalVoicesFetch(realFetch);
    }
});

test("disconnecting while a code is being tried wins", async () => {
    try {
        const s = unpaired();
        s.connections.localvoices = normalizeLocalVoices({ url: "http://192.168.1.9:7861", key: "o".repeat(43) });
        pairWorld({ [LAN]: working() }, { find: offer() });
        const p = pairLocalVoices(s, "123456", () => {});
        s.connections.localvoices = normalizeLocalVoices({});
        await p;
        assert.equal(s.connections.localvoices.url, "");
    } finally {
        setLocalVoicesFetch(realFetch);
    }
});
