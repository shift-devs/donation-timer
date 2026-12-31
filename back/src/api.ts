import url from "url";
import http from "http";
import axios, { AxiosResponse } from "axios";
import WebSocket from "ws";
import { WSS_PORT, WS_FORCE_SYNC_TIME, WS_HB_TIME, WS_MSG_BURST, WS_MSG_RATE, CLIENT_ID, ALLOWED_USERS } from "./config";
import { TimerWebSocket } from "./types";
import { bus, emitSync, emitFwAlert, emitTerminal, reportError } from "./bus";
import { usersModel, dbCreate, USER_TABLE } from "./db";
import { DEFAULT_RATES, normalizeRates } from "./rates";
import { normalizeTimerEvents, normalizeEventLayers } from "./timerEvents";
import { mergeTextBoxes, findTextBox, setTextBoxText } from "./textBoxes";
import { normalizeRaffle, raffleView, pushRaffle, startRaffle, drawRaffle, stopRaffle } from "./raffle";
import { normalizeBoxBoard, boxBoardView, resetBoxBoard, runBoxBoardCommand } from "./boxBoard";
import { normalizeChatPermissions, mergeChatPermissions } from "./chatPermissions";
import { normalizeFiresale, firesaleView, startFiresale, stopFiresale, declareFiresaleWinner, endRun, pushFiresale, runFiresaleCommand } from "./firesale";
import { updateGiveawayWin, deleteGiveawayWin } from "./giveaways";
import { pickBoxProfile, setBoxCategories, normalizeBoxCategories } from "./boxCategories";
import { searchCategories } from "./platforms/twitchCategory";
import { BoxKind, expireMichelinOpens } from "./mysterybox";
import { normalizeMichelinBox, boxGame, michelinLive, gameOpenView, michelinPending } from "./michelin";
import { normalizeMysteryBox, normalizeWonderBox, normalizeBoxes, mysteryBoxView, pushMysteryBox, grantMysteryBox, grantRaygun, grantThundergun, grantFirstAid, grantFuckYouGun, grantIceStaff, grantMonkeyBomb, grantDoubleTime, grantShield, renameOwner, clearGiftProgress, testMysteryBox, endMysteryBox, stopJukebox, stopSchizo } from "./mysterybox";
import { testTimerEvent, firePlatformTriggers } from "./scheduler";
import { sessions, getUserSession, loginUser, logoutUser, connectTwitchFor, connectStreamlabsFor, connectFourthwallFor, connectTwitchSubsFor, connectKickPointsFor } from "./session";
import { readKickLog } from "./platforms/kickLog";
import { setKickPoints, kickPointsReady, kickPointsView } from "./platforms/kickPoints";
import { normalizeFwProductBonuses, normalizeFwProductSounds, normalizeFwProductAlerts, normalizeFwProductBanners, normalizeFwProductShadows, normalizeFwProductNames, displayNameFor, alertsEnabledFor, fetchFourthwallProducts, pushFwActivity, describeError as describeFwError } from "./platforms/fourthwall";
import { normalizeWidgetSettings, patchDayClock } from "./widgetSettings";
import { normalizeTwitchSubs, twitchSubsReady, startTwitchSubsDeviceAuth, runTwitchSubsDeviceAuth, describeError as describeTwitchSubsError } from "./platforms/twitchSubs";
import { normalizeTwitchBot, twitchBotReady, appFor, startTwitchBotDeviceAuth, runTwitchBotDeviceAuth, testTwitchBot, forgetTwitchBot, describeError as describeTwitchBotError } from "./platforms/twitchBot";
import { setEndTime, isStoppedAtZero, timerPauseView, resumeTimer, timeBoostView, endTimeBoost } from "./timer";
import { quickReviveView, startQuickRevive, endQuickRevive } from "./quickRevive";
import { normalizeDrops, dropView, startDrop, runDropCommand, clearDropQueue } from "./drops";
import { logTimerEvent, sendLogPage } from "./log";
import { handle } from "./events";
import { runCommandLine } from "./runCommand";
import { startSlophouseFeed } from "./platforms/slophouseFeed";
import { normalizeLocalVoices, parseLocalVoicesLink, localVoicesStatus, checkLocalVoices, schizoByLocalVoices, speakSchizoLocal, startLocalVoicesChecks, resetLocalVoices, pairLocalVoices } from "./platforms/localVoices";
import { fwMessagesView, setFwMessages, testFwMessage } from "./platforms/fwMessages";
import { handleSlophouseHttp, normalizeSlophouse, newSlophouseSecret, slophouseStatus } from "./platforms/slophouse";

let wss: WebSocket.Server;

function wsCloseError(ws: TimerWebSocket, reason: string){
    // the socket may already be closing/broken (heartbeat timeout races the close) — never let that throw
    try {
        if (ws.readyState === WebSocket.OPEN)
            ws.send(
                JSON.stringify({
                    success: false,
                    error: reason,
                })
            );
        ws.close();
    } catch (err) {
        console.log("Failed to close a client socket cleanly:", err);
    }
}

// which sync fields each browser-source page actually reads. everything omitted is dashboard config a source has
// no use for — the rates, the six per-product maps, the timer events, the connection/authorization state — and
// a /subcount source was being handed all of it twice a second to render one integer.
// each page's ENTRY MUST INCLUDE THE KEY IT GATES ON: the pages branch on `"subCounts" in response` and friends,
// so dropping the gate key doesn't degrade a source, it silences it. syncFieldsCoverPageGates() in the tests
// pins that down. an unlisted page (the dashboard, or a socket with no page at all) gets the whole payload.
// timeBoost rides the core for a different reason: it changes what a contribution is worth, which is worth
// SAYING on stream — the /mysterybox source puts a banner up for as long as one lasts.
// timerPause rides the core rather than a per-page list because EVERY surface that draws the countdown has to
// know about it: a source only hears a new endTime every few seconds, so without this it would tick down from
// the last one it heard and then jump back when the next sync arrives. it's null the rest of the time.
const SYNC_CORE = ["success", "endTime", "timerPause", "timeBoost"]; // endTime: the widget counts off it, the activity feed uses it as "ready"
export const PAGE_SYNC_FIELDS: { [page: string]: string[] } = {
    widget: ["widgetSettings"],
    subcount: ["widgetSettings", "activeSubs", "subCounts"],
    subprogress: ["widgetSettings", "subCounts"],
    fwprogress: ["widgetSettings", "fwUnitsSold"],
    fwalert: ["widgetSettings"],
    fwactivity: [],  // its rows arrive as targeted fwActivity/fwActivityEntry pushes, not on the sync
    events: [],      // likewise for playEvent
    // one text box per source, the one its ?box= names — a source has no use for the other 49, and the words a
    // mod put on one overlay have no business being pushed to every other overlay twice a second
    text: ["textBox"],
    dayclock: ["dayClock"],
    // the whole run in one field (phase, entrants, winner) plus the look. targeted firesale pushes keep it
    // live between syncs — a 5s force sync would have names turning up long after the chatter typed !enter.
    firesale: ["firesale"],
    // the raffle, same arrangement — it draws on the firesale's overlay
    raffle: ["raffle"],
    // the reel, who is opening it and the prize art, in one field — same arrangement as the firesale above,
    // and kept live between syncs by targeted mysterybox pushes
    // …plus the quick revive challenge, which runs on that same source and is kept live the same way
    mysterybox: ["mysterybox", "quickRevive"],
    // the top N and the look, already cut down to what's on screen. small enough to ride every sync, so a
    // purchase reaches it with the emitSync the credit sends
    boxboard: ["boxBoard"],
};

export function projectSync(page: string | undefined, full: any): any {
    const fields = page ? PAGE_SYNC_FIELDS[page] : undefined;
    if (!fields)
        return full;
    const out: any = {};
    for (const k of SYNC_CORE.concat(fields))
        out[k] = full[k];
    return out;
}

