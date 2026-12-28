import axios from "axios";
import crypto from "crypto";
import { TimerUserSession, TimerEvent } from "../types";
import { KICK_POINTS_POLL_TIME, KICK_POINTS_FAIL_BACKOFF_MS, KICK_POINTS_ALERT_AFTER, FW_HTTP_TIMEOUT, CHAT_CMD_MAX_TIME } from "../config";
import { emitSync, emitTerminal } from "../bus";
import { isStoppedAtZero } from "../timer";
import { dbUpdate } from "../db";
import { whSend } from "../notify";
import { diag } from "../diag";
import { kickLog } from "./kickLog";

// kick channel point rewards that add time: the streamer picks which of the channel's rewards count and what each
// is worth, and a redemption of one puts that time on the clock.
//
// POLLED, not pushed: kick only delivers events to a public webhook, and this app sits on a home network nobody
// outside can reach. its api does list a channel's redemptions, so we ask for them every few seconds instead.
//
// what makes that safe to repeat is the seen list: a redemption's id is remembered in the same database row as
// the end time, so the two are saved or lost together and a restart can neither add one twice nor forget one.
// anything redeemed while the timer was down (an update) is still listed afterwards and is added then.
//
// AUTHORIZING: kick has no device-code flow like the one twitch gives us, only a redirect. this app has no public
// address to be redirected to, so the redirect goes to localhost, where nothing answers: the streamer copies the
// address of that dead page and pastes it on the Connections tab. the code in it is worthless without the app's
// secret and the PKCE verifier, both of which stay here.
//
// docs: https://docs.kick.com/apis/channel-rewards
export const KICK_HOSTS = { api: "https://api.kick.com/public/v1", id: "https://id.kick.com" }; // tests point these at a fake
export const KICK_REDIRECT = "http://localhost/auth/callback";
const READ_SCOPE = "channel:rewards:read";
const WRITE_SCOPE = "channel:rewards:write"; // only used to accept redemptions
const ASK_SCOPES = `user:read ${READ_SCOPE} ${WRITE_SCOPE}`;
const AUTH_TTL = 30 * 60 * 1000;

const MAX_REWARDS = 50;  // kick's own limit per channel
const MAX_SEEN = 5000;
const MAX_PAGES = 50;    // per list, per poll
const ACCEPT_BATCH = 25; // kick's limit per request
const ACCEPT_TRIES = 5;
const ACCEPT_RETRY_MS = 60 * 1000;
// a normal poll stops at the first page with nothing new on it. every so often (and always on the first poll) it
// reads back this far regardless, in case one turned up out of order
const DEEP_EVERY_MS = 5 * 60 * 1000;
const DEEP_WINDOW_MS = 24 * 3600 * 1000;

// `since`: redemptions made before the reward was switched on here don't count, so turning it on can't dump a
// backlog the mods already dealt with onto the clock
export type KickRule = { id: string, title: string, seconds: number, since: number };
// a counted redemption: its id, when it was redeemed, and 1 if it must not be accepted on kick (see poll)
type Seen = [string, number, number];

export type KickPointsConfig = {
    clientId: string
    clientSecret: string
    refreshToken: string
    channelId: string
    channel: string
    enabled: boolean
    rewards: KickRule[]
    seen: Seen[]
    // everything redeemed up to here is settled. moves up as the oldest seen ids are dropped, so an id falling
    // off the list can't make its redemption look new again
    floor: number
};

type Redemption = { id: string, rewardId: string, at: number, status: string, userId: string };

const clean = (v: any, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "");
const ms = (v: any) => Math.max(0, Math.trunc(Number(v) || 0));
const idOf = (v: any) => (typeof v === "string" && /^[\w-]{1,64}$/.test(v) ? v : "");

