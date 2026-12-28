import { normalizeTwitchSubs } from "./platforms/twitchSubs";
import { normalizeTwitchBot } from "./platforms/twitchBot";
import { normalizeSlophouse } from "./platforms/slophouse";
import { normalizeLocalVoices } from "./platforms/localVoices";
import { normalizeFwMessages } from "./platforms/fwMessages";
import { normalizeKickPoints } from "./platforms/kickPoints";

// per-platform connection config (what to watch). twitch channel defaults to the login name.
export function normalizeConnections(raw: any, name: string, slToken: string){
    const c = raw || {};
    const t = c.twitch || {};
    const s = c.streamlabs || {};
    const f = c.fourthwall || {};
    return {
        twitch: { channel: typeof t.channel === "string" && t.channel ? t.channel : (name || "") },
        streamlabs: { token: typeof s.token === "string" ? s.token : (slToken || "") },
        // fourthwall is polled (outbound, works on localhost). we store the api credentials to keep polling.
        fourthwall: {
            username: typeof f.username === "string" ? f.username : "",
            password: typeof f.password === "string" ? f.password : "",
        },
        // reading out the message a buyer leaves at checkout (see platforms/fwMessages.ts): the switch, and the
        // orders already dealt with
        fwMessages: normalizeFwMessages(c.fwMessages),
        // the broadcaster's own twitch app + the refresh token from their one-time authorize, used to poll
        // their live active-sub count and sub points (see platforms/twitchSubs.ts)
        twitchSubs: normalizeTwitchSubs(c.twitchSubs),
        // the account this app speaks and moderates as (see platforms/twitchBot.ts). its twitch app may be
        // left blank, in which case the sub-count connection's is used.
        twitchBot: normalizeTwitchBot(c.twitchBot),
        // hell's slophouse pushes the time its chat earns (see platforms/slophouse.ts): the key, the switch, and
        // which events it has already applied
        slophouse: normalizeSlophouse(c.slophouse),
        // local voices on the voice pc, for reading the schizo prize (see platforms/localVoices.ts)
        localvoices: normalizeLocalVoices(c.localvoices),
        // kick channel point rewards that add time (see platforms/kickPoints.ts): the streamer's kick app, which
        // rewards count, and which redemptions have already been added
        kickPoints: normalizeKickPoints(c.kickPoints),
    };
}