function wsSync(ws: TimerWebSocket) {
    if (!ws.isReady)
        return;
    if (ws.readyState !== WebSocket.OPEN)
        return;
    const curSession = getUserSession(ws.userId);
    ws.send(
        JSON.stringify(projectSync(ws.page, {
            success: true,
            endTime: curSession.endTime,
            slStatus: curSession.slStatus,
            twitchStatus: curSession.twitchStatus,
            fourthwallStatus: curSession.fourthwallStatus,
            twitchSubsStatus: !!curSession.twitchSubsStatus,
            capSeconds: curSession.capSeconds,
            stopAtZero: !!curSession.stopAtZero,
            anon: curSession.ignoreAnon,
            rates: curSession.rates,
            // last genuine event per platform (ms) — lets the ui prove data is flowing, esp. youtube/kick which only relay
            lastEventAt: curSession.lastEventAt || {},
            timerEvents: curSession.timerEvents || [],
            eventLayers: curSession.eventLayers || [],
            textBoxes: curSession.textBoxes || [],
            // per-socket, not per-user: the single box this client's ?box= resolves to (null for the dashboard,
            // which reads the whole list above). the projection hands this to /text sources and nothing else.
            textBox: ws.box ? findTextBox(curSession, ws.box) : null,
            // the giveaway currently on screen (idle when there isn't one). carried on the sync so a source
            // that connects mid-firesale, or reconnects after a blip, picks the run straight back up.
            firesale: firesaleView(curSession),
            firesaleSettings: curSession.firesaleSettings || {},
            raffle: raffleView(curSession),
            raffleSettings: curSession.raffleSettings || {},
            // the box leaderboard as the source draws it, plus the config and every buyer for the dashboard tab
            boxBoard: boxBoardView(curSession),
            boxBoardSettings: curSession.boxBoardSettings || {},
            boxBoardTally: curSession.boxBoard || {},
            // the permissions tab: which ! commands mods may run in chat
            chatPermissions: normalizeChatPermissions(curSession.chatPermissions),
            // the box being opened right now (idle when there isn't one), so a source that connects mid-spin
            // picks the reel straight back up
            mysterybox: mysteryBoxView(curSession),
            mysteryBoxSettings: curSession.mysteryBoxSettings || {},
            wonderBoxSettings: curSession.wonderBoxSettings || {},
            // box profiles that follow the twitch category: the links, the category now and who switched last
            boxCategories: { ...normalizeBoxCategories(curSession.boxCategories), ready: twitchSubsReady(curSession), error: curSession.twitchCategoryError || "" },
            // the michelin box tab: its settings, whether it's on right now and what the game last said, and the
            // boxes on their way to the kitchen
            michelinBoxSettings: curSession.michelinBoxSettings || {},
            michelin: { live: michelinLive(curSession), playing: boxGame(curSession), game: gameOpenView(curSession), pending: michelinPending(curSession) },
            // the quick revive challenge on that source (idle when there isn't one)
            quickRevive: quickReviveView(curSession),
            // the ledgers, for the dashboard tab's lists of who is holding what
            mysteryBoxes: curSession.mysteryBoxes || {},
            wonderBoxes: curSession.wonderBoxes || {},
            michelinBoxes: curSession.michelinBoxes || {},
            rayguns: curSession.rayguns || {},
            thunderguns: curSession.thunderguns || {},
            firstAid: curSession.firstAid || {},
            fuckYouGuns: curSession.fuckYouGuns || {},
            iceStaffs: curSession.iceStaffs || {},
            monkeyBombs: curSession.monkeyBombs || {},
            // the Giveaways tab: every giveaway prize won, for the client to ship
            giveawayWinners: curSession.giveawayWinners || [],
            doubleTime: curSession.doubleTime || {},
            shields: curSession.shields || {},
            giftSubProgress: curSession.giftSubProgress || {},
            // the drops tab: its config, and where this hour stands (dashboard only — the floor is in here)
            dropSettings: curSession.dropSettings || {},
            drops: dropView(curSession),
            // non-null only while a prize is holding the countdown still; carries the remaining time to freeze on
            timerPause: timerPauseView(curSession),
            // non-null only while a prize has every contribution granting multiplied time
            timeBoost: timeBoostView(curSession),
            connections: {
                twitch: { channel: curSession.connections.twitch.channel, error: curSession.twitchError || "" },
                streamlabs: { hasToken: !!curSession.connections.streamlabs.token, error: curSession.slError || "" },
                fourthwall: {
                    configured: !!(curSession.connections.fourthwall && curSession.connections.fourthwall.username),
                    error: curSession.fourthwallError || "",
                    lastOkAt: curSession.fourthwallLastOkAt || 0 // last successful credential-verifying poll
                },
                // reading out checkout messages: the switch and how it's going
                fwMessages: fwMessagesView(curSession),
                // the account the app speaks and moderates as. the tokens never leave the server; the ui
                // needs only whether it's authorized, who as, and whether it's still mid-authorize.
                twitchBot: {
                    hasApp: !!appFor(curSession).clientId,
                    // true when the bot's twitch app is the sub-count connection's rather than its own
                    sharedApp: appFor(curSession).shared,
                    authorized: twitchBotReady(curSession),
                    login: (curSession.connections.twitchBot && curSession.connections.twitchBot.botLogin) || "",
                    error: curSession.twitchBotError || "",
                    pending: curSession.twitchBotPending ? {
                        userCode: curSession.twitchBotPending.userCode,
                        verificationUri: curSession.twitchBotPending.verificationUri,
                        expiresAt: curSession.twitchBotPending.expiresAt
                    } : null
                },
                // hell's slophouse pushes game time in (platforms/slophouse.ts). the key goes to the dashboard
                // alone — it has to be copied into the game from there — never to a browser source.
                slophouse: {
                    enabled: !!(curSession.connections.slophouse && curSession.connections.slophouse.enabled),
                    hasKey: !!(curSession.connections.slophouse && curSession.connections.slophouse.secret),
                    key: ws.page === "settings" && curSession.connections.slophouse ? curSession.connections.slophouse.secret : "",
                    ...slophouseStatus(curSession),
                },
                // local voices for the schizo prize: the address it's at and whether it's in use, never the key
                localvoices: {
                    url: normalizeLocalVoices(curSession.connections.localvoices).url,
                    schizo: normalizeLocalVoices(curSession.connections.localvoices).schizo,
                    active: schizoByLocalVoices(curSession),
                    ...localVoicesStatus(curSession),
                },
                // kick channel point rewards that add time (platforms/kickPoints.ts)
                kickPoints: kickPointsView(curSession, ws.page === "settings"),
                twitchSubs: {
                    // credentials pasted, but the one-time authorize may still be outstanding — the ui needs
                    // to tell those two states apart to know which step to show
                    hasApp: !!(curSession.connections.twitchSubs && curSession.connections.twitchSubs.clientId
                        && curSession.connections.twitchSubs.clientSecret),
                    authorized: twitchSubsReady(curSession),
                    error: curSession.twitchSubsError || "",
                    lastOkAt: curSession.twitchSubsLastOkAt || 0,
                    login: curSession.twitchSubsLogin || "",
                    // channel points redemptions, heard on the same authorization (platforms/twitchPoints.ts)
                    pointsOk: !!curSession.twitchPointsStatus,
                    pointsError: curSession.twitchPointsError || "",
                    // the code the streamer still has to type in. deviceCode is deliberately not included —
                    // it's the credential half, and the browser has no use for it.
                    pending: curSession.twitchSubsPending ? {
                        userCode: curSession.twitchSubsPending.userCode,
                        verificationUri: curSession.twitchSubsPending.verificationUri,
                        expiresAt: curSession.twitchSubsPending.expiresAt
                    } : null
                }
            },
            merchValues: curSession.merchValues,
            fwProductBonuses: curSession.fwProductBonuses || {},
            fwProductSounds: curSession.fwProductSounds || {},
            fwProductAlerts: curSession.fwProductAlerts || {},
            fwProductBanners: curSession.fwProductBanners || {},
            fwProductShadows: curSession.fwProductShadows || {},
            fwProductNames: curSession.fwProductNames || {},
            // { [offerId]: units sold } powering the /fwprogress sales-progress browser sources
            fwUnitsSold: curSession.fwUnitsSold || {},
            widgetSettings: curSession.widgetSettings || {},
            dayClock: ws.page === "dayclock" ? curSession.widgetSettings?.dayClock : undefined,
            // live snapshot of who is subscribed right now (falls as subs lapse), separate from the all-time
            // tallies below. ok=false means the number is stale — the sources show a dash rather than a lie.
            activeSubs: {
                count: curSession.subsActive || 0,
                points: curSession.subsPoints || 0,
                ok: !!curSession.twitchSubsStatus
            },
            // all-time per-service sub tallies for the dashboard + /subcount browser sources
            subCounts: {
                twitch: curSession.subCountTwitch || 0,
                youtube: curSession.subCountYoutube || 0,
                kick: curSession.subCountKick || 0
            }
        }))
    );
}