export function normalizeKickPoints(raw: any): KickPointsConfig {
    const r = raw && typeof raw === "object" ? raw : {};
    const rewards: KickRule[] = [];
    for (const x of Array.isArray(r.rewards) ? r.rewards : []){
        const id = idOf(x && x.id);
        const seconds = Math.min(CHAT_CMD_MAX_TIME, Math.round(Number(x && x.seconds) || 0));
        if (!id || seconds < 1 || rewards.some((k) => k.id === id) || rewards.length >= MAX_REWARDS)
            continue;
        rewards.push({ id, title: clean(x.title, 100) || "channel points reward", seconds, since: ms(x.since) });
    }
    const seen: Seen[] = [];
    for (const x of Array.isArray(r.seen) ? r.seen : [])
        if (Array.isArray(x) && idOf(x[0]))
            seen.push([x[0], ms(x[1]), x[2] ? 1 : 0]);
    const out: KickPointsConfig = {
        clientId: clean(r.clientId, 200),
        clientSecret: clean(r.clientSecret, 400),
        refreshToken: clean(r.refreshToken, 4000),
        channelId: clean(r.channelId, 50),
        channel: clean(r.channel, 100),
        enabled: r.enabled !== false, // on by default: nothing is added until a reward is picked
        rewards,
        seen,
        floor: ms(r.floor),
    };
    trimSeen(out);
    return out;
}

function trimSeen(cfg: KickPointsConfig){
    if (cfg.seen.length <= MAX_SEEN)
        return;
    cfg.seen.sort((a, b) => a[1] - b[1]);
    const dropped = cfg.seen.splice(0, cfg.seen.length - MAX_SEEN);
    cfg.floor = Math.max(cfg.floor, dropped[dropped.length - 1][1]);
}

function cfgOf(session: TimerUserSession): KickPointsConfig {
    const c = session.connections || (session.connections = {});
    if (!c.kickPoints || !Array.isArray(c.kickPoints.seen) || !Array.isArray(c.kickPoints.rewards))
        c.kickPoints = normalizeKickPoints(c.kickPoints);
    return c.kickPoints;
}

export function kickPointsReady(session: TimerUserSession): boolean {
    const c = cfgOf(session);
    return !!(c.clientId && c.clientSecret && c.refreshToken);
}

// everything that isn't saved: the access token, an authorization in progress, and what the dashboard shows
type Runtime = {
    token: string
    tokenUntil: number
    refreshing?: Promise<string>
    auth?: { state: string, verifier: string, url: string, expiresAt: number }
    finishing: boolean
    clockOffset: number   // kick's clock minus ours. a VM's clock drifts, and `since` is compared to kick's times
    ok: boolean
    error: string
    lastOkAt: number
    list: { id: string, title: string, cost: number, enabled: boolean, skipsQueue: boolean }[]
    canManage: { [rewardId: string]: boolean }
    acceptTries: { [id: string]: number }
    acceptAfter: number
    acceptError: string
    names: { [userId: string]: string }
    skipped: Set<string>  // redemptions already logged as not counting, so each is only logged once
    last?: { by: string, title: string, seconds: number, at: number }
};
const runtimes: { [userId: number]: Runtime } = {};

function rtOf(session: TimerUserSession): Runtime {
    return runtimes[session.userId] || (runtimes[session.userId] = {
        token: "", tokenUntil: 0, finishing: false, clockOffset: 0, ok: false, error: "", lastOkAt: 0,
        list: [], canManage: {}, acceptTries: {}, acceptAfter: 0, acceptError: "", names: {}, skipped: new Set(),
    });
}

export function forgetKickPoints(userId: number){
    delete runtimes[userId];
}

const kickNow = (session: TimerUserSession) => Date.now() + rtOf(session).clockOffset;

export function describeError(err: any): string {
    const r = err && err.response;
    if (!r)
        return err && err.code === "ECONNABORTED" ? "Timed out reaching Kick."
            : err && (err.isAxiosError || err.code) ? `Couldn't reach Kick (${err.message || "network error"}).`
            : (err && err.message) || "Something went wrong talking to Kick.";
    const body = r.data || {};
    const msg = clean(body.message || body.error_description || body.error, 200);
    const tail = msg ? `: ${msg}` : "";
    if (r.status === 401 || r.status === 403)
        return `Kick refused the authorization (${r.status}${tail}). Connect Kick again below.`;
    if (r.status === 429)
        return "Kick says we're asking too often; slowing down.";
    return `Kick returned ${r.status}${tail}.`;
}

