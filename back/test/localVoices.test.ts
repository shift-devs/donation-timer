import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";
import { TimerUserSession } from "../src/types";
import {
    parseLocalVoicesLink, normalizeLocalVoices, pickableVoices, checkLocalVoices, schizoByLocalVoices,
    speakSchizoLocal, localVoicesStatus, pickVoice, resetLocalVoices,
} from "../src/platforms/localVoices";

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
