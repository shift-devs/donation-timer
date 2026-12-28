import { TimerUserSession, TimerEvent } from "./types";
import { emitSync, reportError } from "./bus";
import { normalizeRates } from "./rates";
import { normalizeConnections } from "./connections";
import { resetFwMessages } from "./platforms/fwMessages";
import { normalizeTimerEvents, normalizeEventLayers } from "./timerEvents";
import { normalizeTextBoxes } from "./textBoxes";
import { normalizeFiresale, endFiresaleTimers } from "./firesale";
import { normalizeRaffle, endRaffleTimers } from "./raffle";
import { normalizeBoxBoard, normalizeBoxBoardTally } from "./boxBoard";
import { normalizeChatPermissions } from "./chatPermissions";
import { normalizeMysteryBox, normalizeWonderBox, foldWonderPrizes, normalizeBoxes, resumeChatModes, endMysteryBoxTimers } from "./mysterybox";
import { normalizeMichelinBox, normalizeMichelinPending } from "./michelin";
import { normalizeBoxCategories } from "./boxCategories";
import { connectTwitchCategory } from "./platforms/twitchCategory";
import { forgetTwitchBot } from "./platforms/twitchBot";
import { endPauseTimer, endBoostTimer } from "./timer";
import { endQuickReviveTimers } from "./quickRevive";
import { normalizeDrops, normalizeDropState, endDropTimers } from "./drops";
import { normalizeWidgetSettings } from "./widgetSettings";
import { normalizeGiveawayWinners } from "./giveaways";
import { handle } from "./events";
import { connectTwitch } from "./platforms/twitch";
import { connectStreamlabs } from "./platforms/streamlabs";
import { connectTwitchSubs, twitchSubsReady } from "./platforms/twitchSubs";
import { connectTwitchPoints } from "./platforms/twitchPoints";
import { connectKickPoints, kickPointsReady, forgetKickPoints } from "./platforms/kickPoints";
import { connectFourthwall, normalizeFwProductBonuses, normalizeFwProductSounds, normalizeFwProductAlerts, normalizeFwProductBanners, normalizeFwProductShadows, normalizeFwProductNames, normalizeFwActivity } from "./platforms/fourthwall";

export const sessions: TimerUserSession[] = [];

export function getUserSessionIndexById(id: number){
    for (let i = 0; i < sessions.length; i++){
        if (sessions[i].userId == id)
            return i;
    }
    return -1;
}

export function getUserSession(id: number){
    const curIndex = getUserSessionIndexById(id);
    if (curIndex == -1)
        return {userId: 0} as TimerUserSession;
    return sessions[curIndex];
}

// every platform adapter gets the same emit: route its events through the central handler for this session
function emitFor(session: TimerUserSession){
    return (e: TimerEvent) => {
        // only organic platform traffic counts as proof the integration is live — typed commands carry manual:true
        // and (for the terminal) never reach this emit at all, so they can't fake a "last event" freshness signal.
        if (!e.manual){
            if (!session.lastEventAt)
                session.lastEventAt = {};
            session.lastEventAt[e.platform] = Date.now();
            emitSync(session.userId); // push the freshness/relay status promptly (e.g. youtube waiting -> live)
        }
        handle(session, e);
    };
}

export function connectTwitchFor(session: TimerUserSession){
    return connectTwitch(session, emitFor(session));
}

export function connectStreamlabsFor(session: TimerUserSession){
    return connectStreamlabs(session, emitFor(session));
}

export function connectFourthwallFor(session: TimerUserSession){
    return connectFourthwall(session, emitFor(session));
}

// read-only poller: it reports numbers for the browser sources and never grants time, so unlike the other
// connectors it takes no emit. the channel points listener and the category that picks the box profile ride the
// same authorization, so they come up and go down with it — every place that reconnects the subs reconnects them too.
export function connectTwitchSubsFor(session: TimerUserSession){
    const subs = connectTwitchSubs(session);
    const category = connectTwitchCategory(session);
    const points = connectTwitchPoints(session, category.check);
    return {
        disconnect(){
            subs.disconnect();
            points.disconnect();
            category.disconnect();
        }
    };
}