// ---------------------------------------------------------------------------
// talking to kick
// ---------------------------------------------------------------------------

async function postToken(body: any): Promise<any> {
    const res = await axios.post(`${KICK_HOSTS.id}/oauth/token`, new URLSearchParams(body).toString(), {
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        timeout: FW_HTTP_TIMEOUT,
    });
    const d = res.data || {};
    if (typeof d.access_token !== "string" || !d.access_token || typeof d.refresh_token !== "string" || !d.refresh_token)
        throw new Error("Kick didn't return a usable token.");
    return d;
}

function keepToken(session: TimerUserSession, d: any){
    const rt = rtOf(session);
    rt.token = d.access_token;
    // a missing or odd lifetime just means refreshing on the first 401 instead of ahead of time
    rt.tokenUntil = Date.now() + (Number(d.expires_in) > 0 ? Number(d.expires_in) : 3600) * 1000;
    cfgOf(session).refreshToken = d.refresh_token;
    // kick hands out a new refresh token every time, so write it down now rather than on the next db tick
    dbUpdate([session]).catch((err: any) => console.log("Saving the Kick token failed:", err && err.message));
}

// `bad` is a token kick just refused. one refresh at a time: two at once would spend the same refresh token twice
function accessToken(session: TimerUserSession, bad = ""): Promise<string> {
    const rt = rtOf(session);
    if (rt.token && rt.token !== bad && rt.tokenUntil > Date.now() + 60 * 1000)
        return Promise.resolve(rt.token);
    if (!rt.refreshing)
        rt.refreshing = (async () => {
            const cfg = cfgOf(session);
            const used = cfg.refreshToken;
            let d: any;
            try {
                d = await postToken({
                    grant_type: "refresh_token",
                    client_id: cfg.clientId,
                    client_secret: cfg.clientSecret,
                    refresh_token: used,
                });
            } catch (err: any) {
                const code = err && err.response && err.response.status;
                if (code === 400 || code === 401)
                    throw new Error("Kick no longer accepts the saved authorization. Connect Kick again below.");
                throw err;
            }
            if (cfgOf(session).refreshToken !== used) // disconnected or re-authorized while we were asking
                throw new Error("The Kick connection changed; trying again.");
            keepToken(session, d);
            return d.access_token as string;
        })().finally(() => { rt.refreshing = undefined; });
    return rt.refreshing;
}

async function kick(session: TimerUserSession, method: "GET" | "POST", path: string, body?: any): Promise<any> {
    const ask = (token: string) => axios.request({
        method,
        url: KICK_HOSTS.api + path,
        data: body,
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        timeout: FW_HTTP_TIMEOUT,
    });
    let token = await accessToken(session);
    let res;
    try {
        res = await ask(token);
    } catch (err: any) {
        if (!err || !err.response || err.response.status !== 401)
            throw err;
        token = await accessToken(session, token);
        res = await ask(token);
    }
    const date = Date.parse(String((res.headers && res.headers.date) || ""));
    if (Number.isFinite(date))
        rtOf(session).clockOffset = Math.abs(date - Date.now()) > 3000 ? date - Date.now() : 0; // the header is whole seconds
    return res.data || {};
}

export async function loadKickRewards(session: TimerUserSession){
    const body = await kick(session, "GET", "/channels/rewards");
    const rt = rtOf(session);
    rt.list = (Array.isArray(body.data) ? body.data : []).filter((r: any) => idOf(r && r.id)).map((r: any) => ({
        id: r.id,
        title: clean(r.title, 100),
        cost: ms(r.cost),
        enabled: r.is_enabled !== false && !r.is_paused,
        skipsQueue: !!r.should_redemptions_skip_request_queue,
    }));
    for (const rule of cfgOf(session).rewards){ // follow a rename
        const now = rt.list.find((r) => r.id === rule.id);
        if (now && now.title)
            rule.title = now.title;
    }
}

