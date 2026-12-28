// kick channel point rewards, run against a small fake of kick's api
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import http from "http";
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import { AddressInfo } from "net";
import { TimerUserSession, TimerEvent } from "../src/types";
import { handle } from "../src/events";
import { KICK_LOG, kickLog, readKickLog } from "../src/platforms/kickLog";
import { KICK_HOSTS, KICK_REDIRECT, normalizeKickPoints, pollKickPoints, connectKickPoints, setKickPoints, kickPointsView, kickPointsReady, forgetKickPoints } from "../src/platforms/kickPoints";

const T0 = Date.now() - 3600 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();

// what the fake kick holds, reset per test
let fake: {
    redemptions: { id: string, reward: string, at: number, status: string, user: number }[]
    rewards: any[]
    canManage?: boolean
    pageSize: number
    oldestFirst: boolean
    refresh: string           // the only refresh token it accepts
    access: string
    tokenCalls: any[]
    accepted: string[][]
    notOwned: boolean
    down: boolean
    requests: number
    challenge: string
};
let server: http.Server;

function reset(){
    fake = { redemptions: [], rewards: [{ id: "R1", title: "Add a minute", cost: 500, is_enabled: true }], canManage: true, pageSize: 100,
        oldestFirst: false, refresh: "refresh-1", access: "access-1", tokenCalls: [], accepted: [], notOwned: false, down: false, requests: 0, challenge: "" };
}

const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "kicklog-"));
KICK_LOG.file = path.join(logDir, "kick.log");
const logOf = (s: TimerUserSession) => readKickLog(s).split("\n").filter(Boolean).map((l) => JSON.parse(l));

