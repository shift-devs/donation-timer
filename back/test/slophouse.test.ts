// run with `npm test` (node's own runner through ts-node, so no new dependencies)
import test from "node:test";
import assert from "node:assert/strict";
import http from "http";
import { AddressInfo } from "net";
import { TimerUserSession, TimerEvent } from "../src/types";
import { gameRead } from "../src/platforms/slophouseFeed";
import { normalizeSlophouse, receiveSlophouseEvent, handleSlophouseHttp, sessionForKey, slophouseStatus, newSlophouseSecret, slophouseClock, SLOPHOUSE_PATH, SLOPHOUSE_TIMER_PATH } from "../src/platforms/slophouse";

let nextId = 1000;
function session(cfg: any = {}): TimerUserSession {
    return {
        userId: nextId++,
        name: "test",
        connections: { slophouse: normalizeSlophouse({ secret: newSlophouseSecret(), enabled: true, ...cfg }) },
    } as any;
}

function recorder(){
    const got: TimerEvent[] = [];
    return { got, apply: (_s: TimerUserSession, e: TimerEvent) => { got.push(e); } };
}

const ev = (over: any = {}) => ({ type: "add_time", id: 42, seconds: 38, minutes: 0.6, reason: "tips from a, b", by: "a",
    week: "2026-12-09", at: "2026-12-12T02:31:07.120Z", ...over });

test("adds an event's seconds once, as game time labelled with who earned it", () => {
    const s = session();
    const r = recorder();
    const res = receiveSlophouseEvent(s, ev(), r.apply);
    assert.equal(res.status, 200);
    assert.equal(r.got.length, 1);
    assert.equal(r.got[0].platform, "slophouse");
    assert.equal(r.got[0].kind, "time");
    assert.equal(r.got[0].seconds, 38);
    assert.equal(r.got[0].from, "a");
    assert.equal(r.got[0].contribution, false);
    assert.match(r.got[0].label, /tips from a, b \(game #42\)/);
    assert.ok(s.lastEventAt && s.lastEventAt.slophouse);
});

test("a retry of the same event answers 200 and adds nothing", () => {
    const s = session();
    const r = recorder();
    receiveSlophouseEvent(s, ev(), r.apply);
    const again = receiveSlophouseEvent(s, ev(), r.apply);
    assert.equal(again.status, 200);
    assert.equal(again.body.duplicate, true);
    assert.equal(r.got.length, 1);
    assert.equal(slophouseStatus(s).duplicates, 1);
});

test("the same id with a different queued time is a new event (game save wiped, ids restarted)", () => {
    const s = session();
    const r = recorder();
    receiveSlophouseEvent(s, ev(), r.apply);
    receiveSlophouseEvent(s, ev({ at: "2026-12-20T00:00:00.000Z" }), r.apply);
    assert.equal(r.got.length, 2);
});

test("seen events survive a save and reload of the connections", () => {
    const s = session();
    const r = recorder();
    receiveSlophouseEvent(s, ev(), r.apply);
    // what dbUpdate writes and loginUser reads back
    s.connections.slophouse = normalizeSlophouse(JSON.parse(JSON.stringify(s.connections.slophouse)));
    receiveSlophouseEvent(s, ev(), r.apply);
    assert.equal(r.got.length, 1);
});

test("switched off: refuses with a non-2xx so the game keeps the time, and remembers nothing", () => {
    const s = session({ enabled: false });
    const r = recorder();
    const res = receiveSlophouseEvent(s, ev(), r.apply);
    assert.equal(res.status, 503);
    assert.equal(r.got.length, 0);
    s.connections.slophouse.enabled = true;
    assert.equal(receiveSlophouseEvent(s, ev(), r.apply).status, 200);
    assert.equal(r.got.length, 1);
});

test("a desk test is acknowledged but never touches the clock", () => {
    const s = session();
    const r = recorder();
    const res = receiveSlophouseEvent(s, ev({ test: true, id: 43 }), r.apply);
    assert.equal(res.status, 200);
    assert.equal(res.body.test, true);
    assert.equal(r.got.length, 0);
    assert.ok(slophouseStatus(s).lastTestAt > 0);
});

test("bad events are refused (and so held by the game), never half-applied", () => {
    const s = session();
    const r = recorder();
    for (const bad of [ev({ id: "" }), ev({ seconds: 0 }), ev({ seconds: -5 }), ev({ seconds: 1.5 }), ev({ seconds: "abc" }), ev({ seconds: 100 * 3600 + 1 })])
        assert.equal(receiveSlophouseEvent(s, bad, r.apply).status, 400);
    assert.equal(r.got.length, 0);
    assert.equal(s.connections.slophouse.seen.length, 0);
});

test("text from the game is cleaned before it reaches the log", () => {
    const s = session();
    const r = recorder();
    receiveSlophouseEvent(s, ev({ reason: "tips\nfrom\u0000x" + "y".repeat(500) }), r.apply);
    assert.ok(!/[\u0000-\u001f]/.test(r.got[0].label));
    assert.ok(r.got[0].label.length < 200);
});

test("normalize drops a malformed key and keeps only the newest seen keys", () => {
    assert.equal(normalizeSlophouse({ secret: "short", enabled: true }).secret, "");
    assert.equal(normalizeSlophouse({ secret: "short", enabled: true }).enabled, false);
    assert.equal(normalizeSlophouse({}).schizoVoice, "browser", "the schizo prize keeps the browser voice until it's switched");
    assert.equal(normalizeSlophouse({ schizoVoice: "game" }).schizoVoice, "game");
    assert.equal(normalizeSlophouse({ schizoVoice: "loud" }).schizoVoice, "browser");
    const seen = Array.from({ length: 2500 }, (_, i) => `${i}@x`);
    const n = normalizeSlophouse({ secret: newSlophouseSecret(), seen });
    assert.equal(n.seen.length, 2000);
    assert.equal(n.seen[n.seen.length - 1], "2499@x");
});

test("keys pick the right session", () => {
    const a = session();
    const b = session();
    assert.equal(sessionForKey([a, b], b.connections.slophouse.secret), b);
    assert.equal(sessionForKey([a, b], "nope"), undefined);
    assert.equal(sessionForKey([a, b], ""), undefined);
});

test("over http: bearer key, JSON body, 401 on a wrong key, duplicates ignored", async () => {
    const s = session();
    const r = recorder();
    const server = http.createServer((req, res) => handleSlophouseHttp(req, res, [s], r.apply));
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const port = (server.address() as AddressInfo).port;
    const post = (key: string, body: any) => fetch(`http://127.0.0.1:${port}${SLOPHOUSE_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
    });
    try {
        assert.equal((await post("wrong-key-wrong-key", ev())).status, 401);
        assert.equal((await post(s.connections.slophouse.secret, ev())).status, 200);
        const dup = await post(s.connections.slophouse.secret, ev());
        assert.equal(dup.status, 200);
        assert.equal((await dup.json()).duplicate, true);
        // GET with the event in the query string (the game's GET mode)
        const g = await fetch(`http://127.0.0.1:${port}${SLOPHOUSE_PATH}?id=7&seconds=5&by=c&at=t`, {
            headers: { Authorization: `Bearer ${s.connections.slophouse.secret}` },
        });
        assert.equal(g.status, 200);
        assert.equal(r.got.length, 2);
        assert.equal(r.got[1].seconds, 5);
    } finally {
        server.close();
    }
});