function newestFirst(rows: Redemption[]): boolean {
    return rows.length > 1 && rows[0].at > rows[rows.length - 1].at && rows.every((r, i) => !i || rows[i - 1].at >= r.at);
}

// one reward's redemptions in one state. kick doesn't document the order of the list, so stopping early is only
// done on pages that really are newest first; any other order is read to the end.
async function listRedemptions(session: TimerUserSession, rewardId: string, status: string, isKnown: (r: Redemption) => boolean, deepTo: number): Promise<{ rows: Redemption[], pages: number }> {
    const rows: Redemption[] = [];
    let cursor = "";
    for (let pages = 1; ; pages++){
        const q = new URLSearchParams({ reward_id: rewardId, status });
        if (cursor)
            q.set("cursor", cursor);
        const body = await kick(session, "GET", `/channels/rewards/redemptions?${q}`);
        const page: Redemption[] = [];
        for (const group of Array.isArray(body.data) ? body.data : []){
            const reward = (group && group.reward) || {};
            if (reward.id !== rewardId)
                continue;
            if (typeof reward.can_manage === "boolean")
                rtOf(session).canManage[rewardId] = reward.can_manage;
            for (const x of Array.isArray(group.redemptions) ? group.redemptions : []){
                const at = Date.parse(String(x && x.redeemed_at));
                if (!idOf(x && x.id) || !Number.isFinite(at))
                    throw new Error("Kick sent a redemption the timer couldn't read.");
                page.push({ id: x.id, rewardId, at, status: String(x.status), userId: String((x.redeemer && x.redeemer.user_id) || "") });
            }
        }
        rows.push(...page);
        const next = String((body.pagination && body.pagination.next_cursor) || "");
        if (!page.length || !next || next === cursor)
            return { rows, pages };
        if (newestFirst(page) && page.every(isKnown) && (!deepTo || page[page.length - 1].at <= deepTo))
            return { rows, pages };
        if (pages >= MAX_PAGES){
            diag(`KICKPOINTS ${session.name}: stopped after ${pages} pages of ${status} redemptions`);
            return { rows, pages };
        }
        cursor = next;
    }
}

// redemptions only carry a user id. a name is nice to have in the log, never a reason to hold up the time
async function lookUpNames(session: TimerUserSession, ids: string[]){
    const rt = rtOf(session);
    const missing = Array.from(new Set(ids)).filter((id) => /^\d+$/.test(id) && !rt.names[id]).slice(0, 50);
    if (!missing.length)
        return;
    if (Object.keys(rt.names).length > 5000)
        rt.names = {};
    try {
        const body = await kick(session, "GET", `/users?${missing.map((id) => `id=${id}`).join("&")}`);
        for (const u of Array.isArray(body.data) ? body.data : [])
            if (u && u.user_id && clean(u.name, 50))
                rt.names[String(u.user_id)] = clean(u.name, 50);
    } catch (err: any) {
        diag(`KICKPOINTS ${session.name}: name lookup failed: ${describeError(err)}`);
    }
}