async function wsLogin(ws: TimerWebSocket, accessToken: string){
    ws.userId = 0;
    ws.isAlive = true;
    ws.msgTokens = WS_MSG_BURST;
    ws.msgLast = Date.now();
    ws.msgWarnAt = 0;
    ws.forceSyncInterval = setInterval(()=>{
        try {
            wsSync(ws);
        } catch (err) {
            console.log("Periodic sync failed for a client:", err);
        }
    },WS_FORCE_SYNC_TIME);
    ws.hbInterval = setInterval(()=>{
        if (ws.isAlive == false){
            wsCloseError(ws, "Did not heartbeat in time!");
            return;
        }
        ws.isAlive = false;
        try {
            ws.ping(); // throws if the socket died between ticks
        } catch (err) {
            console.log("Heartbeat ping failed for a client:", err);
        }
    }, WS_HB_TIME);

    if (!accessToken){
        wsCloseError(ws, "No token provided!");
        return;
    }

    let userName = "";

    if (CLIENT_ID == ""){ // Unauthorized Logins
        ws.userId = 1;
        userName = accessToken;
    }
    else { // Authorized Logins
        let httpRes: AxiosResponse;
        try {
            httpRes = await axios.get(`https://api.twitch.tv/helix/users`, {
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    "Client-Id": CLIENT_ID,
                }
            });
        } catch {
            wsCloseError(ws, "Failed to login!");
            return;
        }
        ws.userId = httpRes.data.data[0].id;
        userName = httpRes.data.data[0].login;
    }

    if (!ALLOWED_USERS.includes(userName)){
        wsCloseError(ws,"Channel name is not in ALLOWED_USERS!");
        return;
    }

    const res = await usersModel.findByPk(ws.userId);

    if (!res){
        const newUser = {
            userId: ws.userId,
            name: userName as string,
            accessToken: accessToken as string,
            slToken: "",
            subTime: USER_TABLE.subTime.defaultValue,
            dollarTime: USER_TABLE.dollarTime.defaultValue,
            endTime: USER_TABLE.endTime.defaultValue,
            capSeconds: USER_TABLE.capSeconds.defaultValue,
            stopAtZero: USER_TABLE.stopAtZero.defaultValue,
            ignoreAnon: USER_TABLE.ignoreAnon.defaultValue,
            rates: DEFAULT_RATES,
            connections: { twitch: { channel: userName }, streamlabs: { token: "" } },
            widgetSettings: normalizeWidgetSettings({ dayClock: { setAt: Date.now() } }),
        }
        await dbCreate(newUser);
        loginUser(newUser);
        return;
    }

    const curSession = getUserSession(ws.userId);

    if (curSession.userId == 0){
        wsCloseError(ws, `User ID ${ws.userId} is not logged in but is present in the database!`);
        return;
    }

    if (ws.userId == 1 && accessToken != curSession.name){ // Changing unauthorized user's name
        console.log(`Changing userId 1 from ${curSession.name} to ${accessToken}`);
        let newSession = Object.assign({},curSession);
        newSession.name = accessToken;
        newSession.accessToken = accessToken;
        logoutUser(1);
        loginUser(newSession);
    }

    return;
}

const SLOPHOUSE_PREFIX = "/api/slophouse/";

// a dashboard message's box kind
function boxKindOf(k: any): BoxKind {
    return k === "wonder" || k === "michelin" ? k : "mystery";
}