before(async () => {
    server = http.createServer(async (req, res) => {
        let text = "";
        for await (const c of req) text += c;
        const u = new URL(req.url || "/", "http://x");
        const out = (status: number, body: any) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
        fake.requests++;
        if (fake.down)
            return out(500, { message: "down" });
        if (u.pathname === "/oauth/token"){
            const b = Object.fromEntries(new URLSearchParams(text));
            fake.tokenCalls.push(b);
            const good = b.grant_type === "refresh_token"
                ? b.refresh_token === fake.refresh
                : b.code === "the-code" && b.redirect_uri === KICK_REDIRECT
                    && crypto.createHash("sha256").update(b.code_verifier).digest("base64url") === fake.challenge;
            if (!good)
                return out(400, { error: "invalid_grant" });
            const n = fake.tokenCalls.length + 1;
            fake.refresh = `refresh-${n}`;
            fake.access = `access-${n}`;
            return out(200, { access_token: fake.access, refresh_token: fake.refresh, expires_in: 7200, scope: "user:read channel:rewards:read channel:rewards:write" });
        }
        if (req.headers.authorization !== `Bearer ${fake.access}`)
            return out(401, { message: "Unauthorized" });
        if (u.pathname === "/users"){
            const ids = u.searchParams.getAll("id");
            return out(200, { data: ids.length ? ids.map((id) => ({ user_id: Number(id), name: `viewer${id}` })) : [{ user_id: 99, name: "streamer" }] });
        }
        if (u.pathname === "/channels/rewards")
            return out(200, { data: fake.rewards });
        if (u.pathname === "/channels/rewards/redemptions"){
            const status = u.searchParams.get("status") || "pending";
            const reward = u.searchParams.get("reward_id");
            const all = fake.redemptions.filter((r) => r.status === status && r.reward === reward)
                .sort((a, b) => fake.oldestFirst ? a.at - b.at : b.at - a.at);
            const from = Number(u.searchParams.get("cursor") || 0);
            const page = all.slice(from, from + fake.pageSize);
            const more = from + fake.pageSize < all.length;
            return out(200, {
                data: page.length ? [{ reward: { id: reward, title: "Add a minute", can_manage: fake.canManage }, redemptions: page.map((r) => ({
                    id: r.id, redeemed_at: iso(r.at), status: r.status, user_input: "", redeemer: { user_id: r.user } })) }] : [],
                pagination: { next_cursor: more ? String(from + fake.pageSize) : "" },
            });
        }
        if (u.pathname === "/channels/rewards/redemptions/accept"){
            const ids: string[] = JSON.parse(text).ids;
            fake.accepted.push(ids);
            if (fake.notOwned)
                return out(200, { data: ids.map((id) => ({ id, reason: "NOT_OWNED" })) });
            for (const r of fake.redemptions)
                if (ids.includes(r.id)) r.status = "accepted";
            return out(200, { data: [] });
        }
        out(404, {});
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    KICK_HOSTS.api = KICK_HOSTS.id = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => { fs.rmSync(logDir, { recursive: true, force: true }); server.close(); (server as any).closeAllConnections?.(); });

let nextId = 5000;
function session(over: any = {}): TimerUserSession {
    return {
        userId: nextId++, name: "test", endTime: Date.now() + 3600 * 1000, capSeconds: 0, stopAtZero: false,
        connections: { kickPoints: normalizeKickPoints({ clientId: "app", clientSecret: "s3cret", refreshToken: "refresh-1", channelId: "99",
            rewards: [{ id: "R1", title: "Add a minute", seconds: 60, since: T0 }], ...over }) },
    } as any;
}
function recorder(){
    const got: TimerEvent[] = [];
    return { got, apply: (_s: TimerUserSession, e: TimerEvent) => { got.push(e); } };
}
const redeem = (id: string, at: number, over: any = {}) => fake.redemptions.push({ id, reward: "R1", at, status: "pending", user: 7, ...over });

test("a redemption adds the reward's time once, named, and is accepted on kick", async () => {
    reset();
    const s = session(); const r = recorder();
    redeem("a", T0 + 1000);
    await pollKickPoints(s, r.apply, true);
    assert.equal(r.got.length, 1);
    assert.deepEqual({ ...r.got[0] }, { platform: "kick", kind: "time", seconds: 60, from: "viewer7", contribution: false, label: "channel points: Add a minute from viewer7" });
    assert.deepEqual(fake.accepted, [["a"]]);
    await pollKickPoints(s, r.apply, true); // now listed as accepted instead
    await pollKickPoints(s, r.apply, false);
    assert.equal(r.got.length, 1);
    assert.equal(fake.accepted.length, 1);
});

test("a restart neither repeats nor loses one", async () => {
    reset();
    const s = session(); const r = recorder();
    redeem("a", T0 + 1000);
    await pollKickPoints(s, r.apply, true);
    const saved = JSON.parse(JSON.stringify(s.connections.kickPoints));
    forgetKickPoints(s.userId);
    redeem("b", T0 + 2000);                           // while it was down
    redeem("c", T0 + 3000, { status: "accepted" });   // and one a mod accepted by hand, or kick did by itself
    const s2 = session(); s2.connections.kickPoints = normalizeKickPoints(saved);
    const r2 = recorder();
    await pollKickPoints(s2, r2.apply, true);
    assert.equal(r2.got.length, 2);
    assert.deepEqual(s2.connections.kickPoints.seen.map((x: any) => x[0]), ["a", "b", "c"]);
});

test("rejected ones, old ones and other rewards add nothing", async () => {
    reset();
    const s = session(); const r = recorder();
    redeem("rej", T0 + 1000, { status: "rejected" });
    redeem("old", T0 - 1000);
    redeem("other", T0 + 1000, { reward: "R2" });
    await pollKickPoints(s, r.apply, true);
    assert.equal(r.got.length, 0);
    assert.equal(fake.accepted.length, 0);
});

test("rejecting one after it was counted takes nothing back", async () => {
    reset(); fake.canManage = false;
    const s = session(); const r = recorder();
    redeem("a", T0 + 1000);
    await pollKickPoints(s, r.apply, true);
    fake.redemptions[0].status = "rejected";
    await pollKickPoints(s, r.apply, true);
    assert.deepEqual(r.got.map((e) => e.seconds), [60]);
});

test("a reward the app didn't create still adds time, and kick isn't asked to accept it", async () => {
    reset(); fake.canManage = false;
    const s = session(); const r = recorder();
    redeem("a", T0 + 1000);
    for (let i = 0; i < 3; i++) await pollKickPoints(s, r.apply, i === 0);
    assert.equal(r.got.length, 1);
    assert.equal(fake.accepted.length, 0);
    assert.equal(kickPointsView(s, true).acceptError, "");
});

test("NOT_OWNED from kick is remembered rather than retried", async () => {
    reset(); fake.canManage = undefined; fake.notOwned = true;
    const s = session(); const r = recorder();
    redeem("a", T0 + 1000);
    for (let i = 0; i < 3; i++) await pollKickPoints(s, r.apply, true);
    assert.equal(r.got.length, 1);
    assert.equal(fake.accepted.length, 1);
});

for (const oldestFirst of [false, true])
    test(`every page is read when kick lists ${oldestFirst ? "oldest" : "newest"} first`, async () => {
        reset(); fake.pageSize = 3; fake.oldestFirst = oldestFirst; fake.canManage = false;
        const s = session(); const r = recorder();
        for (let i = 0; i < 20; i++) redeem(`x${i}`, T0 + 1000 * (i + 1));
        await pollKickPoints(s, r.apply, true);
        assert.equal(r.got.length, 20);
        redeem("new", T0 + 100000);
        const pages = await pollKickPoints(s, r.apply, false);
        assert.equal(r.got.length, 21);
        if (!oldestFirst)
            assert.ok(pages <= 3, `a quiet poll stops early (${pages} pages)`);
    });

test("more than 25 are accepted in batches kick allows", async () => {
    reset();
    const s = session(); const r = recorder();
    for (let i = 0; i < 60; i++) redeem(`x${i}`, T0 + 1000 * (i + 1));
    await pollKickPoints(s, r.apply, true);
    assert.equal(r.got.length, 60);
    assert.deepEqual(fake.accepted.map((b) => b.length), [25, 25, 10]);
});

test("an id dropped off the end of the seen list can't count again", async () => {
    reset(); fake.canManage = false;
    const s = session({ seen: Array.from({ length: 5003 }, (_, i) => [`x${i}`, T0 + 1000 + i, 0]) });
    const r = recorder();
    assert.equal(s.connections.kickPoints.seen.length, 5000);
    redeem("x0", T0 + 1000);
    redeem("x2", T0 + 1002);
    await pollKickPoints(s, r.apply, true);
    assert.equal(r.got.length, 0);
});

test("an expired access token is renewed, and the new refresh token kept", async () => {
    reset();
    const s = session(); const r = recorder();
    await pollKickPoints(s, r.apply, true);
    assert.equal(s.connections.kickPoints.refreshToken, "refresh-2");
    fake.access = "something else";
    redeem("a", T0 + 1000);
    await pollKickPoints(s, r.apply, true);
    assert.equal(s.connections.kickPoints.refreshToken, "refresh-3");
    assert.equal(r.got.length, 1);
});

// userId 0 keeps the real handler from writing the audit log, so it runs here without a database
test("through the real handler: exact time during a bonfire sale, the cap holds", async () => {
    reset();
    const s = session(); s.userId = 0; forgetKickPoints(0);
    s.timeBoost = { until: Date.now() + 60000, factor: 2, reason: "sale", startedAt: 0, sound: "", volume: 0 };
    const start = s.endTime;
    redeem("a", T0 + 1000);
    await pollKickPoints(s, handle, true);
    assert.equal(s.endTime - start, 60000);
    s.capSeconds = 3600;
    redeem("b", T0 + 2000);
    await pollKickPoints(s, handle, true);
    assert.ok(s.endTime <= Date.now() + 3600 * 1000);
});

test("stopped at zero: nothing is added, and the redemption is left for a refund", async () => {
    reset();
    const s = session(); s.userId = 0; forgetKickPoints(0);
    s.stopAtZero = true; s.endTime = Date.now() - 1000;
    const was = s.endTime;
    redeem("a", T0 + 1000);
    await pollKickPoints(s, handle, true);
    await pollKickPoints(s, handle, true);
    assert.equal(s.endTime, was);
    assert.equal(fake.accepted.length, 0);
    s.endTime = Date.now() + 1000; // set going again by hand: the old one doesn't suddenly land
    const now = s.endTime;
    await pollKickPoints(s, handle, true);
    assert.equal(s.endTime, now);
});

test("the log says when, who, how, what it did to the clock, and why not", async () => {
    reset();
    const s = session(); s.userId = 0; s.name = "log-test"; forgetKickPoints(0);
    redeem("early", T0 - 5000);
    redeem("queued", T0 + 1000);
    redeem("skipq", T0 + 2000, { status: "accepted", user: 8 });
    await pollKickPoints(s, handle, true);
    await pollKickPoints(s, handle, true);
    s.stopAtZero = true; s.endTime = Date.now() - 1000;
    redeem("late", T0 + 3000);
    await pollKickPoints(s, handle, true);
    const log = logOf(s);
    assert.deepEqual(log.map((l) => [l.event, l.id]), [["not counted", "early"], ["time added", "queued"], ["time added", "skipq"], ["accepted on Kick", "queued"], ["no time added", "late"]]);
    const q = log[1];
    assert.equal(q.redeemedAt, iso(T0 + 1000));
    assert.equal(q.by, "viewer7");
    assert.match(q.how, /queue/);
    assert.match(log[2].how, /already accepted/);
    assert.equal(q.addedSeconds, 60);
    assert.equal(Date.parse(q.timerAfter) - Date.parse(q.timerBefore), 60000);
    assert.match(log[4].why, /stopped at zero/);
    assert.match(log[0].why, /switched on/);
});

test("the log is per streamer and rolls over instead of growing forever", () => {
    const a = { name: "roll-a" } as any, b = { name: "roll-b" } as any;
    const was = { ...KICK_LOG };
    KICK_LOG.file = path.join(logDir, "roll.log"); KICK_LOG.max = 2000;
    for (let i = 0; i < 100; i++) kickLog(i % 2 ? a : b, "x", { i });
    assert.ok(fs.statSync(KICK_LOG.file).size <= 2000 && fs.statSync(KICK_LOG.file + ".1").size <= 2000);
    const got = logOf(a).map((l) => l.i);
    assert.equal(got[got.length - 1], 99);
    assert.ok(got.every((i) => i % 2 === 1));
    Object.assign(KICK_LOG, was);
});

test("connecting from the tab: sign in, pick a reward, only new redemptions count", async () => {
    reset();
    const s = session({ clientId: "", clientSecret: "", refreshToken: "", channelId: "", rewards: [] });
    let reconnects = 0;
    const set = (c: any) => setKickPoints(s, c, () => { reconnects++; });
    await set({ clientId: "app", clientSecret: "s3cret" });
    assert.equal(kickPointsReady(s), false);
    const auth = new URL(kickPointsView(s, true).authUrl);
    assert.equal(kickPointsView(s, false).authUrl, "");
    assert.equal(auth.searchParams.get("redirect_uri"), KICK_REDIRECT);
    fake.challenge = auth.searchParams.get("code_challenge") || "";

    await set({ callback: "nonsense" });
    assert.match(kickPointsView(s, true).error, /whole address/);
    await set({ callback: `${KICK_REDIRECT}?code=the-code&state=wrong` });
    assert.match(kickPointsView(s, true).error, /earlier sign-in/);
    assert.equal(fake.tokenCalls.length, 0);
    await set({ callback: `${KICK_REDIRECT}?code=the-code&state=${auth.searchParams.get("state")}` });
    const v = kickPointsView(s, true);
    assert.equal(v.error, "");
    assert.equal(v.authorized, true);
    assert.equal(v.channel, "streamer");
    assert.equal(reconnects, 2);
    assert.ok(!JSON.stringify(v).includes("s3cret") && !JSON.stringify(v).includes(fake.refresh) && !JSON.stringify(v).includes(fake.access));

    await set({ refresh: true });
    await set({ reward: { id: "nope", seconds: 60 } });
    assert.equal(kickPointsView(s, true).rewards.length, 0);
    await set({ reward: { id: "R1", seconds: 60 } });
    const r = recorder();
    redeem("before", Date.now() - 60000);
    redeem("after", Date.now() + 5000);
    await pollKickPoints(s, r.apply, true);
    assert.equal(r.got.length, 1);

    await set({ enabled: false });
    redeem("while-off", Date.now());
    await set({ enabled: true });
    await pollKickPoints(s, r.apply, true);
    assert.equal(r.got.length, 1);

    await set({ disconnect: true });
    const text = readKickLog(s);
    assert.match(text, /reward switched on/);
    for (const secret of ["s3cret", "the-code", fake.refresh, fake.access])
        assert.ok(!text.includes(secret), "no secrets in the log");
    assert.equal(kickPointsReady(s), false);
    assert.ok(s.connections.kickPoints.seen.length >= 1, "still remembers what it counted");
});

test("the live connection adds it by itself, and reports a dead sign-in", async () => {
    reset();
    const s = session(); const r = recorder();
    redeem("a", T0 + 1000);
    const c = connectKickPoints(s, r.apply);
    for (let i = 0; i < 100 && !kickPointsView(s, true).ok; i++) await new Promise((x) => setTimeout(x, 20));
    c.disconnect();
    assert.equal(r.got.length, 1);

    reset(); fake.refresh = "revoked";
    const s2 = session(); const r2 = recorder();
    const c2 = connectKickPoints(s2, r2.apply);
    for (let i = 0; i < 100 && !kickPointsView(s2, true).error; i++) await new Promise((x) => setTimeout(x, 20));
    c2.disconnect();
    assert.match(kickPointsView(s2, true).error, /Connect Kick again/);
    assert.equal(r2.got.length, 0);
});