async function acceptOnKick(session: TimerUserSession, rows: Redemption[]){
    const rt = rtOf(session);
    // kick only lets an app accept redemptions of rewards that same app created. can_manage says so up front.
    const todo = rows.filter((r) => rt.canManage[r.rewardId] !== false && (rt.acceptTries[r.id] || 0) < ACCEPT_TRIES);
    if (!todo.length || Date.now() < rt.acceptAfter)
        return;
    try {
        for (let i = 0; i < todo.length; i += ACCEPT_BATCH){
            const batch = todo.slice(i, i + ACCEPT_BATCH);
            const body = await kick(session, "POST", "/channels/rewards/redemptions/accept", { ids: batch.map((r) => r.id) });
            const failed = new Set<string>();
            for (const f of Array.isArray(body.data) ? body.data : []){
                const r = batch.find((x) => x.id === (f && f.id));
                if (!r)
                    continue;
                failed.add(r.id);
                kickLog(session, "accept refused by Kick", { id: r.id, reason: clean(f.reason, 50) });
                if (f.reason === "NOT_OWNED")
                    rt.canManage[r.rewardId] = false;
                else
                    rt.acceptTries[r.id] = (rt.acceptTries[r.id] || 0) + 1;
            }
            for (const r of batch)
                if (!failed.has(r.id))
                    kickLog(session, "accepted on Kick", { id: r.id });
        }
        rt.acceptError = "";
    } catch (err: any) {
        // the time is already on the clock; the redemption just stays in kick's queue until this works
        rt.acceptAfter = Date.now() + ACCEPT_RETRY_MS;
        rt.acceptError = `The time was added, but accepting it on Kick failed. ${describeError(err)}`;
        kickLog(session, "accept failed", { ids: todo.map((r) => r.id), error: describeError(err) });
    }
}

// one pass: read, add what's new, accept. returns how many list pages it took. `apply` is the central event handler;
// `live` turns false when the connection is torn down mid-pass.
export async function pollKickPoints(session: TimerUserSession, apply: (s: TimerUserSession, e: TimerEvent) => void, deep: boolean, live = () => true): Promise<number> {
    const cfg = cfgOf(session);
    const rt = rtOf(session);
    const seen = new Map(cfg.seen.map((s) => [s[0], s] as [string, Seen]));
    const settledBy = (rule: KickRule) => Math.max(rule.since, cfg.floor);
    let pages = 0;
    const fresh = new Map<string, Redemption>();
    const pending: Redemption[] = [];
    for (const rule of cfg.rewards.slice()){
        const isKnown = (r: Redemption) => seen.has(r.id) || r.at <= settledBy(rule);
        const deepTo = deep ? Math.max(settledBy(rule), kickNow(session) - DEEP_WINDOW_MS) : 0;
        // pending first: one accepted by a mod between the two reads then shows up in both rather than in neither.
        // rejected ones are never read: the points were refunded, so they add nothing (and nothing already added
        // is ever taken back off the clock)
        for (const status of ["pending", "accepted"]){
            const got = await listRedemptions(session, rule.id, status, isKnown, deepTo);
            pages += got.pages;
            for (const r of got.rows){
                if (r.status !== status)
                    continue;
                if (status === "pending")
                    pending.push(r);
                if (!isKnown(r))
                    fresh.set(r.id, r);
                else if (!seen.has(r.id) && !rt.skipped.has(r.id) && r.at > settledBy(rule) - DEEP_WINDOW_MS){
                    // the "I redeemed it and nothing happened" case. only the last day's worth, not all of history
                    rt.skipped.add(r.id);
                    kickLog(session, "not counted", { id: r.id, reward: rule.title, kickUserId: r.userId, redeemedAt: new Date(r.at).toISOString(),
                        status: r.status, why: `redeemed before ${new Date(settledBy(rule)).toISOString()}, when this reward was switched on here` });
                }
            }
        }
    }
    const order = Array.from(fresh.values()).sort((a, b) => a.at - b.at);
    if (order.length)
        await lookUpNames(session, order.map((r) => r.userId));

    for (const r of order){
        // the settings may have changed while we were waiting on kick
        const rule = cfg.rewards.find((x) => x.id === r.rewardId);
        if (!live() || session.loggedOut || !cfg.enabled)
            return pages;
        if (!rule || r.at <= settledBy(rule))
            continue;
        // a timer stopped at zero takes no time, so that redemption is left in kick's queue for a mod to refund
        const mark: Seen = [r.id, r.at, isStoppedAtZero(session) ? 1 : 0];
        // before applying: the handler contains its own failures, and one that fails must not be tried again
        cfg.seen.push(mark);
        seen.set(r.id, mark);
        const by = rt.names[r.userId] || "";
        const before = Math.max(session.endTime, Date.now());
        // contribution:false = plain time, like hell's slophouse. a reward says exactly what it adds, and points are
        // free: a bonfire sale mustn't multiply it, and it mustn't spend a double time prize or roll for a drop
        apply(session, {
            platform: "kick",
            kind: "time",
            seconds: rule.seconds,
            from: by,
            contribution: false,
            label: `channel points: ${rule.title}${by ? ` from ${by}` : ""}`,
        });
        const added = Math.round((session.endTime - before) / 1000);
        kickLog(session, added > 0 ? "time added" : "no time added", {
            id: r.id,
            reward: rule.title,
            rewardId: rule.id,
            by,
            kickUserId: r.userId,
            redeemedAt: new Date(r.at).toISOString(),
            secondsAfterRedeeming: Math.round((kickNow(session) - r.at) / 1000),
            // kick doesn't say who accepted one, only that it's accepted
            how: r.status === "pending" ? "waiting in Kick's request queue" : "already accepted on Kick (by a mod, or the reward skips the queue)",
            rewardSeconds: rule.seconds,
            addedSeconds: Math.max(0, added),
            ...(added >= rule.seconds ? {} : { why: mark[2] ? "the timer is stopped at zero" : session.capSeconds > 0 ? "the timer is at its cap" : "the timer didn't take it; see the terminal" }),
            timerBefore: new Date(before).toISOString(),
            timerAfter: new Date(session.endTime).toISOString(),
        });
        if (!mark[2])
            rt.last = { by, title: rule.title, seconds: rule.seconds, at: Date.now() };
    }
    trimSeen(cfg);
    // counted ones still waiting on kick, including any a previous pass couldn't accept
    await acceptOnKick(session, pending.filter((r) => {
        const s = seen.get(r.id);
        return !!s && !s[2];
    }));
    return pages;
}