// straight to the handler rather than through emitFor: that one also stamps "last kick event", which the dashboard
// reads as proof that streamlabs is relaying kick's subs. redemptions don't come through streamlabs.
export function connectKickPointsFor(session: TimerUserSession){
    return connectKickPoints(session, handle);
}

export function loginUser(inObj: Object){
    const lvObj = Object.assign({}, inObj) as TimerUserSession;
    lvObj.endTime = Number(lvObj.endTime); // bigint comes back as a string from pg
    lvObj.rates = normalizeRates(lvObj.rates);
    lvObj.connections = normalizeConnections(lvObj.connections, lvObj.name, (lvObj as any).slToken);
    lvObj.timerEvents = normalizeTimerEvents(lvObj.timerEvents);
    lvObj.eventLayers = normalizeEventLayers(lvObj.eventLayers);
    lvObj.textBoxes = normalizeTextBoxes(lvObj.textBoxes); // words included: a box comes back saying what it said
    lvObj.firesaleSettings = normalizeFiresale(lvObj.firesaleSettings);
    lvObj.firesale = undefined; // a run never survives a restart — the source comes back idle
    lvObj.raffleSettings = normalizeRaffle(lvObj.raffleSettings);
    lvObj.raffle = undefined;   // nor does a raffle
    lvObj.boxBoardSettings = normalizeBoxBoard(lvObj.boxBoardSettings);
    lvObj.boxBoard = normalizeBoxBoardTally(lvObj.boxBoard); // the standings survive: only reset clears them
    lvObj.chatPermissions = normalizeChatPermissions(lvObj.chatPermissions);
    lvObj.mysteryBoxSettings = normalizeMysteryBox(lvObj.mysteryBoxSettings);
    lvObj.mysteryBoxes = normalizeBoxes(lvObj.mysteryBoxes); // the ledger DOES survive: boxes are owed, not live state
    lvObj.rayguns = normalizeBoxes(lvObj.rayguns);           // and so are unfired ray gun charges
    lvObj.thunderguns = normalizeBoxes(lvObj.thunderguns);   // and thunder gun charges
    lvObj.firstAid = normalizeBoxes(lvObj.firstAid);         // and first aid kits
    lvObj.fuckYouGuns = normalizeBoxes(lvObj.fuckYouGuns);   // and fuck you gun charges
    lvObj.iceStaffs = normalizeBoxes(lvObj.iceStaffs);       // and ice staff charges
    lvObj.monkeyBombs = normalizeBoxes(lvObj.monkeyBombs);   // and monkey bombs
    lvObj.giveawayWinners = normalizeGiveawayWinners(lvObj.giveawayWinners); // and giveaway prizes still to ship
    lvObj.doubleTime = normalizeBoxes(lvObj.doubleTime);     // and unspent double time prizes
    lvObj.shields = normalizeBoxes(lvObj.shields);           // and unspent timeout shields
    // seeded from the mystery box's firesale rules the first time, since firesales earn wonder boxes now
    // a wonder box that still has prizes of its own hands them to the shared list first (see foldWonderPrizes)
    lvObj.mysteryBoxSettings = foldWonderPrizes(lvObj.mysteryBoxSettings, lvObj.wonderBoxSettings);
    lvObj.wonderBoxSettings = normalizeWonderBox(lvObj.wonderBoxSettings, lvObj.mysteryBoxSettings);
    lvObj.wonderBoxes = normalizeBoxes(lvObj.wonderBoxes);   // and unopened wonder boxes
    lvObj.michelinBoxSettings = normalizeMichelinBox(lvObj.michelinBoxSettings);
    lvObj.michelinBoxes = normalizeBoxes(lvObj.michelinBoxes); // and unopened michelin boxes
    lvObj.michelinPending = normalizeMichelinPending(lvObj.michelinPending); // and ones on their way to the game
    lvObj.boxCategories = normalizeBoxCategories(lvObj.boxCategories);
    lvObj.twitchCategoryError = "";
    lvObj.giftSubProgress = normalizeBoxes(lvObj.giftSubProgress); // and gift subs counted toward a box
    lvObj.mysterybox = undefined;   // a spin doesn't, for the same reason a firesale run doesn't
    lvObj.quickRevive = undefined;  // nor a quick revive: the clock dies with the process that was running it
    lvObj.dropSettings = normalizeDrops(lvObj.dropSettings);
    lvObj.dropState = normalizeDropState(lvObj.dropState); // the hour's tally survives, so a restart can't add a drop
    lvObj.dropQueue = [];           // a waiting drop doesn't — it dies with the process, like a spin
    lvObj.timerPause = undefined;   // nor does a pause: the deadline in the db is already the paused one
    lvObj.timeBoost = undefined;    // nor a bonfire sale — it lapses with the process that was running it
    lvObj.chatters = {};            // who's talking is rebuilt from chat itself within a few minutes
    lvObj.mbEffect = undefined;     // a prize's after-effect doesn't survive the process either
    lvObj.emp = undefined;          // nor an EMP: a restart brings the boxes back online
    lvObj.jukebox = undefined;      // nor the note of what the jukebox was playing
    lvObj.schizo = undefined;       // nor a schizo prize — the voice stops with the process that was feeding it
    // an emote-only / sub-only prize DOES survive: its deadline is what switches chat back (see resumeChatModes)
    const cm: any = (lvObj as any).chatModes;
    lvObj.chatModes = {};
    for (const m of ["emote", "subscriber"])
        if (cm && typeof cm === "object" && Number(cm[m]) > 0)
            lvObj.chatModes[m] = Number(cm[m]);
    // the fuck you gun's victims: { login: ms }, anything malformed dropped (stale ones go when it's read)
    const fy: any = (lvObj as any).fuckedYou;
    lvObj.fuckedYou = {};
    if (fy && typeof fy === "object" && !Array.isArray(fy))
        for (const k of Object.keys(fy))
            if (Number(fy[k]) > 0)
                lvObj.fuckedYou[k.toLowerCase()] = Number(fy[k]);
    lvObj.fwProductBonuses = normalizeFwProductBonuses(lvObj.fwProductBonuses);
    lvObj.fwProductSounds = normalizeFwProductSounds(lvObj.fwProductSounds);
    lvObj.fwProductAlerts = normalizeFwProductAlerts(lvObj.fwProductAlerts);
    lvObj.fwProductBanners = normalizeFwProductBanners(lvObj.fwProductBanners);
    lvObj.fwProductShadows = normalizeFwProductShadows(lvObj.fwProductShadows);
    lvObj.fwProductNames = normalizeFwProductNames(lvObj.fwProductNames);
    lvObj.capSeconds = Math.max(0, Math.trunc(Number(lvObj.capSeconds) || 0)); // 0 = no cap
    lvObj.stopAtZero = Boolean(lvObj.stopAtZero);
    const widgetSettings = normalizeWidgetSettings(lvObj.widgetSettings);
    widgetSettings.dayClock.setAt ??= Date.now();
    lvObj.widgetSettings = widgetSettings;
    lvObj.fwActivity = normalizeFwActivity(lvObj.fwActivity);
    // all-time sub tallies: coerce (pg may hand back strings; a brand-new user has none yet -> 0)
    lvObj.subCountTwitch = Math.max(0, Math.trunc(Number(lvObj.subCountTwitch) || 0));
    lvObj.subCountYoutube = Math.max(0, Math.trunc(Number(lvObj.subCountYoutube) || 0));
    lvObj.subCountKick = Math.max(0, Math.trunc(Number(lvObj.subCountKick) || 0));
    lvObj.twitchStatus = false;
    lvObj.twitchError = "";
    lvObj.merchValues = {};
    lvObj.slStatus = false;
    lvObj.slError = "";
    lvObj.fourthwallStatus = false;
    lvObj.fourthwallError = "";
    lvObj.fourthwallLastOkAt = 0;
    lvObj.twitchSubsStatus = false;
    lvObj.twitchSubsError = "";
    lvObj.twitchBotError = "";
    lvObj.twitchBotPending = undefined;
    lvObj.twitchSubsLastOkAt = 0;
    lvObj.lastEventAt = {};
    const existingSession = getUserSession(lvObj.userId);
    if (existingSession.userId != 0){
        console.log(`loginUser: WARNING! Already existing userId ${existingSession.userId} is logged in! Logging them out first!`);
        logoutUser(existingSession.userId);
    }

    sessions.push(lvObj);
    const curSession = sessions[sessions.length - 1];
    // one platform failing to spin up must not abort the login or the other platforms
    try {
        if (curSession.connections.twitch.channel)
            curSession.conTMI = connectTwitchFor(curSession);
    } catch (err) {
        reportError(curSession.userId, `connecting Twitch for ${curSession.name}`, err);
    }
    try {
        if (curSession.connections.streamlabs.token)
            curSession.conSL = connectStreamlabsFor(curSession);
    } catch (err) {
        reportError(curSession.userId, `connecting Streamlabs for ${curSession.name}`, err);
    }
    try {
        if (curSession.connections.fourthwall.username && curSession.connections.fourthwall.password)
            curSession.conFW = connectFourthwallFor(curSession);
    } catch (err) {
        reportError(curSession.userId, `connecting Fourthwall for ${curSession.name}`, err);
    }
    try {
        if (twitchSubsReady(curSession))
            curSession.conTwitchSubs = connectTwitchSubsFor(curSession);
    } catch (err) {
        reportError(curSession.userId, `connecting Twitch subs for ${curSession.name}`, err);
    }
    try {
        if (kickPointsReady(curSession))
            curSession.conKickPoints = connectKickPointsFor(curSession);
    } catch (err) {
        reportError(curSession.userId, `connecting Kick channel points for ${curSession.name}`, err);
    }
    try {
        resumeChatModes(curSession);
    } catch (err) {
        reportError(curSession.userId, `resuming chat modes for ${curSession.name}`, err);
    }
    console.log(`${curSession.name} has logged in!`);
}