export function startApi(){
    // one port for both: websocket upgrades go to the socket server below, plain http is the inbound hooks
    // (hell's slophouse pushing game time). before the hooks this was a bare websocket server, which answered
    // any plain request with 426, so nothing that worked before is turned away now.
    const server = http.createServer((req, res) => {
        const path = (req.url || "").split("?")[0];
        if (path.startsWith(SLOPHOUSE_PREFIX)){
            handleSlophouseHttp(req, res, sessions, handle);
            return;
        }
        res.writeHead(426, { "Content-Type": "text/plain" });
        res.end("Upgrade Required");
    });
    // a slow or stuck client can't hold a request open forever
    server.requestTimeout = 15 * 1000;
    server.on("error", (err) => {
        console.log("HTTP server error:", err);
    });
    wss = new WebSocket.Server({ server });
    server.listen(WSS_PORT);
    // the read-only feed hell's slophouse reacts to: listens to the broadcasts below, changes nothing
    startSlophouseFeed((id) => getUserSession(id));
    startLocalVoicesChecks(() => sessions);
    // michelin boxes: refund any the game never picked up, and tell the dashboard and the overlay when the kitchen
    // opening or closing switches which boxes are on (the game's reads notice it too; this catches a game that
    // simply went quiet)
    const miWas: { [userId: number]: boolean } = {};
    const miTick = setInterval(() => {
        for (const s of sessions){
            if (!s || !s.userId || s.loggedOut)
                continue;
            try {
                expireMichelinOpens(s);
                const live = michelinLive(s);
                if (miWas[s.userId] !== undefined && miWas[s.userId] !== live){
                    emitTerminal(s.userId, live ? "MICHELINBOX — the kitchen is open: Michelin boxes are on, mystery and wonder boxes are off until Twitch Plays ends."
                        : "MICHELINBOX — the kitchen closed: mystery and wonder boxes are back on, Michelin boxes wait for the next Twitch Plays.", true);
                    pushMysteryBox(s);
                    emitSync(s.userId);
                }
                miWas[s.userId] = live;
            } catch (err) {
                console.log("michelin tick:", err);
            }
        }
    }, 5000);
    if (miTick.unref)
        miTick.unref();

    // a server-level socket error (EMFILE, EADDRINUSE after a rebind, ...) must be logged, never thrown
    wss.on("error", (err) => {
        console.log("WebSocket server error:", err);
    });

    // server-side lines land in the dashboard terminal (page=settings) as commandResult lines — red for the
    // errors this mostly carries, green for the successes worth showing (a mod's chat command landing)
    bus.on("terminalLine", (id: number, message: string, ok: boolean) => {
        const clientsArr = Array.from(wss.clients);
        for (let i = 0; i < clientsArr.length; i++){
            const ws = clientsArr[i] as TimerWebSocket;
            if (id != ws.userId || ws.page !== "settings" || ws.readyState !== WebSocket.OPEN)
                continue;
            try {
                ws.send(JSON.stringify({ commandResult: { ok: !!ok, message } }));
            } catch (err) {
                console.log("Failed to send a terminal line to a client:", err);
            }
        }
    });

    bus.on("sync", (id: number) => {
        const clientsArr = Array.from(wss.clients);
        for (let i = 0; i < clientsArr.length; i++){
            const ws = clientsArr[i] as TimerWebSocket;
            if (id != ws.userId)
                continue;
            // one dying socket must not abort the broadcast to the rest, nor unwind back into the event handler
            try {
                wsSync(ws);
            } catch (err) {
                console.log("Failed to sync a client:", err);
            }
        }
    });

    bus.on("logEntry", (id: number, entry: any) => {
        const clientsArr = Array.from(wss.clients);
        for (let i = 0; i < clientsArr.length; i++){
            const ws = clientsArr[i] as TimerWebSocket;
            if (id != ws.userId || ws.readyState !== WebSocket.OPEN)
                continue;
            try {
                ws.send(JSON.stringify({ logEntry: entry }));
            } catch (err) {
                console.log("Failed to send a log entry to a client:", err);
            }
        }
    });

    // live feed entries go ONLY to this user's /fwactivity page(s)
    bus.on("fwActivityEntry", (id: number, entry: any) => {
        const clientsArr = Array.from(wss.clients);
        for (let i = 0; i < clientsArr.length; i++){
            const ws = clientsArr[i] as TimerWebSocket;
            if (id != ws.userId || ws.page !== "fwactivity" || ws.readyState !== WebSocket.OPEN)
                continue;
            try {
                ws.send(JSON.stringify({ fwActivityEntry: entry }));
            } catch (err) {
                console.log("Failed to send an activity entry to a client:", err);
            }
        }
    });

    // purchase alerts go ONLY to this user's /fwalert browser source(s)
    bus.on("fwAlert", (id: number, payload: any) => {
        const clientsArr = Array.from(wss.clients);
        for (let i = 0; i < clientsArr.length; i++){
            const ws = clientsArr[i] as TimerWebSocket;
            if (id != ws.userId || ws.page !== "fwalert" || ws.readyState !== WebSocket.OPEN)
                continue;
            try {
                ws.send(JSON.stringify({ fwAlert: payload }));
            } catch (err) {
                console.log("Failed to send a purchase alert to a client:", err);
            }
        }
    });

    // firesale state goes to this user's /firesale browser source(s) and to the dashboard, which shows the run
    // (entrants, countdown, winner) on its Firesale tab. everything else on the sync is unchanged, so a source
    // that missed a push still catches up on the next one.
    bus.on("firesale", (id: number, payload: any) => {
        const clientsArr = Array.from(wss.clients);
        for (let i = 0; i < clientsArr.length; i++){
            const ws = clientsArr[i] as TimerWebSocket;
            if (id != ws.userId || ws.readyState !== WebSocket.OPEN)
                continue;
            if (ws.page !== "firesale" && ws.page !== "settings")
                continue;
            try {
                ws.send(JSON.stringify({ firesale: payload }));
            } catch (err) {
                console.log("Failed to send firesale state to a client:", err);
            }
        }
    });

    // the raffle, to /raffle sources and the dashboard — same as the firesale above
    bus.on("raffle", (id: number, payload: any) => {
        const clientsArr = Array.from(wss.clients);
        for (let i = 0; i < clientsArr.length; i++){
            const ws = clientsArr[i] as TimerWebSocket;
            if (id != ws.userId || ws.readyState !== WebSocket.OPEN)
                continue;
            if (ws.page !== "raffle" && ws.page !== "settings")
                continue;
            try {
                ws.send(JSON.stringify({ raffle: payload }));
            } catch (err) {
                console.log("Failed to send raffle state to a client:", err);
            }
        }
    });

    // the mystery box goes to this user's /mysterybox browser source(s) and to the dashboard, whose tab shows
    // the reel and who is opening it. same shape as the firesale route above.
    bus.on("mysterybox", (id: number, payload: any) => {
        const clientsArr = Array.from(wss.clients);
        for (let i = 0; i < clientsArr.length; i++){
            const ws = clientsArr[i] as TimerWebSocket;
            if (id != ws.userId || ws.readyState !== WebSocket.OPEN)
                continue;
            if (ws.page !== "mysterybox" && ws.page !== "settings")
                continue;
            try {
                ws.send(JSON.stringify({ mysterybox: payload }));
            } catch (err) {
                console.log("Failed to send mystery box state to a client:", err);
            }
        }
    });

    // chat lines for the schizo prize go to the /mysterybox source(s) alone: they're spoken there, and the
    // dashboard already has the chat itself. when the streamer has local voices read them (connections → local
    // voices) and it's working, they go there instead (platforms/localVoices.ts) and the source stays quiet; any
    // line local voices can't take comes back here, so one voice reads each line and the prize is never silent.
    const schizoToSources = (id: number, payload: any) => {
        const clientsArr = Array.from(wss.clients);
        for (let i = 0; i < clientsArr.length; i++){
            const ws = clientsArr[i] as TimerWebSocket;
            if (id != ws.userId || ws.readyState !== WebSocket.OPEN)
                continue;
            if (ws.page !== "mysterybox")
                continue;
            try {
                ws.send(JSON.stringify({ schizoLine: payload }));
            } catch (err) {
                console.log("Failed to send a schizo line to a client:", err);
            }
        }
    };
    bus.on("schizoLine", (id: number, payload: any) => {
        const owner = getUserSession(id);
        if (owner && schizoByLocalVoices(owner)){
            speakSchizoLocal(owner, payload, (line) => schizoToSources(id, { ...payload, name: line.name, text: line.text }));
            return;
        }
        schizoToSources(id, payload);
    });

    // the quick revive runs on the same source, so it goes to the same clients
    bus.on("quickRevive", (id: number, payload: any) => {
        const clientsArr = Array.from(wss.clients);
        for (let i = 0; i < clientsArr.length; i++){
            const ws = clientsArr[i] as TimerWebSocket;
            if (id != ws.userId || ws.readyState !== WebSocket.OPEN)
                continue;
            if (ws.page !== "mysterybox" && ws.page !== "settings")
                continue;
            try {
                ws.send(JSON.stringify({ quickRevive: payload }));
            } catch (err) {
                console.log("Failed to send quick revive state to a client:", err);
            }
        }
    });

    // play commands go ONLY to this user's /events browser source(s), not the dashboard/widget — and only to
    // the ones on the event's layer, so a scene can hold several sources in different places and each event
    // renders to the one it names. "" is the default layer: a source url with no ?layer=, and an event that
    // names none. that pairing is what keeps a setup built before layers existed working untouched.
    const toEventSources = (id: number, payload: any, message: any) => {
        const layer = String((payload && payload.layer) || "");
        const clientsArr = Array.from(wss.clients);
        for (let i = 0; i < clientsArr.length; i++){
            const ws = clientsArr[i] as TimerWebSocket;
            if (id != ws.userId || ws.page !== "events" || ws.readyState !== WebSocket.OPEN)
                continue;
            if (String(ws.layer || "") !== layer)
                continue;
            try {
                ws.send(JSON.stringify(message));
            } catch (err) {
                console.log("Failed to send an event clip to a client:", err);
            }
        }
    };
    bus.on("playEvent", (id: number, payload: any) => toEventSources(id, payload, { playEvent: payload }));
    bus.on("preloadEvent", (id: number, payload: any) => toEventSources(id, payload, { preloadEvent: payload }));

    wss.on("connection", (ws: TimerWebSocket, req: any) => {
        console.log("A client has connected to the WSS backend!");
        ws.isReady = false;

        const urlParams = url.parse(req.url, true).query;
        const accessToken = urlParams.token as string;
        ws.page = urlParams.page as string; // which page this client is (settings/widget/events) — routes play commands
        // page=events only: which browser-source layer, so playEvent can pick out the right source(s)
        ws.layer = typeof urlParams.layer === "string" ? urlParams.layer.slice(0, 100) : "";
        // page=text only: which text box this source shows
        ws.box = typeof urlParams.box === "string" ? urlParams.box.slice(0, 100) : "";

        wsLogin(ws, accessToken).then(()=>{
            ws.isReady = true;
            emitSync(ws.userId);
        }).catch((err)=>{
            console.log("wsLogin failed:", err);
            wsCloseError(ws, "Failed to login!");
        });

        ws.on("pong",()=>{
            ws.isAlive = true;
        });

        // without a listener, a socket error (client vanished mid-write, protocol violation) is re-thrown
        // by the emitter and would only be saved by the process-level net — handle it here instead
        ws.on("error", (err)=>{
            console.log("Client socket error:", err);
        });

        ws.on('close',()=>{
            console.log("A client has disconnected from the WSS backend!");
            clearInterval(ws.forceSyncInterval);
            clearInterval(ws.hbInterval);
        });

        ws.on("message", (data: any)=>{
            if (!ws.isReady)
                return;
            // token-bucket rate limit per connection — guards against FE loops spamming the server
            const now = Date.now();
            ws.msgTokens = Math.min(WS_MSG_BURST, ws.msgTokens + ((now - ws.msgLast) / 1000) * WS_MSG_RATE);
            ws.msgLast = now;
            if (ws.msgTokens < 1){
                if (now - ws.msgWarnAt > 5000){
                    ws.msgWarnAt = now;
                    console.log(`Rate limiting userId ${ws.userId} (too many messages) — dropping.`);
                }
                return;
            }
            ws.msgTokens -= 1;
            const id = ws.userId;
            const curSession = getUserSession(id);

            try {
                var jData = JSON.parse(data);
            } catch (error) {
                wsCloseError(ws, "Error while parsing JSON payload!");
                return;
            }

            // one containment for every inbound message: a throw inside any case (setConnection teardown,
            // runCommand, setEndTime, ...) is logged + surfaced on the dashboard terminal, never fatal
            try {
            switch (jData.event) {
                case "getTime":
                    break;
                case "getLogPage":
                    sendLogPage(ws, jData.before);
                    return;
                case "runCommand": {
                    // terminal input: same parser/grammar as chat would use, routed through the one handler
                    const res = runCommandLine(curSession, typeof jData.command === "string" ? jData.command : "");
                    ws.send(JSON.stringify({ commandResult: res }));
                    return;
                }
                case "setConnection": {
                    const platform = jData.platform;
                    const config = jData.config || {};
                    if (platform === "twitch") {
                        const channel = (typeof config.channel === "string" ? config.channel : "").trim().toLowerCase();
                        curSession.connections.twitch.channel = channel;
                        if (curSession.conTMI) // rejects if the client never connected — that's fine, just log it
                            curSession.conTMI.disconnect().catch((err: any)=>console.log("TMI disconnect failed:", err && err.message));
                        curSession.twitchStatus = false;
                        curSession.conTMI = channel ? connectTwitchFor(curSession) : undefined;
                    } else if (platform === "streamlabs") {
                        if (typeof config.token !== "string" || config.token.length >= 1000)
                            break;
                        curSession.connections.streamlabs.token = config.token;
                        if (curSession.conSL)
                            curSession.conSL.disconnect();
                        curSession.slStatus = false;
                        curSession.conSL = config.token ? connectStreamlabsFor(curSession) : undefined;
                    } else if (platform === "twitchsubs") {
                        if (curSession.conTwitchSubs)
                            curSession.conTwitchSubs.disconnect();
                        curSession.conTwitchSubs = undefined;
                        curSession.twitchSubsStatus = false;
                        curSession.twitchSubsError = "";
                        curSession.twitchPointsError = "";
                        curSession.twitchSubsPending = undefined; // a code for the old app is worthless
                        if (config.disconnect) {
                            curSession.connections.twitchSubs = normalizeTwitchSubs({});
                            curSession.subsActive = 0;
                            curSession.subsPoints = 0;
                            break;
                        }
                        // changing the app means the old refresh token is worthless, so drop it and make them
                        // authorize again rather than leaving a token that can only fail
                        const prev = curSession.connections.twitchSubs || {};
                        const clientId = typeof config.clientId === "string" ? config.clientId.trim() : "";
                        const clientSecret = typeof config.clientSecret === "string" ? config.clientSecret.trim() : "";
                        const sameApp = clientId === prev.clientId && clientSecret === prev.clientSecret;
                        curSession.connections.twitchSubs = normalizeTwitchSubs({
                            clientId,
                            clientSecret,
                            refreshToken: sameApp ? prev.refreshToken : "",
                            broadcasterId: sameApp ? prev.broadcasterId : "",
                        });
                        if (twitchSubsReady(curSession))
                            curSession.conTwitchSubs = connectTwitchSubsFor(curSession);
                    } else if (platform === "kickpoints") {
                        const kpSession = curSession;
                        void setKickPoints(kpSession, config, () => {
                            if (kpSession.conKickPoints)
                                kpSession.conKickPoints.disconnect();
                            kpSession.conKickPoints = !kpSession.loggedOut && kickPointsReady(kpSession) ? connectKickPointsFor(kpSession) : undefined;
                        });
                    } else if (platform === "slophouse") {
                        // { enabled } switches it, { newKey } makes a fresh key (the old one stops working at once),
                        // { disconnect } forgets the key entirely
                        const prev = normalizeSlophouse(curSession.connections.slophouse);
                        if (config.disconnect) {
                            curSession.connections.slophouse = normalizeSlophouse({ seen: prev.seen });
                            break;
                        }
                        const secret = config.newKey || !prev.secret ? newSlophouseSecret() : prev.secret;
                        curSession.connections.slophouse = normalizeSlophouse({
                            ...prev,
                            secret,
                            enabled: typeof config.enabled === "boolean" ? config.enabled : (prev.enabled || !prev.secret),
                        });
                        const st = slophouseStatus(curSession);
                        st.lastError = "";
                    } else if (platform === "localvoices") {
                        // { pair } trades the 6-digit code its dashboard shows for the link, { link } sets where it is
                        // (the game link from its dashboard), { schizo } switches reading the schizo prize there, { check } looks again, { disconnect } forgets it
                        const prev = normalizeLocalVoices(curSession.connections.localvoices);
                        const lvSession = curSession;
                        const recheck = () => checkLocalVoices(lvSession).then(() => emitSync(lvSession.userId), () => {});
                        if (config.disconnect) {
                            curSession.connections.localvoices = normalizeLocalVoices({});
                            resetLocalVoices(curSession.userId);
                            break;
                        }
                        if (typeof config.pair === "string") {
                            void pairLocalVoices(lvSession, config.pair, () => emitSync(lvSession.userId));
                            break;
                        }
                        if (typeof config.link === "string") {
                            const parsed = parseLocalVoicesLink(config.link);
                            if (!parsed) {
                                Object.assign(localVoicesStatus(curSession), { ok: false, error: "That isn't a Local Voices game link (it looks like http://<pc>:7861/#k=...)" });
                                break;
                            }
                            curSession.connections.localvoices = normalizeLocalVoices({ ...parsed, schizo: prev.url ? prev.schizo : true });
                            void recheck();
                            break;
                        }
                        if (typeof config.schizo === "boolean") {
                            curSession.connections.localvoices = normalizeLocalVoices({ ...prev, schizo: config.schizo });
                            if (config.schizo)
                                void recheck();
                            break;
                        }
                        if (config.check)
                            void recheck();
                    } else if (platform === "fwmessages") {
                        // { on } switches reading out checkout messages, { test } reads a made-up one
                        if (typeof config.on === "boolean") {
                            const fmSession = curSession;
                            setFwMessages(fmSession, config.on);
                            if (config.on)
                                void checkLocalVoices(fmSession).then(() => emitSync(fmSession.userId), () => {});
                        } else if (config.test)
                            testFwMessage(curSession);
                    } else if (platform === "fourthwall") {
                        if (curSession.conFW)
                            curSession.conFW.disconnect();
                        curSession.fourthwallStatus = false;
                        curSession.fourthwallError = "";
                        if (config.disconnect) {
                            curSession.connections.fourthwall = { username: "", password: "" };
                            curSession.conFW = undefined;
                            break;
                        }
                        const username = typeof config.username === "string" ? config.username.trim() : "";
                        const password = typeof config.password === "string" ? config.password : "";
                        if (!username || !password)
                            break;
                        curSession.connections.fourthwall = { username, password };
                        curSession.conFW = connectFourthwallFor(curSession);
                    }
                    break;
                }
                case "setRates":
                    curSession.rates = normalizeRates(jData.rates);
                    break;
                case "setTimerEvents":
                    curSession.timerEvents = normalizeTimerEvents(jData.timerEvents);
                    break;
                case "setEventLayers":
                    curSession.eventLayers = normalizeEventLayers(jData.layers);
                    break;
                case "setTextBoxes":
                    // the box list and how each one looks. the words are left alone — those only move through
                    // setTextBoxText / !changetext, so this can't undo a mod's last change.
                    curSession.textBoxes = mergeTextBoxes(curSession.textBoxes, jData.boxes);
                    break;
                case "setTextBoxText": {
                    // the dashboard typing into a box, same path a chat command takes
                    const res = setTextBoxText(curSession, jData.box, typeof jData.text === "string" ? jData.text : "");
                    if (!res.ok)
                        ws.send(JSON.stringify({ commandResult: res }));
                    break;
                }
                case "setFiresaleSettings": {
                    // merged onto what's stored, so the tab can push one field without resending the rest
                    const patch = jData.settings && typeof jData.settings === "object" && !Array.isArray(jData.settings)
                        ? jData.settings
                        : {};
                    curSession.firesaleSettings = normalizeFiresale({ ...(curSession.firesaleSettings || {}), ...patch });
                    // the look (colours, music, bouncer cap) rides the firesale payload, so a source already on
                    // screen picks up a change immediately rather than at the next force sync
                    pushFiresale(curSession);
                    break;
                }
                case "startFiresale":
                    // the dashboard starting one by hand — a rehearsal, or a giveaway whose announcement we
                    // missed. same path fourthwall's announcement takes.
                    startFiresale(curSession, {
                        seconds: Number(jData.seconds) || 0,
                        prize: typeof jData.prize === "string" ? jData.prize : "",
                        gifter: typeof jData.gifter === "string" ? jData.gifter : "",
                    });
                    break;
                case "stopFiresale":
                    stopFiresale(curSession);
                    break;
                case "endFiresaleEntries":
                    // close entries early and go to DRAWING…, still waiting on fourthwall for the winner.
                    // routed through the shared command so it closes every open giveaway, not just one.
                    ws.send(JSON.stringify({ commandResult: runFiresaleCommand(curSession, { action: "draw", seconds: 0, name: "" }) }));
                    return;
                case "setFiresaleWinner": {
                    // the operator naming the winner by hand, for when fourthwall's announcement never lands.
                    // runId is optional: the dashboard sends it when several giveaways are on screen and the
                    // operator picked which one, and omits it otherwise.
                    const name = typeof jData.name === "string" ? jData.name.trim() : "";
                    const runId = typeof jData.runId === "string" && jData.runId ? jData.runId : undefined;
                    if (name)
                        declareFiresaleWinner(curSession, name, runId);
                    break;
                }
                case "endFiresaleRun":
                    // take one giveaway off the overlay, leaving any others running
                    if (typeof jData.runId === "string" && jData.runId)
                        endRun(curSession, jData.runId);
                    break;
                case "setRaffleSettings": {
                    // merged onto what's stored, same as the firesale's
                    const patch = jData.settings && typeof jData.settings === "object" && !Array.isArray(jData.settings)
                        ? jData.settings
                        : {};
                    curSession.raffleSettings = normalizeRaffle({ ...(curSession.raffleSettings || {}), ...patch });
                    pushRaffle(curSession);
                    break;
                }
                case "startRaffle":
                    startRaffle(curSession);
                    break;
                case "drawRaffle":
                    drawRaffle(curSession, typeof jData.runId === "string" ? jData.runId : undefined);
                    break;
                case "stopRaffle":
                    stopRaffle(curSession, typeof jData.runId === "string" ? jData.runId : undefined);
                    break;
                case "setBoxBoardSettings": {
                    // merged onto what's stored, same as the others
                    const patch = jData.settings && typeof jData.settings === "object" && !Array.isArray(jData.settings)
                        ? jData.settings
                        : {};
                    curSession.boxBoardSettings = normalizeBoxBoard({ ...(curSession.boxBoardSettings || {}), ...patch });
                    break;
                }
                case "setChatPermissions": {
                    // merged onto what's stored, so the tab can flip one switch or edit one mod list on its own
                    curSession.chatPermissions = mergeChatPermissions(curSession.chatPermissions, jData.settings);
                    break;
                }
                case "resetBoxBoard":
                    resetBoxBoard(curSession);
                    break;
                case "boxBoardCommand": {
                    // the tab's add / take / set, sent as fields so a name with spaces needs no quoting
                    const action = typeof jData.action === "string" ? jData.action : "";
                    const name = typeof jData.name === "string" ? jData.name.trim().replace(/^@/, "") : "";
                    if (!["add", "take", "set"].includes(action))
                        return;
                    ws.send(JSON.stringify({ commandResult: runBoxBoardCommand(curSession, { action, name, count: Number(jData.count) }) }));
                    return;
                }
                case "setMysteryBoxSettings": {
                    // merged onto what's stored, so the tab can push one field (or just the prize list)
                    // without resending the rest. the profile in play isn't the tab's to send (setBoxProfile is):
                    // a tab saving a rarity it had open would otherwise undo a category's switch
                    const patch = jData.settings && typeof jData.settings === "object" && !Array.isArray(jData.settings)
                        ? jData.settings
                        : {};
                    curSession.mysteryBoxSettings = normalizeMysteryBox({ ...(curSession.mysteryBoxSettings || {}), ...patch, activeProfile: curSession.mysteryBoxSettings?.activeProfile });
                    // the look and the prize art ride the mysterybox payload, so a source already in the scene
                    // picks a change up immediately rather than at the next force sync
                    pushMysteryBox(curSession);
                    break;
                }
                case "setWonderBoxSettings": {
                    // the wonder box tab, same arrangement as the mystery box's
                    const patch = jData.settings && typeof jData.settings === "object" && !Array.isArray(jData.settings)
                        ? jData.settings
                        : {};
                    curSession.wonderBoxSettings = normalizeWonderBox({ ...(curSession.wonderBoxSettings || {}), ...patch, activeProfile: curSession.wonderBoxSettings?.activeProfile });
                    pushMysteryBox(curSession);
                    break;
                }
                case "setBoxProfile":
                    // the "Playing" picker on either box's tab
                    pickBoxProfile(curSession, jData.box, jData.profile);
                    break;
                case "setBoxCategories":
                    setBoxCategories(curSession, jData.settings);
                    break;
                case "searchTwitchCategories": {
                    const query = typeof jData.query === "string" ? jData.query : "";
                    const reply = (categories: any[], error = "") => {
                        if (ws.readyState === WebSocket.OPEN)
                            ws.send(JSON.stringify({ twitchCategories: { query, categories, error } }));
                    };
                    searchCategories(curSession, query)
                        .then((found) => reply(found))
                        .catch((err) => reply([], err && err.response ? describeTwitchSubsError(err) : (err && err.message) || "Couldn't search Twitch."));
                    return;
                }
                case "setMichelinBoxSettings": {
                    // the michelin box tab, same arrangement again
                    const patch = jData.settings && typeof jData.settings === "object" && !Array.isArray(jData.settings)
                        ? jData.settings
                        : {};
                    curSession.michelinBoxSettings = normalizeMichelinBox({ ...(curSession.michelinBoxSettings || {}), ...patch });
                    pushMysteryBox(curSession);
                    break;
                }
                case "giveMysteryBox": {
                    // the operator handing out a box by hand — a firesale whose announcement we missed, or a
                    // gifter whose fourthwall name didn't match their twitch login. kind "wonder" is the wonder box.
                    const name = typeof jData.name === "string" ? jData.name.trim() : "";
                    const n = Math.trunc(Number(jData.count) || 1);
                    if (name && n)
                        grantMysteryBox(curSession, name, name, n, "", boxKindOf(jData.kind));
                    break;
                }
                case "giveRaygun": {
                    const name = typeof jData.name === "string" ? jData.name.trim() : "";
                    const n = Math.trunc(Number(jData.count) || 1);
                    if (name && n)
                        grantRaygun(curSession, name, name, n);
                    break;
                }
                case "giveThundergun": {
                    const name = typeof jData.name === "string" ? jData.name.trim() : "";
                    const n = Math.trunc(Number(jData.count) || 1);
                    if (name && n)
                        grantThundergun(curSession, name, name, n);
                    break;
                }
                case "giveFirstAid": {
                    const name = typeof jData.name === "string" ? jData.name.trim() : "";
                    const n = Math.trunc(Number(jData.count) || 1);
                    if (name && n)
                        grantFirstAid(curSession, name, name, n);
                    break;
                }
                case "giveFuckYouGun": {
                    const name = typeof jData.name === "string" ? jData.name.trim() : "";
                    const n = Math.trunc(Number(jData.count) || 1);
                    if (name && n)
                        grantFuckYouGun(curSession, name, name, n);
                    break;
                }
                case "setGiveawayWin": {
                    // the Giveaways tab: tick a win shipped, or note something on it
                    updateGiveawayWin(curSession, jData.id, { shipped: jData.shipped, note: jData.note });
                    break;
                }
                case "deleteGiveawayWin": {
                    deleteGiveawayWin(curSession, jData.id);
                    break;
                }
                case "giveMonkeyBomb": {
                    const name = typeof jData.name === "string" ? jData.name.trim() : "";
                    const n = Math.trunc(Number(jData.count) || 1);
                    if (name && n)
                        grantMonkeyBomb(curSession, name, name, n);
                    break;
                }
                case "giveIceStaff": {
                    const name = typeof jData.name === "string" ? jData.name.trim() : "";
                    const n = Math.trunc(Number(jData.count) || 1);
                    if (name && n)
                        grantIceStaff(curSession, name, name, n);
                    break;
                }
                case "giveDoubleTime": {
                    const name = typeof jData.name === "string" ? jData.name.trim() : "";
                    const n = Math.trunc(Number(jData.count) || 1);
                    if (name && n)
                        grantDoubleTime(curSession, name, name, n);
                    break;
                }
                case "giveShield": {
                    const name = typeof jData.name === "string" ? jData.name.trim() : "";
                    const n = Math.trunc(Number(jData.count) || 1);
                    if (name && n)
                        grantShield(curSession, name, name, n);
                    break;
                }
                case "renameMysteryBoxOwner": {
                    // move one ledger row onto another name, for exactly that mismatch
                    const res = renameOwner(curSession, jData.from, jData.to);
                    ws.send(JSON.stringify({ commandResult: res }));
                    break;
                }
                case "clearGiftSubProgress":
                    // wipe every cumulative gift tally, e.g. to start a fresh count for a new stream
                    clearGiftProgress(curSession);
                    break;
                case "testMysteryBox":
                    // spin the reel for real onto a named prize (or a fair draw), without spending anyone's box.
                    // the effect fires exactly as it would in front of chat — that's the point of a rehearsal.
                    ws.send(JSON.stringify({ commandResult: testMysteryBox(curSession, typeof jData.prizeId === "string" ? jData.prizeId : "", boxKindOf(jData.kind)) }));
                    break;
                case "stopMysteryBox":
                    endMysteryBox(curSession);
                    break;
                case "jukeboxEnded":
                    // the /mysterybox source finished the jukebox clip. it names which one, so a report about a
                    // track that has since been replaced changes nothing.
                    stopJukebox(curSession, Math.trunc(Number(jData.nonce)) || undefined);
                    break;
                case "stopJukebox":
                    // the operator cutting the background track off early
                    stopJukebox(curSession);
                    break;
                case "stopSchizo":
                    // the operator shutting the schizo prize's voice up early
                    stopSchizo(curSession);
                    break;
                case "setDropSettings": {
                    // merged onto what's stored, same as the others
                    const patch = jData.settings && typeof jData.settings === "object" && !Array.isArray(jData.settings)
                        ? jData.settings
                        : {};
                    curSession.dropSettings = normalizeDrops({ ...(curSession.dropSettings || {}), ...patch });
                    emitSync(curSession.userId);
                    break;
                }
                case "testDrop":
                    // the tab's Test: a drop plays for real on the source, with no chat and nobody credited
                    ws.send(JSON.stringify({ commandResult: startDrop(curSession, {
                        rewardId: typeof jData.rewardId === "string" ? jData.rewardId : "",
                        gameId: typeof jData.gameId === "string" ? jData.gameId : "",
                    }, true) }));
                    break;
                case "forceDrop":
                    // the tab's "Drop one now": for real, announced, queued if the overlay is busy
                    ws.send(JSON.stringify({ commandResult: runDropCommand(curSession, { action: "now", name: typeof jData.rewardId === "string" ? jData.rewardId : "" }) }));
                    break;
                case "stopDrop":
                    ws.send(JSON.stringify({ commandResult: runDropCommand(curSession, { action: "stop", name: "" }) }));
                    break;
                case "clearDropQueue":
                    clearDropQueue(curSession);
                    break;
                case "startQuickRevive":
                    // the tab's "Start quick revive": chat races the clock for sub points on the /mysterybox source
                    ws.send(JSON.stringify({ commandResult: startQuickRevive(curSession) }));
                    break;
                case "stopQuickRevive":
                    endQuickRevive(curSession);
                    break;
                case "resumeTimer":
                    // cut a prize's timer pause short
                    resumeTimer(curSession);
                    break;
                case "endTimeBoost":
                    // call a bonfire sale off early
                    endTimeBoost(curSession);
                    break;
                case "setFwProductBonuses":
                    curSession.fwProductBonuses = normalizeFwProductBonuses(jData.bonuses);
                    break;
                case "setFwProductSounds":
                    curSession.fwProductSounds = normalizeFwProductSounds(jData.sounds);
                    break;
                case "setFwProductAlerts":
                    curSession.fwProductAlerts = normalizeFwProductAlerts(jData.alerts);
                    break;
                case "setFwProductBanners":
                    curSession.fwProductBanners = normalizeFwProductBanners(jData.banners);
                    break;
                case "setFwProductShadows":
                    curSession.fwProductShadows = normalizeFwProductShadows(jData.shadows);
                    break;
                case "setFwProductNames":
                    curSession.fwProductNames = normalizeFwProductNames(jData.names);
                    break;
                case "setWidgetSettings": {
                    const { dayClock = null, ...patch } = jData.settings && typeof jData.settings === "object" && !Array.isArray(jData.settings)
                        ? jData.settings
                        : {};
                    curSession.widgetSettings = normalizeWidgetSettings({ ...(curSession.widgetSettings || {}), ...patch });
                    // the day clock: a day edit re-anchors it at the server's clock (patchDayClock); saved with the
                    // rest of the session on the next periodic write, like every other setting
                    if (dayClock && typeof dayClock === "object" && !Array.isArray(dayClock)) {
                        curSession.widgetSettings = { ...curSession.widgetSettings, dayClock: patchDayClock(curSession.widgetSettings?.dayClock, dayClock, Date.now()) };
                        emitSync(id);
                        if (ws.readyState === WebSocket.OPEN)
                            ws.send(JSON.stringify({ dayClockSaved: true }));
                        return;
                    }
                    break;
                }
                case "setTwitchBot": {
                    // the bot's own twitch app, or blank to share the sub-count connection's. changing it
                    // invalidates the authorization, since a refresh token belongs to the app that issued it.
                    const botCfg = jData.config && typeof jData.config === "object" ? jData.config : {};
                    forgetTwitchBot(id);
                    curSession.twitchBotError = "";
                    curSession.twitchBotPending = undefined;
                    if (botCfg.disconnect){
                        curSession.connections.twitchBot = normalizeTwitchBot({});
                        break;
                    }
                    const prev = curSession.connections.twitchBot || {};
                    const clientId = typeof botCfg.clientId === "string" ? botCfg.clientId.trim() : "";
                    const clientSecret = typeof botCfg.clientSecret === "string" ? botCfg.clientSecret.trim() : "";
                    const sameApp = clientId === prev.clientId && clientSecret === prev.clientSecret;
                    curSession.connections.twitchBot = normalizeTwitchBot({
                        clientId,
                        clientSecret,
                        refreshToken: sameApp ? prev.refreshToken : "",
                        botId: sameApp ? prev.botId : "",
                        botLogin: sameApp ? prev.botLogin : "",
                    });
                    break;
                }
                case "startTwitchBotDeviceAuth": {
                    if (!appFor(curSession).clientId){
                        curSession.twitchBotError = "No Twitch app to authorize through — paste a Client ID, or set up the Sub Count connection first.";
                        emitSync(id);
                        return;
                    }
                    startTwitchBotDeviceAuth(curSession)
                        .then(() => {
                            curSession.twitchBotError = "";
                            emitSync(id); // hands the code to the dashboard
                            runTwitchBotDeviceAuth(curSession, () => emitSync(id));
                        })
                        .catch((err) => {
                            curSession.twitchBotError = err && err.response
                                ? describeTwitchBotError(err)
                                : (err && err.message) || "Couldn't start the Twitch authorization.";
                            emitSync(id);
                        });
                    return;
                }
                case "testTwitchBot":
                    // proves the token mints and says whether the bot is actually a mod, without saying
                    // anything in chat or touching anybody
                    testTwitchBot(curSession)
                        .then((message) => ws.send(JSON.stringify({ commandResult: { ok: true, message } })))
                        .catch((err) => ws.send(JSON.stringify({ commandResult: { ok: false, message: describeTwitchBotError(err) } })));
                    return;
                case "startTwitchSubsDeviceAuth": {
                    // no redirect url is involved: twitch requires https on those and this app is served over
                    // plain http, so we ask for a short code the streamer types in on any device instead
                    const t = curSession.connections.twitchSubs || {};
                    if (!t.clientId || !t.clientSecret){
                        curSession.twitchSubsError = "Save the Client ID and Secret first.";
                        emitSync(id);
                        return;
                    }
                    startTwitchSubsDeviceAuth(curSession)
                        .then(() => {
                            curSession.twitchSubsError = "";
                            emitSync(id); // hands the code to the dashboard via the normal sync
                            runTwitchSubsDeviceAuth(curSession, () => {
                                if (curSession.conTwitchSubs)
                                    curSession.conTwitchSubs.disconnect();
                                curSession.conTwitchSubs = connectTwitchSubsFor(curSession);
                                emitSync(id);
                            });
                        })
                        .catch((err) => {
                            curSession.twitchSubsError = err && err.response
                                ? describeTwitchSubsError(err)
                                : (err && err.message) || "Couldn't start the Twitch authorization.";
                            emitSync(id);
                        });
                    return;
                }
                case "getKickLog":
                    ws.send(JSON.stringify({ kickLog: readKickLog(curSession) }));
                    return;
                case "getFwActivity":
                    // backlog for the /fwactivity page; live additions arrive as fwActivityEntry pushes
                    ws.send(JSON.stringify({ fwActivity: curSession.fwActivity || [] }));
                    return;
                case "getFwProducts":
                    // fetched on demand with the stored credentials; reply only to the asking client
                    fetchFourthwallProducts(curSession)
                        .then((products) => {
                            if (ws.readyState === WebSocket.OPEN)
                                ws.send(JSON.stringify({ fwProducts: products }));
                        })
                        .catch((err) => {
                            if (ws.readyState === WebSocket.OPEN)
                                ws.send(JSON.stringify({ fwProducts: [], fwProductsError: err && err.response ? describeFwError(err) : (err && err.message) || "Failed to load products." }));
                        });
                    return;
                case "testTimerEvent":
                    // play immediately on the /events source, bypassing the schedule + remaining-time window
                    testTimerEvent(curSession, typeof jData.id === "string" ? jData.id : "");
                    return;
                case "testFwPurchase": {
                    // simulate a shop order from the dashboard: same rate + per-product-bonus path a real order
                    // takes, but manual (command-capped, doesn't count as platform liveness). the price comes from
                    // the product list the client loaded. future hook: also fire a browser-source notification here.
                    const pid = typeof jData.id === "string" ? jData.id.slice(0, 100) : "";
                    // the shop's name arrives from the client; the custom name (if any) overrides it, exactly
                    // as it would on a real order
                    const shopName = ((typeof jData.name === "string" && jData.name) ? jData.name : pid).slice(0, 200);
                    const pname = displayNameFor(curSession, pid, shopName);
                    const usd = Math.min(Math.max(Number(jData.usd) || 0, 0), 100000);
                    if (!pid){
                        ws.send(JSON.stringify({ commandResult: { ok: false, message: "Simulated purchase: missing product id." } }));
                        return;
                    }
                    const simWasStopped = isStoppedAtZero(curSession);
                    const beforeSim = curSession.endTime;
                    handle(curSession, { platform: "fourthwall", kind: "money", usd, unit: "order", manual: true, label: `simulated order: ${pname} ($${usd})` });
                    const orderFlat = Number(curSession.rates && curSession.rates.fourthwall && curSession.rates.fourthwall.orderFlat) || 0;
                    if (orderFlat > 0)
                        handle(curSession, { platform: "fourthwall", kind: "time", seconds: orderFlat, manual: true, label: `simulated order bonus` });
                    const perItem = Number(curSession.fwProductBonuses && curSession.fwProductBonuses[pid]) || 0;
                    if (perItem)
                        handle(curSession, { platform: "fourthwall", kind: "time", seconds: perItem, manual: true, label: `simulated product bonus: ${pname}` });
                    // donation / product-bought event triggers fire too, so a simulated purchase exercises them the
                    // same way it does the feed and the alert. handle() skipped them above: this order is manual,
                    // and manual traffic must never fire triggers on its own (a mod's terminal command isn't a sale).
                    firePlatformTriggers(curSession, {
                        platform: "fourthwall", kind: "money", usd, unit: "order",
                        fwOffers: [{ id: pid, qty: 1 }], label: `simulated order: ${pname}`,
                    });
                    // feed always fires; the alert respects the per-product toggle so a simulated purchase
                    // reflects exactly what a real one would show
                    pushFwActivity(curSession, { t: Date.now(), product: pname, user: "SIMULATED", message: "this is a test purchase", image: typeof jData.image === "string" ? jData.image.slice(0, 2000) : "", unit: "order", qty: 1 });
                    if (alertsEnabledFor(curSession, pid)){
                        const simSound = (curSession.fwProductSounds && curSession.fwProductSounds[pid]) || null;
                        emitFwAlert(id, {
                            name: "SIMULATED",
                            message: `purchased ${pname} x1`,
                            image: typeof jData.image === "string" ? jData.image.slice(0, 2000) : "",
                            sound: simSound && simSound.file ? simSound.file : "",
                            volume: simSound && Number.isFinite(simSound.volume) ? simSound.volume : 1,
                            banner: (curSession.fwProductBanners && curSession.fwProductBanners[pid]) || "",
                            shadow: !!(curSession.fwProductShadows && curSession.fwProductShadows[pid]),
                        });
                    }
                    const addedSim = Math.round((curSession.endTime - beforeSim) / 1000);
                    ws.send(JSON.stringify({ commandResult: {
                        ok: addedSim !== 0,
                        message: addedSim !== 0
                            ? `+${addedSim}s — simulated purchase: ${pname} ($${usd}${perItem ? `, +${perItem}s bonus` : ""})`
                            : simWasStopped
                                ? `no time added — the timer is at 0 and "stop at zero" is on`
                                : `no time added — order rate and product bonus are both 0 for ${pname}`,
                    }}));
                    emitSync(id);
                    return;
                }
                case "setEndTime": {
                    const oldET = curSession.endTime;
                    setEndTime(curSession, Math.trunc(parseInt(jData.value) || 0));
                    logTimerEvent(curSession, "Manual change", oldET, curSession.endTime);
                    break;
                }
                case "setCapSeconds":
                    // user-set max timer length in seconds; 0 = no cap. re-clamp the current timer right away.
                    curSession.capSeconds = Math.max(0, Math.trunc(Number(jData.value) || 0));
                    setEndTime(curSession, curSession.endTime);
                    break;
                case "setStopAtZero":
                    curSession.stopAtZero = Boolean(jData.value) || false;
                    break;
                case "setAnon":
                    curSession.ignoreAnon = Boolean(jData.value) || false;
                    break;
                case "setSubCount": {
                    // dashboard reconciles a service's tally to its real current number (drift correction)
                    const v = Math.max(0, Math.trunc(Number(jData.value) || 0));
                    if (jData.platform === "twitch") curSession.subCountTwitch = v;
                    else if (jData.platform === "youtube") curSession.subCountYoutube = v;
                    else if (jData.platform === "kick") curSession.subCountKick = v;
                    break;
                }
            }
            emitSync(id);
            } catch (err) {
                reportError(id, `handling "${jData.event}" message`, err);
            }
        });
    });
}