export function connectKickPoints(session: TimerUserSession, apply: (s: TimerUserSession, e: TimerEvent) => void){
    let stopped = false;
    let timer: any;
    let failures = 0;
    let alerted = false;
    let listed = false;
    let deepAt = 0;
    const rt = rtOf(session);

    async function tick(){
        let wait = KICK_POINTS_POLL_TIME;
        const wasOk = rt.ok;
        const lastBefore = rt.last;
        const acceptBefore = rt.acceptError;
        try {
            const cfg = cfgOf(session);
            let asked = false;
            if (!listed){
                await loadKickRewards(session);
                listed = asked = true;
            }
            if (cfg.enabled && cfg.rewards.length && !stopped){
                const deep = Date.now() >= deepAt;
                const pages = await pollKickPoints(session, apply, deep, () => !stopped);
                if (deep)
                    deepAt = Date.now() + DEEP_EVERY_MS;
                asked = true;
                wait = Math.max(wait, pages * 1000); // a long list is read less often
            }
            if (stopped)
                return;
            if (asked){
                if (!wasOk)
                    kickLog(session, "connected", { channel: cfg.channel, on: cfg.enabled, rewards: cfg.rewards.map((r) => `${r.title}: ${r.seconds}s`) });
                rt.ok = true;
                rt.error = "";
                rt.lastOkAt = Date.now();
                failures = 0;
                if (alerted){
                    alerted = false;
                    whSend(`**Kick channel points recovered** for ${session.name}.`);
                }
            }
        } catch (err: any) {
            if (stopped)
                return;
            rt.ok = false;
            rt.error = describeError(err);
            failures++;
            wait = KICK_POINTS_FAIL_BACKOFF_MS[Math.min(failures, KICK_POINTS_FAIL_BACKOFF_MS.length) - 1];
            const after = Number(err && err.response && err.response.headers && err.response.headers["retry-after"]);
            if (after > 0)
                wait = Math.min(Math.max(wait, after * 1000), 3600 * 1000);
            kickLog(session, "couldn't check Kick", { error: rt.error, inARow: failures, nextTrySeconds: Math.round(wait / 1000) });
            if (!alerted && failures >= KICK_POINTS_ALERT_AFTER){
                alerted = true;
                emitTerminal(session.userId, `Kick channel points stopped working: ${rt.error}`);
                whSend(`**Kick channel points stopped working** for ${session.name}: ${rt.error} Redemptions made meanwhile are added once it's back.`);
            }
        }
        if (rt.ok !== wasOk || !rt.ok || rt.last !== lastBefore || rt.acceptError !== acceptBefore)
            emitSync(session.userId);
        timer = setTimeout(tick, wait);
    }
    tick();

    return {
        disconnect(){
            stopped = true;
            clearTimeout(timer);
            rt.ok = false;
        }
    };
}