export function logoutUser(id: number){
    const curIndex = getUserSessionIndexById(id);
    const curSession = sessions[curIndex];
    if (curIndex == -1){
        console.log(`logoutUser: WARNING! Could not log out the user with userId ${id}. They are not registered as a logged in user!`);
        return;
    }
    // mark detached so a late platform event (fired before the clients fully close) is dropped by the handler.
    // teardown is best-effort: one connector failing to close must not keep the session (or the others) alive.
    curSession.loggedOut = true;
    resetFwMessages(curSession.userId);
    endFiresaleTimers(id); // a pending phase timer must not fire against a detached session
    endRaffleTimers(id);
    endMysteryBoxTimers(id);
    endQuickReviveTimers(id);
    endDropTimers(id);
    endPauseTimer(id);     // otherwise the pause tick keeps dragging a detached session's deadline forward
    endBoostTimer(id);
    forgetTwitchBot(id);   // a cached access token must not outlive the session it belongs to
    try {
        if (curSession.conSL)
            curSession.conSL.disconnect();
    } catch (err) {
        console.log("Streamlabs disconnect failed:", err);
    }
    try {
        if (curSession.conTMI) // rejects if the client never connected — that's fine, just log it
            curSession.conTMI.disconnect().catch((err: any)=>console.log("TMI disconnect failed:", err && err.message));
    } catch (err) {
        console.log("TMI disconnect failed:", err);
    }
    try {
        if (curSession.conTwitchSubs)
            curSession.conTwitchSubs.disconnect();
    } catch (err) {
        console.log("Twitch subs disconnect failed:", err);
    }
    try {
        if (curSession.conFW)
            curSession.conFW.disconnect();
    } catch (err) {
        console.log("Fourthwall disconnect failed:", err);
    }
    try {
        if (curSession.conKickPoints)
            curSession.conKickPoints.disconnect();
    } catch (err) {
        console.log("Kick channel points disconnect failed:", err);
    }
    forgetKickPoints(id);
    sessions.splice(curIndex,1);
    console.log(`${curSession.name} has logged out!`);
}