test("the clock: what's left, held still by a freeze, and the game's last time to land", () => {
    const now = 1_000_000_000;
    const s = session();
    (s as any).endTime = now + 3600_000;
    let c = slophouseClock(s, now);
    assert.equal(c.remainingMs, 3600_000);
    assert.equal(c.paused, null);
    assert.equal(c.last, null);
    receiveSlophouseEvent(s, ev(), recorder().apply);
    c = slophouseClock(s, now);
    assert.equal(c.last && c.last.seconds, 38);
    (s as any).timerPause = { until: now + 60_000, reason: "freeze", remainingMs: 1234, rollMs: 0, startedAt: now };
    c = slophouseClock(s, now);
    assert.equal(c.remainingMs, 1234);
    assert.ok(c.paused);
    // a timer that ran out shows 0, never a negative
    (s as any).timerPause = undefined;
    (s as any).endTime = now - 5000;
    assert.equal(slophouseClock(s, now).remainingMs, 0);
});

test("over http: the timer can be read with the key, even with adding switched off", async () => {
    const s = session({ enabled: false });
    (s as any).endTime = Date.now() + 7200_000;
    const server = http.createServer((req, res) => handleSlophouseHttp(req, res, [s], recorder().apply));
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
        assert.equal((await fetch(base + SLOPHOUSE_TIMER_PATH)).status, 401);
        const r = await fetch(base + SLOPHOUSE_TIMER_PATH, { headers: { Authorization: `Bearer ${s.connections.slophouse.secret}` } });
        assert.equal(r.status, 200);
        const j = await r.json();
        assert.ok(j.timer.remainingMs > 7100_000 && j.timer.remainingMs <= 7200_000);
        assert.ok(Array.isArray(j.events), "the read also carries the timer's recent events");
        assert.equal(gameRead(s.userId)!.voices, false, "a read without voices=1 (older games) can't take the schizo prize");
        await fetch(base + SLOPHOUSE_TIMER_PATH + "?voices=1", { headers: { Authorization: `Bearer ${s.connections.slophouse.secret}` } });
        assert.equal(gameRead(s.userId)!.voices, true);
        assert.equal((await fetch(base + "/api/slophouse/nope", { headers: { Authorization: `Bearer ${s.connections.slophouse.secret}` } })).status, 404);
    } finally {
        server.close();
    }
});