// ---------------------------------------------------------------------------
// the connections tab
// ---------------------------------------------------------------------------

export function startKickAuth(session: TimerUserSession){
    const cfg = cfgOf(session);
    if (!cfg.clientId || !cfg.clientSecret)
        throw new Error("Save the Client ID and Secret first.");
    const verifier = crypto.randomBytes(48).toString("base64url");
    const state = crypto.randomBytes(24).toString("base64url");
    const q = new URLSearchParams({
        response_type: "code",
        client_id: cfg.clientId,
        redirect_uri: KICK_REDIRECT,
        scope: ASK_SCOPES,
        code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
        state,
    });
    rtOf(session).auth = { state, verifier, url: `${KICK_HOSTS.id}/oauth/authorize?${q}`, expiresAt: Date.now() + AUTH_TTL };
}

// the address kick sent the browser to, pasted back
export async function finishKickAuth(session: TimerUserSession, pasted: string){
    const rt = rtOf(session);
    const cfg = cfgOf(session);
    const auth = rt.auth;
    if (!auth || Date.now() > auth.expiresAt){
        rt.auth = undefined;
        throw new Error("That sign-in has expired. Press Connect Kick to start again.");
    }
    let q: URLSearchParams;
    try {
        q = new URL(pasted.trim()).searchParams;
    } catch {
        throw new Error("Paste the whole address from the address bar; it starts with http://localhost/auth/callback.");
    }
    if (q.get("error"))
        throw new Error(`Kick didn't approve it (${clean(q.get("error"), 100)}). Press Connect Kick to try again.`);
    const code = q.get("code");
    if (!code)
        throw new Error("That address has no code in it. Copy it from the page Kick sends you to after you approve.");
    if (q.get("state") !== auth.state)
        throw new Error("That address is from an earlier sign-in. Press Connect Kick and use the new one.");
    rt.auth = undefined; // the code only works once
    const d = await postToken({
        grant_type: "authorization_code",
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        redirect_uri: KICK_REDIRECT,
        code_verifier: auth.verifier,
        code,
    });
    const scopes = String(d.scope || "").split(/[\s,]+/);
    if (d.scope && !scopes.includes(READ_SCOPE) && !scopes.includes(WRITE_SCOPE))
        throw new Error("Kick didn't grant access to channel rewards. Press Connect Kick and leave every permission ticked.");
    // a token's own user is its channel. shown on the tab, so signing in on the wrong account is obvious
    const me = await axios.get(`${KICK_HOSTS.api}/users`, { headers: { Authorization: `Bearer ${d.access_token}` }, timeout: FW_HTTP_TIMEOUT });
    const user = (me.data && Array.isArray(me.data.data) && me.data.data[0]) || {};
    const channelId = String(user.user_id || "");
    if (!channelId)
        throw new Error("Kick didn't say which channel that sign-in is for.");
    if (cfg.channelId && cfg.channelId !== channelId)
        cfg.rewards = []; // another channel's rewards mean nothing here
    // coming back from a disconnect starts fresh; renewing a dead sign-in still adds what was missed meanwhile
    if (!cfg.refreshToken)
        restartRules(session);
    cfg.channelId = channelId;
    cfg.channel = clean(user.name, 100);
    rt.list = [];
    rt.canManage = {};
    rt.error = "";
    keepToken(session, d);
}

function restartRules(session: TimerUserSession){
    const now = kickNow(session);
    for (const rule of cfgOf(session).rewards)
        rule.since = now;
}

