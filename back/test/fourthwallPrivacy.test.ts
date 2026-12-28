// buyers' personal details must not reach the logs, the timer log labels or the activity feed.
// every "person" here is made up.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import axios from "axios";
import { FW_POLL_TIME } from "../src/config";
import { TimerUserSession, TimerEvent } from "../src/types";
import { connectFourthwall, buyerName, fieldNames } from "../src/platforms/fourthwall";

const EMAIL = "pat@example.com";
const address = { name: "Pat Example", address1: "1 Test Street", city: "Testville", zip: "00000", phone: "555-0100" };
const PRIVATE = [EMAIL, ...Object.values(address)];
const money = (value: number) => ({ total: { value, currency: "USD" } });
const at = () => new Date(Date.now() + 1000).toISOString();

const order = (id: string, username?: string) => ({
    id, username, email: EMAIL, status: "DELIVERED", createdAt: at(), message: "", amounts: money(20),
    billing: { address }, shipping: { address },
    offers: [{ id: "P1", name: "Shirt", variant: { quantity: 2 } }],
});
const donation = (id: string, username?: string) => ({ id, username, email: EMAIL, createdAt: at(), message: "", amounts: money(5) });
const member = (id: string, nickname?: string) => ({ id, nickname, email: EMAIL, createdAt: at() });

const realGet = axios.get, realLog = console.log, realInterval = global.setInterval, cwd = process.cwd();
let rows: { orders: any[], donations: any[], members: any[] };
let poll: () => Promise<void>;
let logged: string[] = [];

before(() => {
    process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), "fwprivacy-"))); // diag() writes to the working dir
    console.log = (...a: any[]) => { logged.push(a.map(String).join(" ")); };
    (global as any).setInterval = (fn: any, ms: number) => {
        if (ms === FW_POLL_TIME)
            poll = fn;
        return 0;
    };
    (axios as any).get = async (url: string, opts: any) => {
        const p = (opts && opts.params) || {};
        const list = (results: any[]) => ({ data: { results, total: results.length, totalPages: 1 } });
        if (url.endsWith("/order")) // the diagnostics read has no cursor
            return list(p["createdAt[gt]"] ? rows.orders.filter((o) => o.createdAt > p["createdAt[gt]"]) : [order("old", "old_buyer")]);
        if (url.endsWith("/donations"))
            return list(rows.donations);
        if (url.endsWith("/memberships/members"))
            return list(rows.members);
        return { data: { results: [], rows: [] } };
    };
});
after(() => {
    axios.get = realGet;
    console.log = realLog;
    global.setInterval = realInterval;
    process.chdir(cwd);
});

const settle = () => new Promise((r) => setTimeout(r, 50));

// connect against the fake shop, get past the baseline, then let one of each thing arrive
async function run(name?: string){
    logged = [];
    rows = { orders: [], donations: [donation("d0", "old")], members: [member("m0", "old")] };
    const session = {
        userId: 7001, name: "op", connections: { twitch: { channel: "chan" }, fourthwall: { username: "u", password: "p" } },
        rates: { fourthwall: { orderFlat: 30 } }, fwProductBonuses: { P1: 60 }, fwActivity: [],
    } as any as TimerUserSession;
    const events: TimerEvent[] = [];
    const conn = connectFourthwall(session, (e) => events.push(e));
    await settle();
    rows.orders = [order("o1", name)];
    rows.donations.unshift(donation("d1", name));
    rows.members.unshift(member("m1", name));
    await poll();
    conn.disconnect();
    await settle(); // the diagnostics file is written in the background
    return { session, events, file: fs.readFileSync("diagnostics.log", "utf8") };
}

test("connecting logs the payloads' field names and none of the buyer's details", async () => {
    const { file } = await run("pat_shop");
    for (const out of [logged.join("\n"), file]){
        assert.match(out, /order fields: .*email.*amounts\.total\.value.*billing\.address\.phone.*offers\[\]\.variant\.quantity/);
        assert.match(out, /donations fields: /);
        assert.match(out, /members fields: /);
        for (const secret of PRIVATE)
            assert.ok(!out.includes(secret), `logged "${secret}"`);
    }
});

for (const blank of [undefined, "", "  "])
    test(`a buyer whose name is ${JSON.stringify(blank)} is "someone", not their email`, async () => {
        const { session, events } = await run(blank);
        assert.deepEqual(events.map((e) => e.label), [
            "order $20 from someone", "order bonus from someone", "product bonus: Shirt x2",
            "donation $5 from someone", "membership from someone",
        ]);
        assert.deepEqual(session.fwActivity.map((e: any) => e.user.trim().toLowerCase()).slice(1), ["someone", "someone"]);
        assert.ok(!JSON.stringify([events, session.fwActivity, logged]).includes(EMAIL));
    });

test("a name is still shown, and what each event is worth doesn't depend on it", async () => {
    const named = await run("pat_shop"), blank = await run("");
    assert.deepEqual(named.events.map((e) => e.label), [
        "order $20 from pat_shop", "order bonus from pat_shop", "product bonus: Shirt x2",
        "donation $5 from pat_shop", "membership from pat_shop",
    ]);
    const worth = (es: TimerEvent[]) => es.map((e: any) => [e.kind, e.unit, e.usd, e.seconds, e.count]);
    assert.deepEqual(worth(blank.events), worth(named.events));
    assert.deepEqual(worth(named.events), [
        ["money", "order", 20, undefined, undefined], ["time", undefined, undefined, 30, undefined],
        ["time", undefined, undefined, 120, undefined], ["money", "donation", 5, undefined, undefined],
        ["member", "membership", undefined, undefined, 1],
    ]);
});

test("the helpers cope with odd input", () => {
    assert.equal(buyerName(null), "someone");
    assert.equal(buyerName("ann b"), "ann b");
    assert.deepEqual(fieldNames(undefined), []);
    assert.deepEqual(fieldNames({ a: 1, b: { c: "x" }, d: [], e: [{ f: 2 }], g: {} }), ["a", "b.c", "d[]", "e[].f", "g"]);
});
