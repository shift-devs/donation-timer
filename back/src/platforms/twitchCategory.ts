import axios from "axios";
import { TimerUserSession } from "../types";
import { FW_HTTP_TIMEOUT, TWITCH_CATEGORY_POLL_TIME, TWITCH_CATEGORY_SETTLE_MS } from "../config";
import { emitSync } from "../bus";
import { diag } from "../diag";
import { noteCategory } from "../boxCategories";
import { freshAccessToken, twitchSubsReady, describeError, TWITCH_HOSTS } from "./twitchSubs";

// which category the streamer is in, for the box profiles that follow it (boxCategories.ts). read-only, on the
// authorization the active sub count already has: neither the channel.update event nor these two helix calls
// needs a scope, so nobody has to re-authorize.
//
// a change arrives at once over the channel points socket (twitchPoints.ts subscribes channel.update on it).
// eventsub never replays what it missed, so the category is also read outright: at startup, whenever that
// subscription is made, and once a minute in case the socket is down.

const tokens = new WeakMap<TimerUserSession, string>();
const lastEvent = new WeakMap<TimerUserSession, number>();

async function helix(session: TimerUserSession, path: string, params: any): Promise<any[]> {
    const read = async () => {
        let token = tokens.get(session);
        if (!token)
            tokens.set(session, token = await freshAccessToken(session));
        const res = await axios.get(`${TWITCH_HOSTS.helix}${path}`, {
            headers: { Authorization: `Bearer ${token}`, "Client-Id": session.connections.twitchSubs.clientId },
            params,
            timeout: FW_HTTP_TIMEOUT,
            paramsSerializer: (p: any) => new URLSearchParams(p).toString(),
        });
        return res.data && Array.isArray(res.data.data) ? res.data.data : [];
    };
    try {
        return await read();
    } catch (err: any) {
        // access tokens die every few hours; mint one and try again
        if (!err || !err.response || err.response.status !== 401)
            throw err;
        tokens.delete(session);
        return read();
    }
}

// channel.update: sent for a new title too, which noteCategory ignores since the category is the same
export function categoryEvent(session: TimerUserSession, ev: any){
    lastEvent.set(session, Date.now());
    noteCategory(session, ev && ev.category_id, ev && ev.category_name);
}

export async function readCategory(session: TimerUserSession, still: () => boolean = () => true){
    let error = "";
    try {
        const rows = await helix(session, "/channels", { broadcaster_id: session.connections.twitchSubs.broadcasterId });
        if (!still())
            return;
        // helix can lag behind the event that just told us, and acting on that would switch back and forth
        if (rows[0] && Date.now() - (lastEvent.get(session) || 0) > TWITCH_CATEGORY_SETTLE_MS)
            noteCategory(session, rows[0].game_id, rows[0].game_name);
    } catch (err: any) {
        if (!still())
            return;
        error = describeError(err);
    }
    if ((session.twitchCategoryError || "") !== error){
        if (error)
            diag(`TWITCHCATEGORY ${session.name}: ${error}`);
        session.twitchCategoryError = error;
        emitSync(session.userId);
    }
}

// the dashboard's category search
export async function searchCategories(session: TimerUserSession, query: any): Promise<{ id: string, name: string }[]> {
    const q = String(query || "").trim().slice(0, 100);
    if (!q)
        return [];
    if (!twitchSubsReady(session))
        throw new Error("Authorize \"Twitch active subs\" on the Connections tab first.");
    const rows = await helix(session, "/search/categories", { query: q, first: 20 });
    return rows.map((r: any) => ({ id: String(r.id || ""), name: String(r.name || "") })).filter((r) => r.id && r.name);
}

export function connectTwitchCategory(session: TimerUserSession){
    let stopped = false;
    tokens.delete(session); // it may be a different authorization from last time
    lastEvent.delete(session);
    const read = () => readCategory(session, () => !stopped);
    void read();
    const timer = setInterval(read, TWITCH_CATEGORY_POLL_TIME);
    return {
        check: read,
        disconnect(){
            stopped = true;
            clearInterval(timer);
            session.twitchCategoryError = "";
        },
    };
}