// everything the tab can ask for. `reconnect` tears down the poller and starts a new one if there's still a
// connection to poll.
export async function setKickPoints(session: TimerUserSession, config: any, reconnect: () => void){
    const cfg = cfgOf(session);
    const rt = rtOf(session);
    try {
        if (config.disconnect){
            // the seen list stays, so connecting again can't add anything twice
            cfg.clientId = cfg.clientSecret = cfg.refreshToken = "";
            rt.token = rt.error = rt.acceptError = "";
            rt.auth = undefined;
            rt.list = [];
            kickLog(session, "disconnected by hand");
            reconnect();
        } else if (typeof config.clientId === "string"){
            const clientId = clean(config.clientId, 200);
            const clientSecret = clean(config.clientSecret, 400);
            if (!clientId || !clientSecret)
                throw new Error("Kick needs both the Client ID and the Client Secret.");
            if (clientId !== cfg.clientId || clientSecret !== cfg.clientSecret)
                cfg.refreshToken = ""; // it belongs to the old app
            cfg.clientId = clientId;
            cfg.clientSecret = clientSecret;
            rt.token = rt.error = "";
            startKickAuth(session);
            reconnect();
        } else if (config.authorize){
            rt.error = "";
            startKickAuth(session);
        } else if (typeof config.callback === "string"){
            if (rt.finishing)
                return;
            rt.finishing = true;
            try {
                await finishKickAuth(session, config.callback);
            } finally {
                rt.finishing = false;
            }
            reconnect();
        } else if (typeof config.enabled === "boolean"){
            if (config.enabled && !cfg.enabled)
                restartRules(session); // what was redeemed while it was off doesn't count
            cfg.enabled = config.enabled;
            kickLog(session, config.enabled ? "switched on" : "switched off");
        } else if (config.reward && typeof config.reward === "object"){
            const id = idOf(config.reward.id);
            const seconds = Math.min(CHAT_CMD_MAX_TIME, Math.round(Number(config.reward.seconds) || 0));
            const at = cfg.rewards.findIndex((r) => r.id === id);
            if (seconds < 1){
                if (at >= 0)
                    kickLog(session, "reward switched off", { reward: cfg.rewards.splice(at, 1)[0].title, rewardId: id });
            } else if (at >= 0){
                kickLog(session, "reward time changed", { reward: cfg.rewards[at].title, rewardId: id, from: cfg.rewards[at].seconds, to: seconds });
                cfg.rewards[at].seconds = seconds;
            } else {
                const known = rt.list.find((r) => r.id === id);
                if (known && cfg.rewards.length < MAX_REWARDS){
                    cfg.rewards.push({ id, title: known.title || "channel points reward", seconds, since: kickNow(session) });
                    kickLog(session, "reward switched on", { reward: known.title, rewardId: id, seconds });
                }
            }
        } else if (config.refresh && kickPointsReady(session)){
            await loadKickRewards(session);
        }
    } catch (err: any) {
        rt.error = describeError(err);
    }
    emitSync(session.userId);
}

// what the dashboard is told. never the secret or a token; the sign-in address goes to the settings page alone.
export function kickPointsView(session: TimerUserSession, settingsPage: boolean){
    const cfg = cfgOf(session);
    const rt = rtOf(session);
    const auth = rt.auth && rt.auth.expiresAt > Date.now() ? rt.auth : undefined;
    return {
        hasApp: !!(cfg.clientId && cfg.clientSecret),
        authorized: kickPointsReady(session),
        channel: cfg.channel,
        enabled: cfg.enabled,
        ok: rt.ok,
        error: rt.error,
        acceptError: rt.acceptError,
        lastOkAt: rt.lastOkAt,
        last: rt.last || null,
        redirect: KICK_REDIRECT,
        authUrl: settingsPage && auth ? auth.url : "",
        list: rt.list.map((r) => ({ ...r, canAccept: rt.canManage[r.id] !== false })),
        rewards: cfg.rewards.map(({ id, title, seconds }) => ({ id, title, seconds })),
    };
}
