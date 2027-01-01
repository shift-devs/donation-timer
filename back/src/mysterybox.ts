// mysterybox: a prize wheel chat earns by putting items up for firesale. fourthwall announces a giveaway,
// firesale.ts parses out who gifted it, and that person is credited ONE box (see grantMysteryBox below).
// they spend it with "!mb open" in chat, which takes over the /mysterybox browser source: the music plays,
// the prize images cycle past, and the reel lands on one. that prize's effect then fires for real.
//
// two halves, and they are stored differently on purpose:
//   * WHO OWNS WHAT is a ledger. it's earned, it's spent, and it has to survive a restart the way a wallet
//     does — so it's persisted (session.mysteryBoxes, its own jsonb column).
//   * THE OPEN HAPPENING RIGHT NOW is live state, like a firesale run: never persisted, so a process that
//     dies mid-spin comes back with the source idle rather than resurrecting a reel nobody is watching. the
//     box is already spent at that point, which is the right way round — a crash must not mint boxes.
//
// ONE OPEN AT A TIME. the whole point is that the overlay is a single reel with a single soundtrack, so while
// a box is open every other "!mb open" is dropped on the floor, silently, and those chatters keep their boxes.
// what does NOT hold that lock is a prize's AFTER-EFFECT: a 3 minute timer pause outlives the reveal by a long
// way, and blocking the next open until it wore off would make the rarest prizes feel like a punishment.
//
// the effects are the part that actually touches the rest of the app (the timer, the /events sources, the text
// boxes), so they all go through applyEffect() — one place that knows what a prize is allowed to do.

import { TimerUserSession, TimerEvent } from "./types";
import { emitMysteryBox, emitSchizoLine, emitTerminal, emitSync, reportError } from "./bus";
import { addToEndTime, pauseTimerFor, startTimeBoost } from "./timer";
import { activeChatters, chatterName, chatterByDisplayName, chatTimeoutMany, chatTimeoutOne, canTimeout, chatSay, chatAnnounce, shieldLedger, ACTIVE_WINDOW_MS, ROSTER_KEEP_MS } from "./chat";
import { Ledger, ledgerKey, ledgerCount, ledgerGrant, ledgerRename, normalizeLedger } from "./ledger";
import { setTextBoxText } from "./textBoxes";
import { recordGiveawayWin, giveawayName } from "./giveaways";
import { MB_ACTIONS, mbPermission } from "./chatPermissions";
import { schizoStarted } from "./platforms/localVoices";
import { testTimerEvent } from "./scheduler";
import { runCommandLine } from "./runCommand";
import { twitchBotReady, botChatMode, botSetChatMode, ChatModeField, describeError as describeBotError } from "./platforms/twitchBot";
import { makeEquation } from "./algebra";
import { miSettings, michelinPrizes, boxGame, gameNow, michelinLive, gameOnTv, michelinChatCommand, addMichelinOpen, michelinPending, waitingForKitchen, UNTAKEN_REFUND_MS, TAKEN_REFUND_MS, MichelinOpen } from "./michelin";
import { ledgerKey as loginKey } from "./ledger";
import { DEFAULT_QUICK_REVIVE, normalizeQuickRevive, isReviving, startQuickRevive, endQuickRevive, startChallenge, sayTime, randomChatter, setBoxPayer, shotLanded } from "./quickRevive";

const MAX_NAME = 25;          // twitch's own username ceiling
// what a twitch login may actually contain. used to gate the places a chat-supplied name is acted on or
// repeated back INTO chat.
const TWITCH_LOGIN = /^[a-zA-Z0-9_]{1,25}$/;

// a name as somebody actually types it at another person, reduced to the login underneath.
// "@Victim," is one word to a human and three problems to a parser: the @ twitch's autocomplete adds, the
// capitals of a display name, and the punctuation of an ordinary sentence. all three are the writer being
// normal, so none of them should cost a shot.
function targetLogin(raw: any): string {
    return String(raw || "")
        .trim()
        .replace(/^@+/, "")
        .replace(/[.,!?;:'"()\[\]]+$/, "")
        .trim();
}

// …and when what's left still isn't a login, it may be a DISPLAY name — which is what chat sees and what
// twitch's autocomplete inserts. anyone who has spoken can be found that way.
function resolveTarget(session: TimerUserSession, raw: any): string {
    const cleaned = targetLogin(raw);
    if (TWITCH_LOGIN.test(cleaned))
        return cleaned.toLowerCase();
    return chatterByDisplayName(session, cleaned);
}
const MAX_PRIZE_NAME = 60;
const MAX_BLURB = 120;        // the line under the prize name on stream
const MAX_PATH = 300;         // an image/sound filename, or a full url
// how many prizes may be sent past the marker on one spin. the spin always takes spinSec whatever this is,
// so raising it doesn't lengthen the spin — it speeds the reel up, which is the point of having it.
const MIN_SPIN_TILES = 5;
const MAX_SPIN_TILES = 200;
// tiles held either side of the run so the strip never shows its own ends. the source has room for ~3.5 at a
// time, so three each side means there is always art to the left of where the spin starts and to the right of
// where it lands — which is the whole illusion: a reel that could have carried on turning either way.
const REEL_PAD = 3;

// the effects a prize is allowed to have. anything not on this list can't be configured, so a bad payload
// from the dashboard can only ever produce a dud.
export const EFFECT_KINDS = ["none", "addTime", "removeTime", "pauseTimer", "timebomb", "timeBoost", "nuke", "emp", "emoteOnly", "subOnly", "raygun", "thundergun", "fuckyougun", "firstaid", "extraBoxes", "chant", "infection", "jukebox", "schizo", "playEvent", "textBox", "command", "doubleTime", "rollcall", "shield", "potato", "cup", "vote", "voteup", "weenie", "shell", "algebra", "wonderBoxes", "icestaff", "beatemup", "bff", "monkeybomb", "giveaway"];
const BOMB_REWARDS = ["time", "boxes"];
// which wallet a game that pays boxes pays into
const BOX_KINDS = ["mystery", "wonder", "michelin"];
// how long a jukebox track may run before the server gives up waiting to hear it finished. the SOURCE says
// when the clip ends (it's the only thing that knows), but a source that isn't open never will, and a
// "now playing" that never clears would be a lie on the tab.
const JUKEBOX_MAX_MS = 30 * 60 * 1000;
// the longest a schizo prize may keep chat being read aloud, and the most of one line that gets read. the
// source speaks with the browser's own voice, one line at a time, so a wall of text would put it minutes
// behind chat before the first sentence was out.
const SCHIZO_MAX_SEC = 3600;
const SCHIZO_MAX_LINE = 200;
const MAX_PHRASE = 60;
const MAX_CHANT_TIMES = 10000;
const MAX_CHANTS = 20;
const MAX_ROUNDS = 50;
// roll call: how many phrases one can draw from, and how long a person called may take to answer
const MAX_ROLLCALL_PHRASES = 20;
const MAX_ANSWER_SEC = 300;

// one thing chat can be asked to say, inside a chant prize's list
function normalizeChant(raw: any): { phrase: string, times: number, seconds: number } | null {
    const c = raw && typeof raw === "object" ? raw : {};
    const phrase = str(c.phrase, MAX_PHRASE).trim();
    if (!phrase)
        return null;
    return { phrase, times: numIn(c.times, 1, MAX_CHANT_TIMES, 20), seconds: numIn(c.seconds, 5, 3600, 60) };
}
const MAX_CHARGES = 99;
const MAX_EXTRA_BOXES = 99;
const MAX_GIFT_SUBS_PER_BOX = 1000;
const GIFT_SUB_MODES = ["batch", "cumulative"];
const MAX_BOOST = 10;
const MAX_NUKE_SEC = 3600;    // ceiling on one nuke's timeout, well under twitch's own
const MAX_COMMAND = 1000;      // a command prize's whole text
const MAX_COMMAND_LINES = 10;  // …and how many lines of it run
const MAX_COOLDOWN_SEC = 3600; // ceiling on the wait between chat's box openings

export const DEFAULT_MYSTERYBOX = {
    // the whole feature. off = nothing is earned and nothing can be opened; the boxes people already hold
    // are kept, waiting for it to come back on.
    enabled: true,
    // whether CHAT may spend what it has. off = boxes are still earned and still banked, they just can't be
    // opened yet — for holding the spins back until the streamer is ready to react to one, without stopping
    // anybody earning in the meantime. the dashboard can still open and rehearse while this is off.
    allowOpening: true,
    // seconds chat has to wait after a box finishes (either kind) before it can open another mystery box.
    // 0 = straight away, the old behaviour. only chat waits: the dashboard can still open and test.
    cooldownSec: 0,
    // what chatters type, without the "!". the actions after it (open / count) are fixed.
    command: "mb",
    // what a ray gun charge is fired with, without the "!". "<command> <name>" shoots; on its own it says
    // how many shots the asker has left.
    raygunCommand: "raygun",
    // the thunder gun's, likewise. same mechanic as the ray gun, its own wallet, and every shot is 20 minutes.
    thundergunCommand: "thundergun",
    // first aid's. the same wallet-and-command mechanic, but it HEALS: a 1 second timeout replaces whatever
    // timeout the target is sitting in, so they're back in chat a second later.
    firstAidCommand: "firstaid",
    // the fuck you gun's: the thunder gun again, but every shot is a 24 hour timeout
    fuckYouGunCommand: "fuckyougun",
    // the ice staff's. same wallet-and-command mechanic, but it isn't aimed at anybody: "!icestaff" on its own
    // freezes the timer exactly as the timebomb prize does, set up by the ice staff prize on the list.
    iceStaffCommand: "icestaff",
    // the monkey bomb's: "!monkey" throws one, set up by the monkey bomb prize on the list
    monkeyCommand: "monkey",
    // "!raygun random" (and the thunder gun's and fuck you gun's): who can be hit — anybody who has typed in
    // this many minutes
    randomShotMin: 10,
    // which set of prizes is in play. a prize belongs to a profile (or to none, which means always), so the
    // streamer can keep a pile of game-specific prizes set up and switch to them when they switch games
    // without disabling anything by hand. "" = only the prizes that belong to no profile.
    activeProfile: "",
    // credit the gifter named in fourthwall's giveaway announcement with one box per giveaway. off = boxes
    // are only handed out by hand, from the tab or the terminal.
    grantOnFiresale: true,
    // WHICH giveaways earn one. each entry is matched against the item fourthwall announced; empty means
    // every giveaway does, which is what this did before the list existed.
    firesaleItems: [] as string[],
    // how many boxes each item put up earns. multiplied by the giveaway's quantity, so six of something at
    // 2 per item is twelve boxes.
    firesaleBoxes: 1,
    // gifting subs earns boxes too, one per giftSubsPerBox. counts subs, not tier points, across twitch,
    // youtube and kick alike. "batch" wants that many in ONE gift (a bomb of 50 against 25 earns two);
    // "cumulative" keeps a running tally per gifter (see giftSubProgress), so five gifts of five earn one.
    giftSubsEnabled: false,
    giftSubsPerBox: 25,
    giftSubsMode: "batch",
    // nudge somebody sitting on an unopened box when they talk in chat, at most once every remindEveryMin
    remindUnopened: true,
    remindEveryMin: 60,
    // twitch channel points: redeeming the custom reward with this title puts boxes in the redeemer's wallet.
    // it never OPENS one — one box runs at a time, so the redeemer spends it with "!mb open" when they like.
    // needs the broadcaster's own authorization (Connections tab, "Twitch active subs"), which carries the
    // channel points scope.
    pointsEnabled: false,
    pointsReward: "",
    pointsBoxes: 1,
    // a file in public/media, played from the top of the spin. it isn't looped: it's a stinger the length of
    // one open, and looping it would have the tail of the last spin still going under the reveal.
    music: "",
    volume: 0.7,
    // how long the reel cycles before it lands. the source eases it to a stop over exactly this long.
    spinSec: 6,
    // how many prizes fly past the marker in that time. this is the reel's SPEED: the spin lasts spinSec
    // either way, so more prizes over the same seconds is a faster reel, not a longer one.
    spinTiles: 20,
    // how long the prize stays up after the reel lands, before the source goes back to drawing nothing
    revealHoldSec: 8,
    bgColor: "transparent",
    titleColor: "#ffd400",
    nameColor: "#ffffff",
    // the prize list itself — see normalizePrize
    prizes: [] as any[],
    // the hand-started challenge that runs on the same source — see quickRevive.ts
    quickRevive: DEFAULT_QUICK_REVIVE,
};

export const DEFAULT_PRIZE = {
    name: "",
    profile: "",
    enabled: true,
    // relative rarity: a prize's odds are its weight over the total weight of every ENABLED prize with a
    // weight above zero. so 1 against three 10s is roughly a 3% prize, and the operator never has to make
    // the numbers add up to anything in particular.
    weight: 10,
    // the same again for the WONDER box. there's one prize list: every prize has a rarity in each box, and 0
    // keeps it out of that box. new prizes start out mystery-box only.
    wonderWeight: 0,
    // a visual gag: at rarity 0 it can never be won, but with this on it still scrolls past on the reel —
    // the near-miss on something chat can see but nobody will ever get
    gag: false,
    // a file in public/prizes, or a full url. this is what cycles past in the reel.
    image: "",
    // a file in public/media, played once when the reel lands on this prize
    sound: "",
    volume: 1,
    // an optional second line under the name on stream, e.g. "+5 MINUTES"
    blurb: "",
    effect: { kind: "none", seconds: 0, factor: 2, percent: 50, charges: 5, boxes: 2, chants: [] as any[], rounds: 3, rewardSeconds: 300, phrases: [] as string[], answerSeconds: 30, streak: false, winSound: "", winVolume: 1, failSound: "", failVolume: 1, track: "", trackVolume: 0.8, timeoutSeconds: 600, unique: true, topCount: 3, bombGoalSec: 0, bombReward: "time", bombLastBoxes: 0, infectGoal: 5, infectBoxes: 0, shotBoxes: 0, countSound: "", countVolume: 1, boxKind: "mystery", loopSound: "", loopVolume: 0.6, freezeColor: "#5bd5ff", freezePulse: false, eventId: "", box: "", text: "", command: "", giveaway: "" },
};

const HEX = /^#[0-9a-fA-F]{6}$/;
const TRANSPARENT = "transparent";

function hexOr(v: any, fallback: string, extra?: string): string {
    const s = typeof v === "string" ? v.trim() : "";
    if (extra && s === extra)
        return s;
    return HEX.test(s) ? s : fallback;
}

function numIn(v: any, min: number, max: number, fallback: number): number {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
}

function str(v: any, max: number): string {
    return typeof v === "string" ? v.slice(0, max) : "";
}

// ---------------------------------------------------------------------------
// config
// ---------------------------------------------------------------------------

function normalizeEffect(raw: any): any {
    const r = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const kind = EFFECT_KINDS.includes(r.kind) ? r.kind : "none";
    return {
        kind,
        // shared by every timed effect: how much time to add/take, how long to pause, how long a text box
        // holds its words. one field rather than four, because only one of them is ever live at a time.
        seconds: numIn(r.seconds, 0, 24 * 3600, 0),
        // timeBoost: what every contribution's time is multiplied by while it lasts. 2 is the bonfire sale.
        factor: Math.min(MAX_BOOST, Math.max(1, Number.isFinite(Number(r.factor)) ? Number(r.factor) : 2)),
        // nuke: what share of the chatters who are actually talking get timed out
        percent: numIn(r.percent, 1, 100, 50),
        // raygun: how many shots the winner is credited with. each one is `seconds` long.
        charges: numIn(r.charges, 1, MAX_CHARGES, 5),
        // extraBoxes: how many more boxes the winner is handed. they can be opened straight away, so a prize
        // like this can chain — the rarity on the tab only ever describes ONE spin.
        // 0 is only offered by Solve for X (time-only); every other prize that pays boxes checks for > 0
        boxes: numIn(r.boxes, 0, MAX_EXTRA_BOXES, 2),
        // chant: the pool of things chat may be asked to say — each round draws one — how many rounds have
        // to be cleared, and what clearing them all pays. a prize saved before the list existed carried one
        // phrase/times on the effect itself; that becomes a one-chant, one-round list so it plays as it did.
        chants: (Array.isArray(r.chants) ? r.chants : (r.phrase ? [{ phrase: r.phrase, times: r.times, seconds: r.seconds }] : []))
            .map(normalizeChant)
            .filter((c: any) => c)
            .slice(0, MAX_CHANTS),
        rounds: numIn(r.rounds, 1, MAX_ROUNDS, Array.isArray(r.chants) ? 3 : 1),
        rewardSeconds: numIn(r.rewardSeconds, 0, 24 * 3600, 300),
        // roll call: the phrases a person called is asked to say (one drawn per call), and how long they get.
        // the game's length is `seconds`, and what one answer is worth is `rewardSeconds`.
        phrases: Array.isArray(r.phrases)
            ? r.phrases
                .map((v: any) => str(v, MAX_PHRASE).trim())
                .filter((v: string, i: number, all: string[]) => v && all.indexOf(v) === i)
                .slice(0, MAX_ROLLCALL_PHRASES)
            : [],
        answerSeconds: numIn(r.answerSeconds, 5, MAX_ANSWER_SEC, 30),
        // chant: the lines have to be back to back — anything else said in between resets the count
        streak: !!r.streak,
        // chant: count each chatter once a round, so the goal is PEOPLE saying it rather than lines. on unless
        // switched off — the client asked for this to be how it works, prizes saved before it existed included.
        unique: r.unique === undefined ? true : !!r.unique,
        // shell: how many shells the opener picks from (the prize is under one)
        shells: numIn(r.shells, 2, 10, 3),
        // algebra: how hard the equation is — 1 brackets on one side, 2 x on both sides, 3 nested brackets
        difficulty: numIn(r.difficulty, 1, 3, 2),
        // shell: the art each shell is drawn as, with its number over it. a file in public/prizes or a full
        // url, like a prize's art. blank = the plain coloured shells.
        shellImage: str(r.shellImage, MAX_PATH),
        // vote: how many of the most-@'d are timed out
        topCount: numIn(r.topCount, 1, 50, 3),
        // timebomb: keep it frozen this long (0 = no reward) and chat earns `bombReward` — `rewardSeconds` on
        // the timer, or `boxes` for whoever opened it
        bombGoalSec: numIn(r.bombGoalSec, 0, 24 * 3600, 0),
        bombReward: BOMB_REWARDS.includes(r.bombReward) ? r.bombReward : "time",
        // timebomb / ice staff: boxes for whoever contributed LAST before it went off (0 = none)
        bombLastBoxes: numIn(r.bombLastBoxes, 0, MAX_EXTRA_BOXES, 0),
        // infection: anybody who infects MORE than infectGoal people earns infectBoxes (0 = off), once a game;
        // and shooting somebody infected with a gun earns the shooter shotBoxes (0 = off)
        infectGoal: numIn(r.infectGoal, 0, 1000, 5),
        infectBoxes: numIn(r.infectBoxes, 0, MAX_EXTRA_BOXES, 0),
        shotBoxes: numIn(r.shotBoxes, 0, MAX_EXTRA_BOXES, 0),
        // the games that count something up (a pass, an answer, an infection, a hit, a pair, a monkey…): a
        // one-shot the source plays each time the count goes up. blank = silent.
        countSound: str(r.countSound, MAX_PATH),
        countVolume: Math.min(1, Math.max(0, Number.isFinite(Number(r.countVolume)) ? Number(r.countVolume) : 1)),
        // every game that pays boxes (cup and ball, solve for x, shell game, vote 'em up, a timebomb's "boxes"
        // reward, and an ice staff's): which kind. mystery unless set, which is what they all paid before.
        boxKind: BOX_KINDS.includes(r.boxKind) ? r.boxKind : "mystery",
        // chant: the one-shots for making it and for running out of time. `loopSound` is the music under it.
        winSound: str(r.winSound, MAX_PATH),
        winVolume: Math.min(1, Math.max(0, Number.isFinite(Number(r.winVolume)) ? Number(r.winVolume) : 1)),
        failSound: str(r.failSound, MAX_PATH),
        failVolume: Math.min(1, Math.max(0, Number.isFinite(Number(r.failVolume)) ? Number(r.failVolume) : 1)),
        // infection: how long everyone still infected when the clock runs out is timed out for
        timeoutSeconds: numIn(r.timeoutSeconds, 1, MAX_NUKE_SEC, 600),
        // jukebox: the long clip that plays through in the background, once, and its volume
        track: str(r.track, MAX_PATH),
        trackVolume: Math.min(1, Math.max(0, Number.isFinite(Number(r.trackVolume)) ? Number(r.trackVolume) : 0.8)),
        // schizo: how the browser's voice reads chat out — speed, pitch, how loud — and whether it names who
        // said each line first
        ttsRate: Math.min(2, Math.max(0.5, Number.isFinite(Number(r.ttsRate)) ? Number(r.ttsRate) : 1)),
        ttsPitch: Math.min(2, Math.max(0, Number.isFinite(Number(r.ttsPitch)) ? Number(r.ttsPitch) : 1)),
        ttsVolume: Math.min(1, Math.max(0, Number.isFinite(Number(r.ttsVolume)) ? Number(r.ttsVolume) : 1)),
        sayNames: !!r.sayNames,
        // timeBoost: a track looped for as long as the sale runs, as opposed to the prize's own `sound`,
        // which is the one-shot that plays as the reel stops on it
        loopSound: str(r.loopSound, MAX_PATH),
        loopVolume: Math.min(1, Math.max(0, Number.isFinite(Number(r.loopVolume)) ? Number(r.loopVolume) : 0.6)),
        // timebomb: what the countdown's digits turn while it's frozen. blank = leave them alone.
        freezeColor: hexOr(r.freezeColor, ""),
        // …and whether they BEAT between their normal colour and that one instead of simply turning it
        freezePulse: !!r.freezePulse,
        eventId: str(r.eventId, 100),          // playEvent: which configured timer event's clip to fire
        box: str(r.box, 100),                  // textBox: which /text source, by name or id
        text: str(r.text, 500),                // textBox: the words to put on it
        command: str(r.command, MAX_COMMAND),  // command: terminal command(s) to run, one per line
        // giveaway: which giveaway landing it wins. the minigames with a winner (cup, algebra, shell, voteup)
        // carry it too: set, their winner also wins it. blank = no giveaway. either way the win is logged on
        // the Giveaways tab for the client to ship (giveaways.ts).
        giveaway: giveawayName(r.giveaway),
    };
}

function normalizePrize(raw: any, i: number): any | null {
    if (!raw || typeof raw !== "object")
        return null;
    const d = DEFAULT_PRIZE;
    return {
        id: typeof raw.id === "string" && raw.id ? raw.id.slice(0, 100) : `p${i + 1}`,
        name: str(raw.name, MAX_PRIZE_NAME).trim(),
        // which profile this belongs to. blank = no profile, which means it's in play whatever is selected.
        profile: str(raw.profile, 60).trim(),
        enabled: raw.enabled === undefined ? d.enabled : !!raw.enabled,
        weight: numIn(raw.weight, 0, 1000, d.weight),
        wonderWeight: numIn(raw.wonderWeight, 0, 1000, d.wonderWeight),
        gag: !!raw.gag,
        image: str(raw.image, MAX_PATH),
        sound: str(raw.sound, MAX_PATH),
        volume: Math.min(1, Math.max(0, Number.isFinite(Number(raw.volume)) ? Number(raw.volume) : d.volume)),
        blurb: str(raw.blurb, MAX_BLURB),
        effect: normalizeEffect(raw.effect),
    };
}

export function normalizePrizes(raw: any): any[] {
    if (!Array.isArray(raw))
        return [];
    const out: any[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < raw.length; i++){
        const prize = normalizePrize(raw[i], i);
        if (!prize)
            continue;
        // ids have to be unique: a landed reel names one, and duplicates would fight over which effect fires
        if (seen.has(prize.id))
            prize.id = `${prize.id}_${i}`;
        seen.add(prize.id);
        out.push(prize);
    }
    return out;
}

export function normalizeMysteryBox(raw: any): any {
    const d = DEFAULT_MYSTERYBOX;
    const r = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    return {
        enabled: r.enabled === undefined ? d.enabled : !!r.enabled,
        allowOpening: r.allowOpening === undefined ? d.allowOpening : !!r.allowOpening,
        cooldownSec: numIn(r.cooldownSec, 0, MAX_COOLDOWN_SEC, d.cooldownSec),
        // stored without the "!" so the ui and the chat matcher can't disagree about whether it's there
        command: (typeof r.command === "string" ? r.command.trim().replace(/^!/, "").toLowerCase().slice(0, 30) : "") || d.command,
        raygunCommand: (typeof r.raygunCommand === "string" ? r.raygunCommand.trim().replace(/^!/, "").toLowerCase().slice(0, 30) : "") || d.raygunCommand,
        thundergunCommand: (typeof r.thundergunCommand === "string" ? r.thundergunCommand.trim().replace(/^!/, "").toLowerCase().slice(0, 30) : "") || d.thundergunCommand,
        firstAidCommand: (typeof r.firstAidCommand === "string" ? r.firstAidCommand.trim().replace(/^!/, "").toLowerCase().slice(0, 30) : "") || d.firstAidCommand,
        fuckYouGunCommand: (typeof r.fuckYouGunCommand === "string" ? r.fuckYouGunCommand.trim().replace(/^!/, "").toLowerCase().slice(0, 30) : "") || d.fuckYouGunCommand,
        iceStaffCommand: (typeof r.iceStaffCommand === "string" ? r.iceStaffCommand.trim().replace(/^!/, "").toLowerCase().slice(0, 30) : "") || d.iceStaffCommand,
        monkeyCommand: (typeof r.monkeyCommand === "string" ? r.monkeyCommand.trim().replace(/^!/, "").toLowerCase().slice(0, 30) : "") || d.monkeyCommand,
        randomShotMin: numIn(r.randomShotMin, 1, RANDOM_SHOT_MAX_MIN, d.randomShotMin),
        activeProfile: str(r.activeProfile, 60).trim(),
        grantOnFiresale: r.grantOnFiresale === undefined ? d.grantOnFiresale : !!r.grantOnFiresale,
        firesaleItems: Array.isArray(r.firesaleItems)
            ? r.firesaleItems
                .map((v: any) => str(v, 200).trim())
                .filter((v: string, i: number, all: string[]) => v && all.indexOf(v) === i)
                .slice(0, 50)
            : d.firesaleItems,
        firesaleBoxes: numIn(r.firesaleBoxes, 1, MAX_EXTRA_BOXES, d.firesaleBoxes),
        giftSubsEnabled: r.giftSubsEnabled === undefined ? d.giftSubsEnabled : !!r.giftSubsEnabled,
        giftSubsPerBox: numIn(r.giftSubsPerBox, 1, MAX_GIFT_SUBS_PER_BOX, d.giftSubsPerBox),
        giftSubsMode: GIFT_SUB_MODES.includes(r.giftSubsMode) ? r.giftSubsMode : d.giftSubsMode,
        remindUnopened: r.remindUnopened === undefined ? d.remindUnopened : !!r.remindUnopened,
        remindEveryMin: numIn(r.remindEveryMin, 5, 24 * 60, d.remindEveryMin),
        pointsEnabled: r.pointsEnabled === undefined ? d.pointsEnabled : !!r.pointsEnabled,
        pointsReward: str(r.pointsReward, 45).trim(),
        pointsBoxes: numIn(r.pointsBoxes, 1, MAX_EXTRA_BOXES, d.pointsBoxes),
        music: str(r.music, MAX_PATH),
        volume: Math.min(1, Math.max(0, Number.isFinite(Number(r.volume)) ? Number(r.volume) : d.volume)),
        spinSec: numIn(r.spinSec, 1, 30, d.spinSec),
        spinTiles: numIn(r.spinTiles, MIN_SPIN_TILES, MAX_SPIN_TILES, d.spinTiles),
        revealHoldSec: numIn(r.revealHoldSec, 1, 60, d.revealHoldSec),
        bgColor: hexOr(r.bgColor, d.bgColor, TRANSPARENT),
        titleColor: hexOr(r.titleColor, d.titleColor),
        nameColor: hexOr(r.nameColor, d.nameColor),
        prizes: normalizePrizes(r.prizes),
        quickRevive: normalizeQuickRevive(r.quickRevive),
    };
}

// ---------------------------------------------------------------------------
// the wonder box
// ---------------------------------------------------------------------------
//
// a second prize wheel with its own prizes, its own wallet and its own chat command, earned by FIRESALES only
// (the mystery box keeps bingo, gifted subs, channel points and raffles). it isn't a profile of the mystery box
// because a mystery box prize can hand out wonder boxes. it spins on the same /mysterybox source with the
// mystery box's reel settings and colours, and the same one-at-a-time lock covers both: a wonder box can't
// start over a mystery box and vice versa.

export type BoxKind = "mystery" | "wonder" | "michelin";

export const DEFAULT_WONDERBOX = {
    enabled: true,
    allowOpening: true,
    // the same as the mystery box's, for the next wonder box
    cooldownSec: 0,
    command: "wb",
    activeProfile: "",
    // the firesale earning rules, which used to be on the mystery box (see normalizeWonderBox's seeding)
    grantOnFiresale: true,
    firesaleItems: [] as string[],
    firesaleBoxes: 1,
    // blank = play the mystery box's spin music
    music: "",
    volume: 0.7,
    // how a wonder box looks on the overlay while it spins: its own title colour, and the colour the title
    // and the winning tile pulse in — so the two boxes can be told apart at a glance
    titleColor: "#c77dff",
    pulseColor: "#b14bff",
};

// `seed` is the mystery box's settings. a channel that has never saved a wonder box gets the firesale rules
// the mystery box had, so moving firesales over doesn't change WHICH giveaways earn a box or how many.
export function normalizeWonderBox(raw: any, seed?: any): any {
    const d = DEFAULT_WONDERBOX;
    let r = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    if (!Object.keys(r).length && seed && typeof seed === "object")
        r = { grantOnFiresale: seed.grantOnFiresale, firesaleItems: seed.firesaleItems, firesaleBoxes: seed.firesaleBoxes };
    return {
        enabled: r.enabled === undefined ? d.enabled : !!r.enabled,
        allowOpening: r.allowOpening === undefined ? d.allowOpening : !!r.allowOpening,
        cooldownSec: numIn(r.cooldownSec, 0, MAX_COOLDOWN_SEC, d.cooldownSec),
        command: (typeof r.command === "string" ? r.command.trim().replace(/^!/, "").toLowerCase().slice(0, 30) : "") || d.command,
        activeProfile: str(r.activeProfile, 60).trim(),
        grantOnFiresale: r.grantOnFiresale === undefined ? d.grantOnFiresale : !!r.grantOnFiresale,
        firesaleItems: Array.isArray(r.firesaleItems)
            ? r.firesaleItems
                .map((v: any) => str(v, 200).trim())
                .filter((v: string, i: number, all: string[]) => v && all.indexOf(v) === i)
                .slice(0, 50)
            : d.firesaleItems,
        firesaleBoxes: numIn(r.firesaleBoxes, 1, MAX_EXTRA_BOXES, d.firesaleBoxes),
        music: str(r.music, MAX_PATH),
        volume: Math.min(1, Math.max(0, Number.isFinite(Number(r.volume)) ? Number(r.volume) : d.volume)),
        titleColor: hexOr(r.titleColor, d.titleColor),
        pulseColor: hexOr(r.pulseColor, d.pulseColor),
    };
}

// the wonder box used to keep a prize list of its own. there's one list now, with a rarity per box, so a
// channel that set wonder prizes up gets them moved onto the mystery box's list — out of the mystery box
// (rarity 0 there) and at the rarity they had in the wonder box. run once on load; the wonder box's settings
// stop carrying prizes from then on, so it never runs twice.
export function foldWonderPrizes(mbCfg: any, rawWb: any): any {
    const old = rawWb && typeof rawWb === "object" && Array.isArray(rawWb.prizes) ? normalizePrizes(rawWb.prizes) : [];
    if (!old.length)
        return mbCfg;
    const moved = old.map((p: any) => ({ ...p, weight: 0, wonderWeight: p.weight }));
    // normalizePrizes renames any id the two lists share, so a landed reel can't be ambiguous
    return { ...mbCfg, prizes: normalizePrizes(mbCfg.prizes.concat(moved)) };
}

// the one prize list, as one kind of box sees it: `weight` is that box's rarity. everything that draws, builds
// a reel or shows odds reads the prizes through here, so the rest of the code doesn't care which box it is.
export function boxPrizes(session: TimerUserSession, kind: BoxKind): any[] {
    if (kind === "michelin")
    {
        // its own list: the events of whichever game is on (michelin.ts). a box that's spinning keeps the list it was
        // opened on, even if the game changes before it lands
        const mb = getMysteryBox(session);
        return michelinPrizes(session, mb.phase !== "idle" && mb.kind === "michelin" && mb.game ? mb.game : boxGame(session));
    }
    const prizes = mbSettings(session).prizes;
    return kind === "wonder" ? prizes.map((p: any) => ({ ...p, weight: p.wonderWeight })) : prizes;
}

export function wbSettings(session: TimerUserSession): any {
    return session.wonderBoxSettings || (session.wonderBoxSettings = normalizeWonderBox(null, session.mysteryBoxSettings));
}

// the settings of one kind of box. both carry enabled / allowOpening / command / activeProfile / music /
// volume, which is all the spinning and the chat half need. the prizes come from boxPrizes.
export function boxSettings(session: TimerUserSession, kind: BoxKind): any {
    return kind === "wonder" ? wbSettings(session) : kind === "michelin" ? miSettings(session) : mbSettings(session);
}

export function boxWord(kind: BoxKind): string {
    return kind === "wonder" ? "wonder box" : kind === "michelin" ? "Michelin box" : "mystery box";
}

// how the terminal tags a box's lines
export function boxTag(kind: BoxKind): string {
    return kind === "wonder" ? "WONDERBOX" : kind === "michelin" ? "MICHELINBOX" : "MYSTERYBOX";
}

function boxesWord(kind: BoxKind, n: number): string {
    return `${boxWord(kind)}${n === 1 ? "" : "es"}`;
}

// what an item name is compared as. fourthwall writes its product names with em dashes and curly quotes and
// the announcement carries them through verbatim, so a rule typed with a plain hyphen would never match the
// item it names — which would look like the feature is simply broken.
export function matchable(s: any): string {
    return String(s || "")
        .toLowerCase()
        .replace(/[\u2018\u2019]/g, "'")
        .replace(/[\u201c\u201d]/g, '"')
        .replace(/[\u2013\u2014]/g, "-")
        .replace(/\s+/g, " ")
        .trim();
}

// does a giveaway of this item earn the gifter a (wonder) box?
// an empty list means every giveaway does — that's what this did before the list existed, and it's the
// right default for somebody who hasn't thought about it yet.
// a rule matches if the announced item CONTAINS it, so "box of 8" covers "Box of 8 Packs - 10 Years
// Running" without the operator having to reproduce fourthwall's full product name exactly.
export function earnsBoxFor(session: TimerUserSession, prize: any): boolean {
    const rules = wbSettings(session).firesaleItems;
    if (!rules.length)
        return true;
    const item = matchable(prize);
    if (!item)
        return false; // a giveaway with no item named can't be matched against a list that names some
    return rules.some((r: string) => {
        const rule = matchable(r);
        return !!rule && item.includes(rule);
    });
}

export function mbSettings(session: TimerUserSession): any {
    return session.mysteryBoxSettings || (session.mysteryBoxSettings = normalizeMysteryBox(null));
}

// is this prize part of the set currently in play? a prize with no profile always is — that's the pile
// that's true whatever is being played — and a prize with one is in only while that profile is selected.
export function inActiveProfile(cfg: any, prize: any): boolean {
    return !prize.profile || prize.profile === cfg.activeProfile;
}

// the prizes that can actually be landed on: enabled, worth something, and in the set that's in play.
function winnablePrizes(session: TimerUserSession, kind: BoxKind = "mystery"): any[] {
    const cfg = boxSettings(session, kind);
    return boxPrizes(session, kind).filter((p: any) => p.enabled && p.weight > 0 && inActiveProfile(cfg, p));
}

// the gags: rarity 0, so never drawn, but switched on to be SEEN on the reel
function gagPrizes(session: TimerUserSession, kind: BoxKind): any[] {
    const cfg = boxSettings(session, kind);
    return boxPrizes(session, kind).filter((p: any) => p.enabled && p.weight <= 0 && p.gag && inActiveProfile(cfg, p));
}

export function findPrize(session: TimerUserSession, key: any, kind: BoxKind = "mystery"): any | null {
    const prizes = boxPrizes(session, kind);
    const want = String(key || "").trim();
    if (!want)
        return null;
    const lower = want.toLowerCase();
    return prizes.find((p: any) => String(p.id) === want)
        || prizes.find((p: any) => String(p.name || "").trim().toLowerCase() === lower)
        || null;
}

// ---------------------------------------------------------------------------
// the ledger: who is holding how many boxes
// ---------------------------------------------------------------------------
//
// keyed by the LOGIN, lowercased, because that's the only name twitch guarantees is stable — display names
// differ in case and can be changed. the display name is carried alongside purely so the dashboard can show
// people as they write themselves.
//
// one wrinkle worth knowing about: a box earned from a firesale is credited to the gifter name FOURTHWALL
// printed, which is a display name and not necessarily the login that later types "!mb open". when they
// differ, the box lands under a key its owner can't spend — hence renameOwner(), which the tab uses to merge
// one row into another.

export const boxKey = ledgerKey;
export const normalizeBoxes = normalizeLedger;

export function mbBoxes(session: TimerUserSession): Ledger {
    return session.mysteryBoxes || (session.mysteryBoxes = {});
}

export function wbBoxes(session: TimerUserSession): Ledger {
    return session.wonderBoxes || (session.wonderBoxes = {});
}

export function miBoxes(session: TimerUserSession): Ledger {
    return session.michelinBoxes || (session.michelinBoxes = {});
}

export function boxLedger(session: TimerUserSession, kind: BoxKind): Ledger {
    return kind === "wonder" ? wbBoxes(session) : kind === "michelin" ? miBoxes(session) : mbBoxes(session);
}

export function boxCount(session: TimerUserSession, login: any, kind: BoxKind = "mystery"): number {
    return ledgerCount(boxLedger(session, kind), login);
}

// the last few giveaways a box was minted for, per user. twitch can deliver the same announcement twice, and
// firesale.ts only dedupes runs that are still TAKING ENTRIES — a duplicate arriving after the window closed
// opens a second run, which costs a duplicate on the overlay and would mint a second box.
//
// THE WINDOW IS DELIBERATELY TINY. nothing here can tell a duplicate delivery from somebody genuinely
// putting the same item up again, so the only line that can be drawn is time — and twitch delivers a
// duplicate within a second or two of the original, never minutes later (IRC sends no history on reconnect).
//
// it started at thirty minutes and that was badly wrong: it quietly ate every repeat giveaway a regular
// gifter ran all session. the two failures are not equally bad. minting twice inflates a fun currency by one
// box; failing to mint silently robs the most generous person in the channel of something they earned, and
// nobody notices until they complain. so this errs toward minting.
const minted: { [userId: number]: { key: string, at: number }[] } = {};
const MINT_DEDUPE_MS = 15 * 1000;

export function alreadyMintedFor(userId: number, rawKey: string): boolean {
    // normalised here rather than by the caller, so this can't be defeated by the same announcement coming
    // back in a different case — everything else about the ledger is case-insensitive, and this is the one
    // place where being case-SENSITIVE mints currency twice instead of merely failing to find a row.
    const key = matchable(rawKey);
    const now = Date.now();
    const list = (minted[userId] || []).filter((m) => now - m.at < MINT_DEDUPE_MS);
    minted[userId] = list;
    if (list.some((m) => m.key === key))
        return true;
    list.push({ key, at: now });
    if (list.length > 50)
        list.splice(0, list.length - 50);
    return false;
}

// hand someone boxes (or take them, with a negative n). returns what they hold afterwards.
export function grantMysteryBox(session: TimerUserSession, login: any, displayName: any, n = 1, why = "", kind: BoxKind = "mystery"): number {
    const next = ledgerGrant(boxLedger(session, kind), login, displayName, n);
    // they know they just got it, so the first reminder waits a full cooldown from here
    if (n > 0)
        markReminded(session.userId, ledgerKey(login));
    if (why && n > 0)
        emitTerminal(session.userId, `${boxTag(kind)} — ${str(displayName, MAX_NAME) || ledgerKey(login)} earned ${n === 1 ? `a ${boxWord(kind)}` : `${n} ${boxesWord(kind, n)}`} (${why}); they hold ${next}.`, true);
    emitSync(session.userId); // the tab lists the ledger, so it has to see this promptly
    return next;
}

// a channel points redemption came in (platforms/twitchPoints.ts). the reward is matched on its title, which is
// what the streamer typed on twitch and what they'll type here. the box goes in the wallet — it doesn't open,
// because only one box runs at a time and a redemption that landed mid-spin would have nowhere to go.
// returns whether it earned anything, for the terminal.
//
// a redemption that DOESN'T earn a box says why on the terminal, once the channel points reward is set up at
// all — a title typed slightly differently from twitch's, or a switch left off, otherwise looks exactly like
// the listener being down, and the viewer has already spent their points.
export function creditChannelPoints(session: TimerUserSession, login: any, displayName: any, rewardTitle: any): boolean {
    const cfg = mbSettings(session);
    const who = str(displayName, MAX_NAME) || boxKey(login) || "somebody";
    const matches = !!cfg.pointsReward && matchable(rewardTitle) === matchable(cfg.pointsReward);
    if (!cfg.pointsReward)
        return false;
    if (!matches){
        if (cfg.enabled && cfg.pointsEnabled)
            emitTerminal(session.userId, `Channel points: ${who} redeemed "${str(rewardTitle, 60)}" — not the mystery box reward ("${cfg.pointsReward}"), so no box. If it should have been, make the title on the Mystery Box tab match Twitch's.`);
        return false;
    }
    if (!cfg.enabled || !cfg.pointsEnabled){
        emitTerminal(session.userId, `Channel points: ${who} redeemed "${str(rewardTitle, 60)}", but ${!cfg.enabled ? "the mystery box is switched off" : "the channel points reward is switched off"} on the Mystery Box tab — no box given. Refund it on Twitch or grant one by hand.`);
        return false;
    }
    const key = boxKey(login);
    if (!key){
        emitTerminal(session.userId, `Channel points: "${str(rewardTitle, 60)}" was redeemed, but Twitch didn't say by whom — no box given.`);
        return false;
    }
    const held = grantMysteryBox(session, key, who, cfg.pointsBoxes, "channel points");
    chatSay(session, `@${who} redeemed ${cfg.pointsBoxes === 1 ? "a mystery box" : `${cfg.pointsBoxes} mystery boxes`}!${howToOpen(session, held)} — you have ${held}.`);
    return true;
}

// how somebody who just got a mystery box opens it. during twitch plays !mb opens michelin boxes, so telling them to
// type it only got them "you have no Michelin boxes"
function howToOpen(session: TimerUserSession, held: number): string {
    const cfg = mbSettings(session);
    return !cfg.allowOpening ? " It's safe in your wallet until boxes can be opened"
        : michelinLive(session) ? " It's safe in your wallet and opens when Twitch Plays is over"
            : ` Type !${cfg.command} open to open ${held === 1 ? "it" : "one"}`;
}

// the bingo app on stream. it's a twitch extension ("Stream Bounty", puzzle-piece badge), not a chatter, so it
// has no login of its own to match — the caller hands over every name the raw chat line carries and this
// looks for the extension's among them. a real account can't put a space in its name, so nobody can pose as it.
// "WINNER: name" earns the 1st/2nd/3rd winner of a game BINGO_BOXES boxes; "New Game Started!" (or "Game
// Ended!") starts the places over. deliberately has no settings: it's a hidden extra.
const BINGO_SENDER = "streambounty";
const BINGO_BOXES = [3, 2, 1];

// who has already won THIS game, in order — the place they came in is how many boxes they get. kept in memory
// only: a restart mid-game forgets the places, and the next winner is treated as first.
const bingoWinners: { [userId: number]: string[] } = {};

export function isBingoSender(names: any[]): boolean {
    return names.some((n) => String(n || "").replace(/\\s|\s+/g, "").toLowerCase() === BINGO_SENDER);
}

// a line from the bingo extension. returns true when it was one of its announcements.
export function handleBingoChat(session: TimerUserSession, text: string): boolean {
    const cfg = mbSettings(session);
    const body = String(text || "").replace(/^\u0001ACTION |\u0001$/g, "").trim();
    if (/^(new game started|game ended|game started)\b/i.test(body)){
        emitTerminal(session.userId, `BINGO — ${body.replace(/!+$/, "")}; winner places reset.`);
        bingoWinners[session.userId] = [];
        return true;
    }
    const m = /^winner\s*:\s*@?(\S.*)$/i.exec(body);
    if (!m)
        return false;
    const name = str(m[1].trim(), MAX_NAME);
    // the app names the winner by display name; credit the login behind it when they've talked, so the box
    // lands where "!mb open" will look for it
    const key = chatterByDisplayName(session, name) || boxKey(name);
    const winners = bingoWinners[session.userId] || (bingoWinners[session.userId] = []);
    if (winners.includes(key))
        return true; // the same win announced twice
    winners.push(key);
    const place = winners.length;
    const n = BINGO_BOXES[place - 1] || 0;
    if (!cfg.enabled){
        emitTerminal(session.userId, `BINGO — ${name} won (#${place}), but the mystery box is switched off — no box given.`);
        return true;
    }
    if (n <= 0){
        emitTerminal(session.userId, `BINGO — ${name} won (#${place}); only the first ${BINGO_BOXES.length} winners get boxes.`);
        return true;
    }
    const held = grantMysteryBox(session, key, name, n, `bingo winner #${place}`);
    chatSay(session, `@${name} won bingo${place > 1 ? ` (#${place})` : ""} and gets ${n === 1 ? "a mystery box" : `${n} mystery boxes`}!${howToOpen(session, held)} — you have ${held}.`);
    return true;
}

// gifted subs earn the gifter boxes. in batch mode it's judged per gift bomb — twitch sends a bomb as one
// event with the whole count, which is the "gifted 25 subs" people mean. in cumulative mode every gift adds
// to the gifter's tally and each full giftSubsPerBox is cashed in, the leftover carried to the next gift.
// an anonymous gifter has nobody to credit, so they get nothing either way.
export function mbGiftProgress(session: TimerUserSession): Ledger {
    return session.giftSubProgress || (session.giftSubProgress = {});
}

export function creditGiftedSubs(session: TimerUserSession, event: TimerEvent){
    const cfg = mbSettings(session);
    // with the michelin box's gift switch on, gifted subs earn MICHELIN boxes while the kitchen is open. the rest of
    // the time they earn mystery boxes, if the mystery box's own gift switch is on. never both. the count per box and
    // the mode are the mystery box's settings either way.
    const mi = miSettings(session);
    const kind: BoxKind = mi.giftSubs && michelinLive(session) ? "michelin" : "mystery";
    if (kind === "mystery" && (!cfg.enabled || !cfg.giftSubsEnabled))
        return;
    if (event.manual || !event.gifted || event.anonymous)
        return;
    const gifter = String(event.gifter || "").trim();
    if (!gifter)
        return;
    const per = Math.max(1, cfg.giftSubsPerBox);
    const subs = Math.max(1, Math.trunc(Number(event.count) || 1));
    const gave = `gifted ${subs} sub${subs === 1 ? "" : "s"} on ${event.platform}`;
    if (cfg.giftSubsMode !== "cumulative"){
        const boxes = Math.floor(subs / per);
        if (boxes > 0)
            grantMysteryBox(session, gifter, gifter, boxes, gave, kind);
        return;
    }
    const progress = mbGiftProgress(session);
    const total = ledgerCount(progress, gifter) + subs;
    const boxes = Math.floor(total / per);
    // set the tally to the leftover: grant the difference, since ledgerGrant only adds
    ledgerGrant(progress, gifter, gifter, (total % per) - ledgerCount(progress, gifter));
    if (boxes > 0)
        grantMysteryBox(session, gifter, gifter, boxes, `${gave}, ${total} toward boxes of ${per}`, kind);
    else
        emitSync(session.userId); // the tab shows the tally
}

export function clearGiftProgress(session: TimerUserSession){
    session.giftSubProgress = {};
    emitSync(session.userId);
}

// ray gun charges: the same kind of wallet, spent with "!raygun <name>" instead of on a reel
export function mbRayguns(session: TimerUserSession): Ledger {
    return session.rayguns || (session.rayguns = {});
}

export function raygunCount(session: TimerUserSession, login: any): number {
    return ledgerCount(mbRayguns(session), login);
}

export function grantRaygun(session: TimerUserSession, login: any, displayName: any, n = 1): number {
    return grantGun(session, "raygun", login, displayName, n);
}

// the thunder gun: a second ray gun with its own wallet and command, and a fixed 20 minute shot
export function mbThunderguns(session: TimerUserSession): Ledger {
    return session.thunderguns || (session.thunderguns = {});
}

export function grantThundergun(session: TimerUserSession, login: any, displayName: any, n = 1): number {
    return grantGun(session, "thundergun", login, displayName, n);
}

// first aid kits: the same wallet again. one used on somebody swaps their timeout for a 1 second one.
export function mbFirstAid(session: TimerUserSession): Ledger {
    return session.firstAid || (session.firstAid = {});
}

export function grantFirstAid(session: TimerUserSession, login: any, displayName: any, n = 1): number {
    return grantGun(session, "firstaid", login, displayName, n);
}

// the fuck you gun: the thunder gun with a 24 hour shot, and its own wallet
export function mbFuckYouGuns(session: TimerUserSession): Ledger {
    return session.fuckYouGuns || (session.fuckYouGuns = {});
}

export function grantFuckYouGun(session: TimerUserSession, login: any, displayName: any, n = 1): number {
    return grantGun(session, "fuckyougun", login, displayName, n);
}

// ice staffs: the same wallet again. one used freezes the timer the way the timebomb prize does.
export function mbIceStaffs(session: TimerUserSession): Ledger {
    return session.iceStaffs || (session.iceStaffs = {});
}

export function grantIceStaff(session: TimerUserSession, login: any, displayName: any, n = 1): number {
    const next = ledgerGrant(mbIceStaffs(session), login, displayName, n);
    emitSync(session.userId);
    return next;
}

// monkey bombs: the same wallet again. one thrown starts a monkey bomb with the monkey bomb prize's settings.
export function mbMonkeyBombs(session: TimerUserSession): Ledger {
    return session.monkeyBombs || (session.monkeyBombs = {});
}

export function grantMonkeyBomb(session: TimerUserSession, login: any, displayName: any, n = 1): number {
    const next = ledgerGrant(mbMonkeyBombs(session), login, displayName, n);
    emitSync(session.userId);
    return next;
}

export type GunKind = "raygun" | "thundergun" | "fuckyougun" | "firstaid";
export const GUN_KINDS: GunKind[] = ["raygun", "thundergun", "fuckyougun", "firstaid"];
const THUNDERGUN_SEC = 20 * 60;
// the longest "!raygun random" window that can be set. the chat roster keeps people this long (chat.ts).
const RANDOM_SHOT_MAX_MIN = ROSTER_KEEP_MS / 60000;
const FUCK_YOU_GUN_SEC = 24 * 3600;
const FIRST_AID_SEC = 1;

// what tells the guns apart. everything else — banking charges, using one, handing a miss back — is shared.
// `heal` is first aid: a 1 second timeout is how twitch lets a mod cut somebody's timeout short, and it
// mustn't spend the target's shield, or being healed would cost them their protection.
// `pierces`: the shot goes straight through a shield (the PHD Flopper), in chat and in the game, and doesn't spend it.
type GunSpec = { name: string, tag: string, unit: string, heal: boolean, pierces: boolean, command: (s: TimerUserSession) => string, ledger: (s: TimerUserSession) => Ledger, flavor: string };
const GUNS: { [k in GunKind]: GunSpec } = {
    raygun: { name: "ray gun", tag: "RAYGUN", unit: "shot", heal: false, pierces: false, command: (s) => mbSettings(s).raygunCommand, ledger: mbRayguns, flavor: "in the shadow realm" },
    thundergun: { name: "thunder gun", tag: "THUNDERGUN", unit: "shot", heal: false, pierces: true, command: (s) => mbSettings(s).thundergunCommand, ledger: mbThunderguns, flavor: "blown clean out of chat" },
    fuckyougun: { name: "fuck you gun", tag: "FUCKYOUGUN", unit: "shot", heal: false, pierces: true, command: (s) => mbSettings(s).fuckYouGunCommand, ledger: mbFuckYouGuns, flavor: "gone for the day" },
    firstaid: { name: "first aid", tag: "FIRSTAID", unit: "kit", heal: true, pierces: false, command: (s) => mbSettings(s).firstAidCommand, ledger: mbFirstAid, flavor: "" },
};

// a shot's length as chat should read it: "30 seconds", "20 minutes", "24 hours"
function shotLength(secs: number): string {
    const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
    if (secs < 60)
        return plural(secs, "second");
    if (secs < 2 * 3600)
        return plural(Math.round(secs / 60), "minute");
    return plural(Math.round(secs / 3600), "hour");
}

// "3 ray gun shots", "1 first aid kit"
function charges(g: GunSpec, n: number): string {
    return `${n} ${g.name} ${g.unit}${n === 1 ? "" : "s"}`;
}

function gunCount(session: TimerUserSession, gun: GunKind, login: any): number {
    return ledgerCount(GUNS[gun].ledger(session), login);
}

function grantGun(session: TimerUserSession, gun: GunKind, login: any, displayName: any, n = 1): number {
    const next = ledgerGrant(GUNS[gun].ledger(session), login, displayName, n);
    emitSync(session.userId);
    return next;
}

function shots(n: number): string {
    return `shot${n === 1 ? "" : "s"}`;
}

// double time: won from a box, spent automatically on the holder's next contribution. same wallet again.
export function mbDoubleTime(session: TimerUserSession): Ledger {
    return session.doubleTime || (session.doubleTime = {});
}

export function grantDoubleTime(session: TimerUserSession, login: any, displayName: any, n = 1): number {
    const next = ledgerGrant(mbDoubleTime(session), login, displayName, n);
    // they were just told they won it, so the reminder waits a full cooldown, like a box's does
    if (n > 0)
        markReminded(session.userId, ledgerKey(login));
    emitSync(session.userId);
    return next;
}

// timeout shields ("PHD Flopper"): won from a box, spent automatically by chat.ts on the next timeout the bot
// would have given the holder. same wallet again.
export function grantShield(session: TimerUserSession, login: any, displayName: any, n = 1): number {
    const next = ledgerGrant(shieldLedger(session), login, displayName, n);
    emitSync(session.userId);
    return next;
}

// the last order a double was spent on, per user and holder, so its bonus pieces get doubled too
const doubledRefs: { [userId: number]: { [login: string]: { ref: string, at: number } } } = {};
const DOUBLED_REF_MS = 60 * 1000;
// orders with no username that have already had their "couldn't match" note, so it isn't repeated per piece
const blankNoted: { [userId: number]: Set<string> } = {};

// how much a contribution's time is multiplied by because its giver is holding a double. spends one when
// it applies. 1 = no double. called from events.ts once the contribution is known to put time on.
// whose double a contribution's giver is holding. the giver's name is what the PLATFORM says, which for a
// twitch sub is the login but for a fourthwall order is the shop username — free text the buyer typed, often
// their twitch display name with spaces or capitals ("Big Spender" for bigspender). an order of fifty boxes
// that didn't double because the names differed by a space is exactly what this has to catch. so: the login
// as given, then a display name somebody has chatted under, then the holders themselves compared loosely
// (letters and digits only). the loose match only counts when exactly one holder fits, so it can't guess.
function doubleHolderFor(session: TimerUserSession, from: any): string {
    const held = mbDoubleTime(session);
    const key = ledgerKey(from);
    if (!key)
        return "";
    if (ledgerCount(held, key) > 0)
        return key;
    const byName = chatterByDisplayName(session, from);
    if (byName && ledgerCount(held, byName) > 0)
        return byName;
    const loose = (v: any) => String(v || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const want = loose(from);
    if (!want)
        return "";
    const fits = Object.keys(held).filter((k) => ledgerCount(held, k) > 0 && (loose(k) === want || loose(held[k].name) === want));
    return fits.length === 1 ? fits[0] : "";
}

export function spendDoubleTime(session: TimerUserSession, event: TimerEvent): number {
    if (event.manual || event.anonymous)
        return 1;
    const given = ledgerKey(event.from);
    if (!given){
        // a shop order with no username at all (checked out by email only) can't be matched to anyone. say so
        // when doubles are banked, once per order, or it looks exactly like the double silently not working
        const held = mbDoubleTime(session);
        const holders = Object.keys(held).filter((k) => ledgerCount(held, k) > 0);
        const noted = blankNoted[session.userId] || (blankNoted[session.userId] = new Set());
        if (holders.length && event.platform === "fourthwall" && event.ref && !noted.has(event.ref)){
            noted.add(event.ref);
            if (noted.size > 200)
                noted.delete(noted.values().next().value as string);
            emitTerminal(session.userId, `MYSTERYBOX — ${event.label}: the order has no Fourthwall username, so no ${doubleTimeName(mbSettings(session))} could be matched to it. Held by: ${holders.slice(0, 10).map((k) => held[k].name || k).join(", ")}${holders.length > 10 ? "…" : ""}.`);
        }
        return 1;
    }
    const now = Date.now();
    const mine = doubledRefs[session.userId] || (doubledRefs[session.userId] = {});
    // the rest of an order whose first piece already spent the double. keyed by the giver's name as the
    // platform wrote it, which is the same on every piece of one order.
    const last = mine[given];
    if (event.ref && last && last.ref === event.ref && now - last.at < DOUBLED_REF_MS)
        return 2;
    const held = mbDoubleTime(session);
    const key = doubleHolderFor(session, event.from);
    if (!key){
        // a shop order from somebody who isn't matched while doubles ARE banked: say so, since the operator
        // can't otherwise tell "they had none" from "their names didn't line up"
        const holders = Object.keys(held).filter((k) => ledgerCount(held, k) > 0);
        if (holders.length && event.platform === "fourthwall" && !(last && last.ref === event.ref))
            emitTerminal(session.userId, `MYSTERYBOX — ${event.label}: no ${doubleTimeName(mbSettings(session))} held under "${str(String(event.from || ""), MAX_NAME)}", so it wasn't doubled. Held by: ${holders.slice(0, 10).map((k) => held[k].name || k).join(", ")}${holders.length > 10 ? "…" : ""}.`);
        if (event.ref)
            mine[given] = { ref: event.ref, at: 0 }; // just so the note above isn't repeated per piece
        return 1;
    }
    const row = held[key];
    const left = grantDoubleTime(session, key, row && row.name, -1);
    if (event.ref)
        mine[given] = { ref: event.ref, at: now };
    else
        delete mine[given];
    emitTerminal(session.userId, `MYSTERYBOX — ${(row && row.name) || key}'s double time doubled ${event.label}${left ? ` (${left} more held)` : ""}.`, true);
    return 2;
}

// merge one ledger row into another, for when fourthwall's gifter name isn't the login that spends the box
export function renameOwner(session: TimerUserSession, from: any, to: any): { ok: boolean, message: string } {
    const movedMb = ledgerRename(mbBoxes(session), from, to);
    const movedWb = ledgerRename(wbBoxes(session), from, to);
    const moved = Math.max(0, movedMb) + Math.max(0, movedWb);
    if (movedMb < 0 && movedWb < 0)
        return { ok: false, message: `Nobody called "${from}" is holding a box, or those are the same name.` };
    // charges follow the boxes: it's the same person being corrected to the same login
    ledgerRename(mbRayguns(session), from, to);
    ledgerRename(mbThunderguns(session), from, to);
    ledgerRename(mbFirstAid(session), from, to);
    ledgerRename(mbFuckYouGuns(session), from, to);
    ledgerRename(mbIceStaffs(session), from, to);
    ledgerRename(mbMonkeyBombs(session), from, to);
    ledgerRename(mbDoubleTime(session), from, to);
    ledgerRename(shieldLedger(session), from, to);
    ledgerRename(mbGiftProgress(session), from, to);
    emitSync(session.userId);
    return { ok: true, message: `Moved ${moved} box${moved === 1 ? "" : "es"} from ${from} to ${to}.` };
}

// ---------------------------------------------------------------------------
// the open happening right now
// ---------------------------------------------------------------------------

// phase timers per user. deliberately off the session, for the same reason firesale's are: a Timeout is not
// state anyone should be able to serialize or sync, and holding them here means ending an open can never
// leave one behind. `restore` is the odd one out — it belongs to a text-box effect that outlives the reveal.
// `restore` is keyed by TEXT BOX, not by user: two text-box prizes landing close together each own their own
// box, and a single slot meant the second one cancelled the first's restore and left that box stuck on its
// prize text for good.
const timers: { [userId: number]: { land?: any, done?: any, juke?: any, schizo?: any, restore: { [box: string]: any }, cmds?: Set<any> } } = {};

function slots(userId: number){
    return timers[userId] || (timers[userId] = { restore: {} });
}

export function getMysteryBox(session: TimerUserSession): any {
    if (!session.mysterybox || typeof session.mysterybox !== "object")
        session.mysterybox = { nonce: 0, phase: "idle", kind: "mystery", opener: "", openerName: "", prizeId: "", reel: [], startIndex: 0, landIndex: 0, startedAt: 0, endsAt: 0, wonAt: 0, isTest: false };
    return session.mysterybox;
}

// is a box being opened right now? this is the lock every "!mb open" is checked against.
export function isOpening(session: TimerUserSession): boolean {
    return getMysteryBox(session).phase !== "idle";
}

// what the browser source is handed. the whole prize list travels with it so the source can preload the
// images and draw the reel; the winner is named up front because the reel is built server-side and its last
// step IS the winner — there's nothing to hide from a source that already has the whole sequence.
export function mysteryBoxView(session: TimerUserSession): any {
    const cfg = mbSettings(session);
    const mb = getMysteryBox(session);
    const kind: BoxKind = mb.kind === "wonder" || mb.kind === "michelin" ? mb.kind : "mystery";
    const kcfg = boxSettings(session, kind);
    const mi = miSettings(session);
    const prize = mb.prizeId ? findPrize(session, mb.prizeId, kind) : null;
    const art = (p: any) => ({ id: p.id, name: p.name, image: p.image });
    return {
        active: mb.phase !== "idle",
        nonce: mb.nonce,
        phase: mb.phase,
        opener: mb.openerName || mb.opener,
        startedAt: mb.startedAt,
        // when the reel lands. the source eases its spin to a stop on this instant.
        endsAt: mb.endsAt,
        // when the prize went up. the source needs it to tell "this just landed" from "i connected while a
        // prize was already on screen", so a reload mid-open doesn't replay the prize sound.
        wonAt: mb.wonAt,
        reel: mb.reel,
        // which tile of the reel the spin starts centred on, and which one it stops on. the tiles outside
        // that span are the padding that keeps art on both sides of the frame.
        startIndex: mb.startIndex,
        landIndex: mb.landIndex,
        prize: prize ? {
            id: prize.id, name: prize.name, image: prize.image, blurb: prize.blurb,
            sound: prize.sound, volume: prize.volume,
        } : null,
        // every prize, for the reel art and the preload — ids and images only, since the source has no use
        // for the weights or the effects. the ones out of the current profile come too: they aren't on the
        // strip, but a rehearsal can still land on one and the art has to be there when it does.
        // while a box is open it's that kind's prizes (the reel's ids are theirs); idle, both lists, so the
        // art is preloaded whichever kind opens next
        // (one list serves both boxes, so it's the same art either way)
        // the michelin box has its own list (the kitchen's events): while one spins it's that list, idle both,
        // so the art is preloaded whichever box opens next
        prizes: mb.phase !== "idle" && kind === "michelin" ? boxPrizes(session, "michelin").map(art)
            : mb.phase !== "idle" ? cfg.prizes.map(art) : cfg.prizes.map(art).concat(mi.enabled ? boxPrizes(session, "michelin").map(art) : []),
        kind,
        title: kind === "wonder" ? "WONDER BOX" : kind === "michelin" ? "MICHELIN BOX" : "MYSTERY BOX",
        // why "!mb open" is being turned away, if it is — the dashboard shows it so the operator isn't left
        // wondering why chat is complaining
        blocked: openBlockedBy(session, "mystery"),
        // the wonder box's own answer — the same, except an EMP doesn't stop it
        blockedWonder: openBlockedBy(session, "wonder"),
        // and the michelin box's, which is on while hell's slophouse's kitchen is open and the others aren't
        blockedMichelin: mi.enabled ? openBlockedBy(session, "michelin") : "",
        michelinLive: michelinLive(session),
        // the jukebox track playing in the background, if one is — the source plays it, the tab names it
        jukebox: session.jukebox || null,
        // the schizo prize, while chat is being read aloud — the source speaks, the tab shows how long is left
        schizo: session.schizo || null,
        command: kind === "michelin" ? michelinChatCommand(session) : kcfg.command,
        // a wonder box with no music of its own spins to the mystery box's
        music: kind !== "mystery" && kcfg.music ? kcfg.music : cfg.music,
        volume: kind !== "mystery" && kcfg.music ? kcfg.volume : cfg.volume,
        spinSec: cfg.spinSec,
        spinTiles: cfg.spinTiles,
        revealHoldSec: cfg.revealHoldSec,
        bgColor: cfg.bgColor,
        // a wonder box spins in its own colours; the mystery box pulses in its title colour, as it always has
        titleColor: kind !== "mystery" ? kcfg.titleColor : cfg.titleColor,
        pulseColor: kind !== "mystery" ? kcfg.pulseColor : cfg.titleColor,
        nameColor: cfg.nameColor,
    };
}

export function pushMysteryBox(session: TimerUserSession){
    emitMysteryBox(session.userId, mysteryBoxView(session));
}

// weighted pick over the winnable prizes
function drawPrize(session: TimerUserSession, kind: BoxKind = "mystery"): any | null {
    const pool = winnablePrizes(session, kind);
    if (!pool.length)
        return null;
    const total = pool.reduce((sum, p) => sum + p.weight, 0);
    let roll = Math.random() * total;
    for (const p of pool){
        roll -= p.weight;
        if (roll < 0)
            return p;
    }
    return pool[pool.length - 1]; // float drift only; the loop above all but always returns
}

// how many tiles of the strip each prize gets: its share of the total, in proportion to its odds, so how
// often a prize scrolls past is how likely it is. a 5% prize turning up as often as a 60% one would say the
// opposite of what the rarity is set to, and the reel is the only place chat can read the odds at all.
//
// largest-remainder, so the counts add up to exactly `total` instead of drifting with the rounding.
//
// FLOOR: every prize gets at least two tiles while there's room for it. art that appeared only once would be
// unique, and unique art can be read off the strip before the reel reaches it — the whole result, a second
// early. the cost is that this is the one place the proportions are deliberately wrong: a very rare prize is
// over-represented, because the alternative is either giving the ending away or never showing it at all.
function tileCounts(pool: { id: string, weight: number }[], total: number): { [id: string]: number } {
    const floorEach = pool.length * 2 <= total ? 2 : 1;
    const counts: { [id: string]: number } = {};
    for (const p of pool)
        counts[p.id] = floorEach;
    // what's left after the floor is handed out by weight
    const budget = Math.max(0, total - pool.length * floorEach);
    const totalWeight = pool.reduce((sum, p) => sum + p.weight, 0);
    if (!budget || !totalWeight)
        return counts;
    const shares = pool.map((p) => {
        const exact = (budget * p.weight) / totalWeight;
        return { id: p.id, whole: Math.floor(exact), fraction: exact - Math.floor(exact) };
    });
    for (const sh of shares)
        counts[sh.id] += sh.whole;
    // the tiles rounding left over go to whoever was cut hardest by it
    let spare = budget - shares.reduce((sum, sh) => sum + sh.whole, 0);
    shares.sort((a, b) => b.fraction - a.fraction);
    for (let i = 0; spare > 0; i = (i + 1) % shares.length, spare--)
        counts[shares[i].id]++;
    return counts;
}

// lay those counts out along the strip, each prize's tiles spread EVENLY over the whole of it rather than
// dealt out as the strip is filled. the rate has to hold locally as well as globally: a prize that is 60% of
// the tiles should be roughly 60% of any stretch chat can see at once, not 30% at one end and a solid block
// of it at the other.
//
// so each tile is given the position it would ideally sit at — its k-th of c tiles belongs c-ways along —
// and the strip is read off in that order. the phase is rotated at random per prize and wrapped, so the
// spacing survives but the prizes line up differently against each other on every spin: no two reels look
// alike, and none of them has a visible A-B-A-C pattern.
//
// adjacency falls out of the arithmetic rather than being forbidden. a prize holding more than half the
// tiles CANNOT avoid touching itself somewhere — and shouldn't: a common prize coming round twice in a row
// is what common looks like. spreading it this way keeps those to the odd pair instead of a block.
function arrangeTiles(counts: { [id: string]: number }): string[] {
    const total = Object.keys(counts).reduce((sum, id) => sum + counts[id], 0);
    if (!total)
        return [];
    const slots: { at: number, id: string }[] = [];
    for (const id of Object.keys(counts)){
        const c = counts[id];
        if (c <= 0)
            continue;
        const gap = total / c;
        const phase = Math.random();
        for (let k = 0; k < c; k++)
            slots.push({ at: ((k + phase) * gap) % total, id });
    }
    slots.sort((a, b) => a.at - b.at);
    return slots.map((s) => s.id);
}

// the strip of prizes the source draws, and the two indexes that say what to do with it: where the spin
// starts and where it stops. built here rather than in the source so that what OBS draws and what the server
// decided can never be two different things.
//
// the run is PADDED at both ends. without that the strip would begin with empty space to the left of the
// first tile and end with empty space to the right of the winner — the two moments chat is looking hardest —
// and the reel would read as a short filmstrip rather than something that could have kept turning.
function buildReel(session: TimerUserSession, winnerId: string, kind: BoxKind = "mystery"): { reel: string[], startIndex: number, landIndex: number } {
    // only what can actually be won. a disabled or zero-weight prize has no odds to represent, so it has no
    // business scrolling past — its rate IS zero. the exception is a gag, switched on to be seen anyway: it
    // gets weight 0 here, which tileCounts turns into just the floor's two tiles.
    const pool = winnablePrizes(session, kind).map((p: any) => ({ id: p.id, weight: p.weight }))
        .concat(gagPrizes(session, kind).map((p: any) => ({ id: p.id, weight: 0 })));
    // the dashboard can rehearse a prize that isn't in the set currently in play; it still has to have tiles
    // on the strip to be turned to, or the reel would stop on something nobody drew
    if (!pool.some((p) => p.id === winnerId)){
        const odd = findPrize(session, winnerId, kind);
        if (odd)
            pool.push({ id: odd.id, weight: Math.max(1, odd.weight) });
    }
    if (!pool.length)
        return { reel: [winnerId], startIndex: 0, landIndex: 0 };
    // the strip is the run the operator asked for, the tile it lands on, and the padding either side —
    // but never shorter than the number of prizes. every prize gets at least one tile, so a strip shorter
    // than the pool would come back LONGER than asked for, and the turn below (which is modular) would then
    // be working against a length it doesn't have and stop on the wrong prize. it costs a little extra tail
    // padding in the rare setup that has more prizes than tiles, which nobody can see.
    const travel = mbSettings(session).spinTiles;
    const total = Math.max(travel + 1 + REEL_PAD * 2, pool.length + REEL_PAD);
    const reel = arrangeTiles(tileCounts(pool, total));
    const startIndex = REEL_PAD;
    const landIndex = REEL_PAD + travel;

    // the tile under the marker has to be the prize that was drawn, and the strip is TURNED to bring one of
    // that prize's own tiles there rather than having one written into place. the layout above is circular —
    // every tile's position was taken modulo the length — so turning it is free: every count is untouched and
    // no two tiles become neighbours that weren't already. writing the winner in would have cost both, by
    // adding a tile of one prize and dropping a tile of another right where chat is looking.
    // which of its tiles comes round is picked at random, so the same prize doesn't land the same way twice.
    const copies: number[] = [];
    for (let i = 0; i < reel.length; i++)
        if (reel[i] === winnerId)
            copies.push(i);
    if (copies.length){
        const from = copies[Math.floor(Math.random() * copies.length)];
        // off the strip's OWN length, never off what was asked for: the two agree now, and this is the one
        // place where them disagreeing would silently stop the reel on a prize nobody won
        const len = reel.length;
        const shift = (((landIndex - from) % len) + len) % len;
        const turned = reel.slice(len - shift).concat(reel.slice(0, len - shift));
        return { reel: turned, startIndex, landIndex };
    }
    reel[landIndex] = winnerId; // no tile of its own to turn to; can't happen while every prize gets two
    return { reel, startIndex, landIndex };
}

// why a box can't be opened right now, or "" if it can. ONE thing happens at a time: the overlay is a single
// reel with a single soundtrack, and a prize landing on top of the last one's after-effect — a second reel
// over a bonfire sale, a freeze inside a freeze — reads as the feature misfiring rather than as two prizes.
// what counts is whether the last prize is still SHOWING something. a nuke isn't: its timeouts are a command
// that has already run, and the people it hit don't stop anyone else opening a box.
// a firesale counts too: that overlay owns the screen and the music while it runs.
// the reason is written to be said out loud in chat, so it names the prize rather than the mechanism.
export function openBlockedBy(session: TimerUserSession, kind: BoxKind = "mystery"): string {
    // whose half of the stream it is: michelin boxes while hell's slophouse's kitchen is open (twitch plays),
    // mystery and wonder boxes the rest of the time (michelin.ts). checked first: it's the reason that lasts.
    const mi = miSettings(session);
    if (kind === "michelin"){
        if (!michelinLive(session))
            return mi.mode === "off" ? "Michelin boxes are switched off" : "Michelin boxes only open while the kitchen is open (Twitch Plays)";
    } else if (michelinLive(session))
        return `${boxWord(kind)}es are off while the kitchen is open — it's Michelin boxes (!${michelinChatCommand(session)} open) until Twitch Plays ends`;
    if (kind === "michelin" && gameNow(session) === "lobby")
        return "the next game is being picked, try again in a moment";
    if (isOpening(session))
        return "a box is already being opened";
    // one michelin box in the kitchen at a time: the next waits until the game has started the last one. (2026-12-17)
    // say which wait it is: the game has it and it's queued behind the event that's running, or it hasn't got there
    if (kind === "michelin"){
        const w = waitingForKitchen(session);
        if (w)
            return w.taken
                ? `the last Michelin box (${w.title}) is in the kitchen, waiting for the event that's on to finish`
                : "the last Michelin box hasn't reached the kitchen yet";
    }
    if (isReviving(session)){
        const qr = session.quickRevive;
        return qr && qr.spec && qr.spec.dropName ? "a drop is up"
            : qr && qr.spec && qr.spec.kind !== "subpoints" ? `${qr.spec.title} is still going` : "a quick revive is running";
    }
    // a drop that's waiting for the overlay goes first — otherwise a busy chat could keep it waiting forever
    if (Array.isArray(session.dropQueue) && session.dropQueue.length)
        return "a drop is on its way";
    const f = session.firesale;
    if (f && Array.isArray(f.runs) && f.runs.length)
        return "a firesale is running";
    if (session.raffle && Array.isArray(session.raffle.runs) && session.raffle.runs.length)
        return "a raffle is running";
    const pause = session.timerPause;
    if (pause)
        return `${pause.reason} still has the timer frozen`;
    const boost = session.timeBoost;
    if (boost && boost.until > Date.now())
        return `${boost.reason} is still going`;
    // an EMP says how long is left, since it's a wait chat is meant to sit through rather than a prize playing.
    // it only knocks out the MYSTERY box — wonder boxes can still be opened through one.
    const emp = session.emp;
    if (kind === "mystery" && emp && emp.until > Date.now())
        return `${emp.what} has mystery boxes knocked out — back in ${fmtWait(emp.until - Date.now())}`;
    const eff = session.mbEffect;
    if (eff && eff.until > Date.now())
        return `${eff.what} is still going`;
    return "";
}

// open one box for someone. this is the only place a box is spent.
// returns a line for whoever asked; `ok: false` with a blank message means "ignored on purpose, say nothing"
// — which is what a second opener during a spin gets.
export function openMysteryBox(session: TimerUserSession, login: any, displayName: any, kind: BoxKind = "mystery"): { ok: boolean, message: string } {
    const cfg = mbSettings(session);
    const kcfg = boxSettings(session, kind);
    const key = boxKey(login);
    const who = str(displayName, MAX_NAME) || key;
    if (!kcfg.enabled)
        return { ok: false, message: "" };
    if (!key)
        return { ok: false, message: "" };
    // whether they HAVE one is asked before whether now is a good time, so the only people who ever hear
    // "you can't right now" are people who could otherwise have opened one. everybody else gets the honest
    // answer, and a chat full of hopefuls typing !mb open can't turn the bot into a megaphone.
    if (boxCount(session, key, kind) < 1)
        return { ok: false, message: `@${who} you have no ${boxWord(kind)}es to open.` };
    // checked BEFORE the box is spent, so somebody turned away still has theirs
    const blocked = openBlockedBy(session, kind);
    if (blocked)
        return { ok: false, message: `@${who} you can't open a box right now — ${blocked}.` };
    const prize = drawPrize(session, kind);
    if (!prize){
        emitTerminal(session.userId, `${boxTag(kind)} — ${who} tried to open a ${boxWord(kind)}, but no prize is set up to be won. Their box was not spent.`);
        return { ok: false, message: "" };
    }

    grantMysteryBox(session, key, who, -1, "", kind);
    const mb = getMysteryBox(session);
    mb.nonce = (mb.nonce || 0) + 1;
    mb.phase = "spinning";
    mb.kind = kind;
    mb.game = kind === "michelin" ? boxGame(session) : "";
    mb.opener = key;
    mb.openerName = who;
    mb.isTest = false;
    mb.prizeId = prize.id;
    const strip = buildReel(session, prize.id, kind);
    mb.reel = strip.reel;
    mb.startIndex = strip.startIndex;
    mb.landIndex = strip.landIndex;
    mb.startedAt = Date.now();
    mb.endsAt = Date.now() + cfg.spinSec * 1000;
    mb.wonAt = 0;
    emitTerminal(session.userId, `${boxTag(kind)} — ${who} is opening a ${boxWord(kind)} (${boxCount(session, key, kind)} left)…`, true);
    pushMysteryBox(session);

    const t = slots(session.userId);
    clearTimeout(t.land);
    clearTimeout(t.done);
    t.land = setTimeout(() => {
        try {
            landMysteryBox(session);
        } catch (err) {
            reportError(session.userId, "landing a mystery box", err);
            endMysteryBox(session); // never leave the lock held by a failed open
        }
    }, cfg.spinSec * 1000);
    return { ok: true, message: `${who} is opening a ${boxWord(kind)}…` };
}

// the reel stops. the prize goes up and its effect fires for real.
function landMysteryBox(session: TimerUserSession){
    const cfg = mbSettings(session);
    const mb = getMysteryBox(session);
    if (mb.phase !== "spinning")
        return;
    mb.phase = "reveal";
    mb.wonAt = Date.now();
    const kind: BoxKind = mb.kind === "wonder" || mb.kind === "michelin" ? mb.kind : "mystery";
    const prize = findPrize(session, mb.prizeId, kind);
    emitTerminal(session.userId, `${boxTag(kind)} — ${mb.openerName || mb.opener} won ${prize ? (prize.name || prize.id) : "nothing"}!`, true);
    pushMysteryBox(session);
    // tell chat what landed. the reel only says it to whoever is watching the stream at that second, and
    // half the fun of a rare prize is the people who missed it seeing that somebody got it.
    // just the name: what it DOES is playing out on screen a second later anyway, and spelling it out made
    // every line read like a rules footnote.
    // as an ANNOUNCEMENT, not a plain line: a prize landing is the one thing in the chat log worth the
    // highlighted banner twitch draws for /announce, and in a busy chat a plain line is gone in a second.
    if (prize && !mb.isTest)
        chatAnnounce(session, `@${mb.openerName || mb.opener} opened a ${boxWord(kind)} and got ${prize.name || "???"}!`, "purple");
    // a michelin box's prize is one of the kitchen's events: it goes to the game to run with the opener
    // (michelin.ts). a rehearsal (the tab's Test) goes too, marked test (SHiFT 2026-12-17: "nyquil gordon didn't ragdoll
    // when I did the test"): it runs in the kitchen, but never refunds a box or adds subathon time.
    if (prize && kind === "michelin" && prize.type === "weapon"){
        // one of the timer's own held weapons, into the same stock the mystery box fills
        if (!mb.isTest)
            grantWeaponCharges(session, prize.id, mb.opener, mb.openerName || mb.opener, prize.charges || 1);
    }
    else if (prize && kind === "michelin"){
        const open = addMichelinOpen(session, { item: prize.id, title: prize.name || prize.id, login: mb.opener, by: mb.openerName || mb.opener, seconds: prize.seconds, ...(mb.isTest ? { test: true } : {}) });
        emitTerminal(session.userId, `MICHELINBOX — ${open.title}${mb.isTest ? " (test)" : ""} is on its way to the kitchen for ${open.by}.`, true);
        emitSync(session.userId);
    }
    // the effect comes after the push, so the overlay is already showing the prize when the timer jumps
    else if (prize){
        try {
            applyEffect(session, prize);
        } catch (err) {
            reportError(session.userId, `applying the "${prize.name || prize.id}" mystery box prize`, err);
        }
    }
    const t = slots(session.userId);
    clearTimeout(t.done);
    t.done = setTimeout(() => {
        try {
            endMysteryBox(session);
        } catch (err) {
            reportError(session.userId, "clearing a finished mystery box", err);
        }
    }, cfg.revealHoldSec * 1000);
}

// ---------------------------------------------------------------------------
// michelin boxes and the kitchen (see michelin.ts)
// ---------------------------------------------------------------------------

// a weapon's charges, whichever wallet it lives in. returns what they hold now.
function weaponWallet(id: string): { grant: (s: TimerUserSession, login: any, name: any, n: number) => number, cmd: (s: TimerUserSession) => string, word: string } | null {
    if (id === "raygun" || id === "thundergun" || id === "fuckyougun" || id === "firstaid")
        return { grant: (s, l, n, k) => grantGun(s, id, l, n, k), cmd: (s) => GUNS[id].command(s) + " <name>", word: GUNS[id].name };
    if (id === "icestaff")
        return { grant: grantIceStaff, cmd: (s) => mbSettings(s).iceStaffCommand, word: "ice staff" };
    if (id === "monkeybomb")
        return { grant: grantMonkeyBomb, cmd: (s) => mbSettings(s).monkeyCommand, word: "monkey bomb" };
    if (id === "shield")
        return { grant: grantShield, cmd: () => "", word: "PHD Flopper" };
    return null;
}

function grantWeaponCharges(session: TimerUserSession, id: string, login: string, name: string, n: number){
    const w = weaponWallet(id);
    if (!w || !login)
        return;
    const held = w.grant(session, login, name, n);
    emitTerminal(session.userId, `MICHELINBOX — ${name} got ${n} ${w.word}${n === 1 ? "" : " charges"} (${held} held).`, true);
    chatSay(session, w.cmd(session)
        ? `@${name} you got ${n === 1 ? "a" : n} ${w.word}${n === 1 ? "" : " charges"} (${held} held) — !${w.cmd(session)}. It works in the game during Twitch Plays.`
        : `@${name} you got ${n === 1 ? "a" : n} ${w.word} (${held} held): it blocks the next hit on you, in chat or in the kitchen.`);
}

// a held weapon used in the kitchen while twitch plays is on (SHiFT picked "kitchen only": no twitch timeout, no
// timer freeze). the charge is spent here and the game plays it out; one it can't use (nobody by that name in the
// kitchen) is handed back. the thunder gun and fuck you gun go through a PHD Flopper, as they do in chat.
function kitchenWeapon(session: TimerUserSession, item: string, key: string, who: string, rawTarget: any, held: number, spend: () => void, seconds = 0): { ok: boolean, message: string } {
    const w = weaponWallet(item)!;
    if (held < 1)
        return { ok: false, message: `@${who} you have no ${w.word}${item === "raygun" || item === "thundergun" || item === "fuckyougun" ? " shots" : "s"} left.` };
    const aimed = item === "raygun" || item === "thundergun" || item === "fuckyougun" || item === "firstaid";
    const target = aimed ? String(rawTarget || "").trim().replace(/^@/, "").toLowerCase() : "";
    if (aimed && !/^[a-z0-9_]{1,25}$/.test(target))
        return { ok: false, message: `@${who} ${item === "firstaid" ? "heal" : "shoot"} who? Try !${w.cmd(session).split(" ")[0]} someone${item === "firstaid" ? "" : " (or gordon, or random)"} — in the kitchen.` };
    let blocked = false;
    if (aimed && item !== "firstaid" && !GUNS[item as GunKind].pierces && target !== "gordon" && target !== "random" && ledgerCount(shieldLedger(session), target) > 0){
        ledgerGrant(shieldLedger(session), target, target, -1);
        blocked = true;
    }
    spend();
    addMichelinOpen(session, { kind: "weapon", item, target, blocked, title: w.word, login: key, by: who, seconds });
    emitTerminal(session.userId, `MICHELINBOX — ${who} used the ${w.word}${target ? ` on ${target}` : ""} in the kitchen${blocked ? " (a PHD Flopper blocked it)" : ""}.`, true);
    emitSync(session.userId);
    return { ok: true, message: blocked ? `@${target}'s PHD Flopper took ${who}'s ${w.word} shot!` : "" };
}

// the game took a PHD Flopper for one of its own hits (a nuke, a monkey bomb, the hot potato, LeMickey)
export function spendShieldForGame(session: TimerUserSession, login: string): boolean {
    const key = loginKey(login);
    if (!key || ledgerCount(shieldLedger(session), key) < 1)
        return false;
    ledgerGrant(shieldLedger(session), key, key, -1);
    emitSync(session.userId);
    return true;
}

// give a michelin box back to its opener: the kitchen couldn't run it
function refundMichelin(session: TimerUserSession, o: MichelinOpen, why: string){
    // a test never came out of anybody's wallet: nothing to give back, just say why it didn't run
    if (o.test){
        emitTerminal(session.userId, `MICHELINBOX — test ${o.title} didn't run in the kitchen (${why}).`, false);
        return;
    }
    if (o.kind === "weapon"){
        // a weapon that couldn't be used: the charge goes back (and the shield it spent, if it hit one)
        const w = weaponWallet(o.item);
        if (w)
            w.grant(session, o.login, o.by, 1);
        if (o.blocked && o.target)
            ledgerGrant(shieldLedger(session), o.target, o.target, 1);
        chatSay(session, `@${o.by} your ${o.title} didn't go off in the kitchen (${why}) — you keep it.`);
        return;
    }
    const cmd = michelinChatCommand(session);
    const held = grantMysteryBox(session, o.login, o.by, 1, "", "michelin");
    emitTerminal(session.userId, `MICHELINBOX — ${o.by}'s ${o.title} didn't run in the kitchen (${why}). Their box is back; they hold ${held}.`);
    chatSay(session, `@${o.by} your Michelin box (${o.title}) couldn't run in the game, so you have it back${michelinLive(session) ? ` — !${cmd} open to try again.` : ". It opens again once Twitch Plays is back."}`);
}

// the game says what happened to a box it was handed: "taken" (it has it, waiting for the kitchen to be free),
// "started" (it ran: done), or "refund" (it can't: the box goes back). an id it doesn't know is answered ok, so a
// game repeating itself after a lost reply isn't an error.
export function settleMichelinOpen(session: TimerUserSession, id: string, state: string, why = "", now = Date.now()): { ok: boolean, found: boolean, error?: string } {
    const list = michelinPending(session);
    const i = list.findIndex((o) => o.id === id);
    if (!["taken", "started", "refund"].includes(state))
        return { ok: false, found: i >= 0, error: "state is taken, started or refund" };
    if (i < 0)
        return { ok: true, found: false };
    const o = list[i];
    if (state === "taken"){
        o.taken = o.taken || now;
    } else {
        list.splice(i, 1);
        if (state === "refund")
            refundMichelin(session, o, String(why || "the kitchen said no").slice(0, 120));
        else
            emitTerminal(session.userId, `MICHELINBOX — ${o.title} started in the kitchen for ${o.by}.`, true);
    }
    emitSync(session.userId);
    pushMysteryBox(session); // the next box can be opened once the last one started
    return { ok: true, found: true };
}

// boxes the game never picked up (it's gone) or never finished with: refunded, so nobody loses one
export function expireMichelinOpens(session: TimerUserSession, now = Date.now()){
    const list = michelinPending(session);
    const stale = list.filter((o) => o.taken ? now - o.taken >= TAKEN_REFUND_MS : now - o.at >= UNTAKEN_REFUND_MS);
    if (!stale.length)
        return;
    session.michelinPending = list.filter((o) => !stale.includes(o));
    for (const o of stale)
        refundMichelin(session, o, o.taken ? "the game never said it ran" : "the game didn't pick it up");
    emitSync(session.userId);
    pushMysteryBox(session);
}

// when the last real box (either kind) went back to idle, for the cooldown between chat's openings. in
// memory only: a restart forgets it, and the next box can be opened straight away.
const lastBoxEnded: { [userId: number]: number } = {};

// how long chat still has to wait before it can open a box of this kind, in ms (0 = it can now)
export function cooldownLeft(session: TimerUserSession, kind: BoxKind): number {
    const sec = Number(boxSettings(session, kind).cooldownSec) || 0;
    const ended = lastBoxEnded[session.userId] || 0;
    return sec > 0 && ended ? Math.max(0, ended + sec * 1000 - Date.now()) : 0;
}

// back to idle: the source draws nothing and the next "!mb open" is accepted. a lingering effect (a pause,
// a text box holding its words) carries on past this — those are not part of the lock.
export function endMysteryBox(session: TimerUserSession){
    const mb = getMysteryBox(session);
    const t = slots(session.userId);
    clearTimeout(t.land);
    clearTimeout(t.done);
    t.land = t.done = undefined;
    // a rehearsal doesn't start the cooldown — the operator testing prizes shouldn't hold chat back
    if (mb.phase !== "idle" && !mb.isTest)
        lastBoxEnded[session.userId] = Date.now();
    mb.phase = "idle";
    mb.kind = "mystery";
    mb.opener = "";
    mb.openerName = "";
    mb.isTest = false;
    mb.prizeId = "";
    mb.reel = [];
    mb.startIndex = 0;
    mb.landIndex = 0;
    mb.startedAt = 0;
    mb.endsAt = 0;
    mb.wonAt = 0;
    pushMysteryBox(session);
}

// ---------------------------------------------------------------------------
// the jukebox
// ---------------------------------------------------------------------------
//
// a prize that plays a LONG clip — minutes, not seconds — on the /mysterybox source, in the background.
// it holds no lock: boxes open over it, reels spin over it, and the spin stinger plays over it, because the
// whole point is that it's ambience rather than an event. the server keeps a note of what's playing so a
// source that reconnects mid-track can pick it up where it is and the tab can show (and stop) it; the
// source reports when the clip ends, since only the thing playing it knows how long it runs.
// a second jukebox prize landing while one plays REPLACES it. queueing seven-minute clips behind each other
// would have the last one playing long after anyone remembered why.

export function startJukebox(session: TimerUserSession, track: string, volume: number, name: string){
    if (!track)
        return;
    const nonce = ((session.jukebox && session.jukebox.nonce) || 0) + 1;
    session.jukebox = { nonce, track, volume: Math.min(1, Math.max(0, volume)), startedAt: Date.now(), name: str(name, MAX_PRIZE_NAME) || "Jukebox" };
    emitTerminal(session.userId, `JUKEBOX — playing "${track}" (${session.jukebox.name}).`, true);
    pushMysteryBox(session);
    const t = slots(session.userId);
    clearTimeout(t.juke);
    t.juke = setTimeout(() => {
        try {
            stopJukebox(session, nonce, true);
        } catch (err) {
            reportError(session.userId, "clearing a jukebox track", err);
        }
    }, JUKEBOX_MAX_MS);
}

// the clip finished (the source says so, naming which one), or the operator stopped it. a report about a
// track that has since been replaced is ignored — that one's already gone.
export function stopJukebox(session: TimerUserSession, nonce?: number, timedOut = false){
    const cur = session.jukebox;
    if (!cur)
        return;
    if (nonce !== undefined && nonce !== cur.nonce)
        return;
    const t = slots(session.userId);
    clearTimeout(t.juke);
    t.juke = undefined;
    session.jukebox = undefined;
    if (timedOut)
        emitTerminal(session.userId, `JUKEBOX — no source reported "${cur.track}" finishing after ${Math.round(JUKEBOX_MAX_MS / 60000)} minutes; cleared.`);
    pushMysteryBox(session);
}

// ---------------------------------------------------------------------------
// schizo
// ---------------------------------------------------------------------------
//
// a prize that has the /mysterybox source read chat out loud for a while, in the browser's own voice
// (speechSynthesis — the machine's built-in text-to-speech, nothing fetched, nothing generated). the server
// keeps the clock and forwards each chat line to the source while it runs; the source does the talking,
// since the voice lives in the browser. like the jukebox it holds no lock: boxes open over it, and the
// reel's own sounds play over the voice. a second one landing while one runs extends the clock rather than
// starting over — chat doesn't notice, it just goes on longer.
// the source cuts the voice off the moment the state goes away, so stopping early is just clearing it.

export function startSchizo(session: TimerUserSession, effect: any, name: string){
    const seconds = Math.min(SCHIZO_MAX_SEC, Math.max(0, Math.trunc(Number(effect.seconds) || 0)));
    if (seconds <= 0)
        return;
    const now = Date.now();
    const cur = session.schizo;
    const until = Math.max(now + seconds * 1000, (cur && cur.until) || 0);
    session.schizo = {
        nonce: ((cur && cur.nonce) || 0) + 1,
        startedAt: (cur && cur.startedAt) || now,
        until,
        name: str(name, MAX_PRIZE_NAME) || "Schizo",
        rate: Math.min(2, Math.max(0.5, Number(effect.ttsRate) || 1)),
        pitch: Math.min(2, Math.max(0, Number.isFinite(Number(effect.ttsPitch)) ? Number(effect.ttsPitch) : 1)),
        volume: Math.min(1, Math.max(0, Number.isFinite(Number(effect.ttsVolume)) ? Number(effect.ttsVolume) : 1)),
        sayNames: !!effect.sayNames,
    };
    emitTerminal(session.userId, `SCHIZO — chat is being read aloud for ${sayTime(Math.round((until - now) / 1000))} (${session.schizo.name}).`, true);
    void schizoStarted(session).catch((err) => reportError(session.userId, "checking Local Voices for a schizo prize", err));
    pushMysteryBox(session);
    const t = slots(session.userId);
    clearTimeout(t.schizo);
    t.schizo = setTimeout(() => {
        try {
            stopSchizo(session);
        } catch (err) {
            reportError(session.userId, "ending a schizo prize", err);
        }
    }, until - now);
}

export function stopSchizo(session: TimerUserSession){
    if (!session.schizo)
        return;
    const t = slots(session.userId);
    clearTimeout(t.schizo);
    t.schizo = undefined;
    session.schizo = undefined;
    emitTerminal(session.userId, "SCHIZO — chat is no longer being read aloud.");
    pushMysteryBox(session);
}

// a chat line, while a schizo prize runs: sent on to the source to be spoken. commands and the bot's own
// lines are left out — "!mb open" read in a robot voice is nobody's idea of the prize — and a line is cut to
// a length the voice can get through before the next one is due.
export function speakChat(session: TimerUserSession, login: string, displayName: string, text: string){
    const cur = session.schizo;
    if (!cur)
        return;
    if (Date.now() >= cur.until){
        stopSchizo(session);
        return;
    }
    const bot = String((session.connections && session.connections.twitchBot && session.connections.twitchBot.botLogin) || "").toLowerCase();
    if (bot && String(login || "").toLowerCase() === bot)
        return;
    const line = String(text || "").replace(/\s+/g, " ").trim();
    if (!line || line.charAt(0) === "!")
        return;
    emitSchizoLine(session.userId, {
        nonce: cur.nonce,
        name: str(displayName || login, MAX_NAME),
        text: line.slice(0, SCHIZO_MAX_LINE),
        t: Date.now(),
    });
}

// tear down on logout so a phase timer can't fire against a detached session
export function endMysteryBoxTimers(userId: number){
    delete toldAt[userId];
    delete remindedAt[userId];
    delete doubledRefs[userId];
    delete minted[userId];
    const t = slots(userId);
    clearTimeout(t.land);
    clearTimeout(t.done);
    clearTimeout(t.juke);
    clearTimeout(t.schizo);
    for (const box of Object.keys(t.restore))
        clearTimeout(t.restore[box]);
    for (const c of t.cmds || [])
        clearTimeout(c);
    delete timers[userId];
}

// ---------------------------------------------------------------------------
// what a prize actually does
// ---------------------------------------------------------------------------

// the one place a prize is allowed to reach into the rest of the app. every branch is reversible or bounded:
// nothing here can add time without it going through the timer's own cap, and nothing can hold the overlay.
// mark a prize's after-effect as still playing out, so the next box can't start on top of it. only for the
// ones that keep no state of their own AND leave something on screen — which, now the nuke is out, is the
// text box holding its words. the freezes and the bonfire sale are already visible in timerPause and
// timeBoost, and a nuke leaves nothing to collide with.
function holdEffect(session: TimerUserSession, seconds: number, what: string){
    const until = Date.now() + Math.max(0, seconds) * 1000;
    if (!session.mbEffect || session.mbEffect.until < until)
        session.mbEffect = { until, what };
}

// ---------------------------------------------------------------------------
// chat modes: emote only, sub only
// ---------------------------------------------------------------------------
//
// prizes that flip a twitch chat mode on (/emoteonly, /subscribers) and back off when their time is up. each
// mode's end time is SAVED (session.chatModes, persisted), because a restart mid-prize must not leave chat
// stuck: on load, resumeChatModes picks the deadlines back up, and one already passed is acted on straight
// away. they hold no lock. if a mode was ALREADY on when the prize landed, it's left alone, so a prize never
// switches off a setting the streamer chose. a second prize of the same mode while it runs pushes the end out.

export type ChatMode = "emote" | "subscriber";
const CHAT_MODES: { [m in ChatMode]: { field: ChatModeField, name: string, shout: string, over: string, off: string } } = {
    emote: { field: "emote_mode", name: "emote-only", shout: "Chat is EMOTE ONLY", over: "Emote-only is over — chat away!", off: "/emoteonlyoff" },
    subscriber: { field: "subscriber_mode", name: "sub-only", shout: "Chat is SUB ONLY", over: "Sub-only is over — everybody can chat again!", off: "/subscribersoff" },
};

const modeTimers: { [userId: number]: { [m: string]: any } } = {};

function modeSlots(userId: number){
    return modeTimers[userId] || (modeTimers[userId] = {});
}

function chatModes(session: TimerUserSession): { [m: string]: number } {
    return session.chatModes || (session.chatModes = {});
}

async function startChatMode(session: TimerUserSession, mode: ChatMode, seconds: number, what: string){
    const m = CHAT_MODES[mode];
    const TAG = m.name.toUpperCase();
    const until = Date.now() + seconds * 1000;
    const modes = chatModes(session);
    if (modes[mode] > Date.now()){
        if (until > modes[mode]){
            modes[mode] = until;
            scheduleModeOff(session, mode);
        }
        const left = Math.round((modes[mode] - Date.now()) / 1000);
        emitTerminal(session.userId, `${TAG} — ${what}: already on; now ends in ${shotLength(left)}.`, true);
        chatSay(session, `${what}! ${m.name[0].toUpperCase()}${m.name.slice(1)} goes on for another ${shotLength(left)}.`);
        return;
    }
    if (!twitchBotReady(session)){
        emitTerminal(session.userId, `${TAG} — ${what} landed, but there's no bot account connected to switch ${m.name} on.`);
        return;
    }
    try {
        if (await botChatMode(session, m.field)){
            emitTerminal(session.userId, `${TAG} — ${what} landed, but chat is already ${m.name}. Left it as it is (and won't switch it off).`);
            return;
        }
        await botSetChatMode(session, m.field, true);
    } catch (err: any) {
        const status = err && err.response && err.response.status;
        emitTerminal(session.userId, status === 401 || status === 403
            ? `${TAG} — Twitch refused (${status}: ${describeBotError(err)}). Make sure the bot is a mod and hit Re-authorize on the Connections tab so its token carries moderator:manage:chat_settings.`
            : `${TAG} — couldn't switch it on: ${describeBotError(err)}`);
        return;
    }
    modes[mode] = until;
    scheduleModeOff(session, mode);
    emitTerminal(session.userId, `${TAG} — ${what}: chat is ${m.name} for ${shotLength(seconds)}.`, true);
    chatAnnounce(session, `${what}! ${m.shout} for the next ${shotLength(seconds)}.`, "purple");
}

function scheduleModeOff(session: TimerUserSession, mode: ChatMode){
    const t = modeSlots(session.userId);
    clearTimeout(t[mode]);
    const until = chatModes(session)[mode];
    if (!(until > 0))
        return;
    t[mode] = setTimeout(() => {
        endChatMode(session, mode, 0).catch((err) => reportError(session.userId, `turning off ${CHAT_MODES[mode].name}`, err));
    }, Math.max(0, until - Date.now()));
}

// time's up. a failure is retried a few times a minute apart — leaving chat locked by accident is the one
// outcome this has to avoid — and the deadline stays saved until it works, so a restart retries too.
async function endChatMode(session: TimerUserSession, mode: ChatMode, attempt: number){
    const m = CHAT_MODES[mode];
    const TAG = m.name.toUpperCase();
    const t = modeSlots(session.userId);
    delete t[mode];
    try {
        await botSetChatMode(session, m.field, false);
    } catch (err) {
        if (attempt < 5){
            t[mode] = setTimeout(() => {
                endChatMode(session, mode, attempt + 1).catch((e) => reportError(session.userId, `turning off ${m.name}`, e));
            }, 60 * 1000);
            emitTerminal(session.userId, `${TAG} — couldn't switch it off (${describeBotError(err)}); trying again in a minute.`);
        } else {
            emitTerminal(session.userId, `${TAG} — still couldn't switch it off after several tries (${describeBotError(err)}). Type ${m.off} in chat.`);
            delete chatModes(session)[mode];
        }
        return;
    }
    delete chatModes(session)[mode];
    emitTerminal(session.userId, `${TAG} — over; chat is back to normal.`, true);
    chatSay(session, m.over);
}

// on load: a saved deadline means the process went down while a mode was on. pick it back up — an overdue
// one fires a few seconds in, once the rest of the login has settled.
export function resumeChatModes(session: TimerUserSession){
    const modes = chatModes(session);
    for (const mode of Object.keys(CHAT_MODES) as ChatMode[]){
        if (!(modes[mode] > 0))
            continue;
        modes[mode] = Math.max(modes[mode], Date.now() + 5000);
        scheduleModeOff(session, mode);
    }
}

// ---------------------------------------------------------------------------
// the EMP
// ---------------------------------------------------------------------------
//
// knocks out the mystery box (not the wonder box) for a while. it's a lock in openBlockedBy, so chat is told
// why (and how long) when it tries, and the dashboard shows it. a second EMP while one is up pushes the end
// out to whichever is later. not persisted: a restart brings the boxes straight back, which errs the safe way.

const empTimers: { [userId: number]: any } = {};

function startEmp(session: TimerUserSession, seconds: number, what: string){
    const until = Date.now() + seconds * 1000;
    const cur = session.emp;
    const extending = !!(cur && cur.until > Date.now());
    if (!extending || until > cur!.until)
        session.emp = { until, what };
    const end = session.emp!.until;
    clearTimeout(empTimers[session.userId]);
    empTimers[session.userId] = setTimeout(() => {
        delete empTimers[session.userId];
        if (!session.emp || session.emp.until > Date.now() + 500)
            return;
        session.emp = undefined;
        emitTerminal(session.userId, "EMP — over; mystery boxes can be opened again.", true);
        chatSay(session, "The EMP has worn off — mystery boxes are back online!");
        pushMysteryBox(session);
    }, Math.max(0, end - Date.now()));
    const left = shotLength(Math.round((end - Date.now()) / 1000));
    emitTerminal(session.userId, `EMP — ${what}: no mystery boxes can be opened for ${left} (wonder boxes still can).`, true);
    chatAnnounce(session, extending
        ? `${what}! Another EMP — mystery boxes stay offline, now for ${left}.`
        : `${what}! Mystery boxes are knocked offline for ${left}.`, "orange");
    pushMysteryBox(session);
}

// who a prize is FOR, when it isn't the box on screen: a drop is won by chat, and its winner is whoever
// finished the game. `test` is a rehearsal, which credits nobody. absent = the box being opened right now.
export interface EffectFor {
    login: string
    name: string
    test: boolean
    label: string
}

// which wallet a box-paying game pays into
function effectBoxKind(e: any): BoxKind {
    return e && (e.boxKind === "wonder" || e.boxKind === "michelin") ? e.boxKind : "mystery";
}

// "!mb open to open one", or when they can, if it's the other half of the stream's box
function openHint(session: TimerUserSession, kind: BoxKind, verb: string): string {
    const live = michelinLive(session);
    if (kind !== "michelin" && live)
        return "They open when Twitch Plays is over.";
    if (kind === "michelin" && !live)
        return "They open once Twitch Plays is on.";
    return `!${kind === "michelin" ? michelinChatCommand(session) : boxSettings(session, kind).command} open to ${verb} one.`;
}

// a game's winner being paid its boxes, and told how to spend them
function payGameBoxes(session: TimerUserSession, kind: BoxKind, login: string, name: string, n: number, why: string){
    const held = grantMysteryBox(session, login, name, n, why, kind);
    chatSay(session, `@${name} you have ${held} ${boxesWord(kind, held)}. ${openHint(session, kind, "open")}`);
}

// the games in quickRevive.ts (the infection's rewards) pay boxes through this
setBoxPayer(payGameBoxes);

// a minigame's winner: their boxes (if it pays any) and the giveaway (if it names one), logged for shipping
function payGameWinner(session: TimerUserSession, e: any, label: string, login: string, name: string, boxes: number, why: string){
    if (boxes > 0)
        payGameBoxes(session, effectBoxKind(e), login, name, boxes, why);
    if (e.giveaway){
        recordGiveawayWin(session, e.giveaway, login, name, label);
        chatSay(session, `@${name} you won ${e.giveaway}! The streamer will be in touch to get it to you.`);
    }
}

function recipient(session: TimerUserSession, ctx?: EffectFor): { login: string, name: string, test: boolean } {
    if (ctx)
        return { login: String(ctx.login || "").toLowerCase(), name: ctx.name || ctx.login, test: !!ctx.test };
    const mbState = getMysteryBox(session);
    return { login: mbState.opener, name: mbState.openerName || mbState.opener, test: !!mbState.isTest };
}

// a timebomb's reward for keeping it alive: what it pays and who to, fixed now — by the time the goal is
// reached the next box may be opening, and the boxes belong to whoever opened THIS one.
function timebombGoal(session: TimerUserSession, prize: any, ctx?: EffectFor): { ms: number, what: string, pay: () => void, miss: (heldMs: number) => void } | undefined {
    const e = prize.effect || {};
    if (!(e.bombGoalSec > 0))
        return undefined;
    const name = prize.name || "Timebomb";
    const miss = (heldMs: number) => {
        const short = Math.max(1, Math.round((e.bombGoalSec * 1000 - heldMs) / 1000));
        chatSay(session, `${name} went off — ${sayTime(short)} short of the reward!`);
    };
    const label = `${ctx ? ctx.label : "mystery box"}: ${name} kept alive`;
    if (e.bombReward === "boxes"){
        const r = recipient(session, ctx);
        const n = e.boxes;
        const kind = effectBoxKind(e);
        const what = `${n} ${boxesWord(kind, n)} for ${r.login && !r.test ? `@${r.name || r.login}` : "the opener"}`;
        return {
            ms: e.bombGoalSec * 1000,
            what,
            miss,
            pay: () => {
                if (!r.login || r.test){
                    emitTerminal(session.userId, `${name} — kept alive ${sayTime(e.bombGoalSec)}; a test spin pays nobody the ${n} box${n === 1 ? "" : "es"}.`);
                    return;
                }
                const held = grantMysteryBox(session, r.login, r.name, n, `${name} kept alive`, kind);
                chatAnnounce(session, `${name} survived ${sayTime(e.bombGoalSec)}! @${r.name || r.login} gets ${n} ${boxesWord(kind, n)} — ${held} in hand.`, "green");
            },
        };
    }
    if (!(e.rewardSeconds > 0))
        return undefined;
    return {
        ms: e.bombGoalSec * 1000,
        what: `+${sayTime(e.rewardSeconds)} on the timer`,
        miss,
        pay: () => {
            addToEndTime(session, e.rewardSeconds, label);
            chatAnnounce(session, `${name} survived ${sayTime(e.bombGoalSec)}! ${sayTime(e.rewardSeconds)} goes on the timer.`, "green");
        },
    };
}

// a timebomb's reward for whoever contributed last before it went off. a test spin pays nobody.
function timebombLast(session: TimerUserSession, prize: any, ctx?: EffectFor): ((login: string, name: string) => void) | undefined {
    const e = prize.effect || {};
    const n = e.bombLastBoxes;
    if (!(n > 0))
        return undefined;
    const name = prize.name || "Timebomb";
    const kind = effectBoxKind(e);
    const test = recipient(session, ctx).test;
    return (login: string, who: string) => {
        if (test){
            emitTerminal(session.userId, `${name} — went off; ${who} contributed last, but a test spin pays nobody the ${n} ${boxesWord(kind, n)}.`);
            return;
        }
        chatAnnounce(session, `${name} went off! @${who} was the last to feed it and gets ${n} ${boxesWord(kind, n)}!`, "green");
        payGameBoxes(session, kind, login, who, n, `${name} — last contribution`);
    };
}

export function applyEffect(session: TimerUserSession, prize: any, ctx?: EffectFor){
    const e = prize.effect || {};
    const label = `${ctx ? ctx.label : "mystery box"}: ${prize.name || prize.id}`;
    if (e.kind === "addTime" && e.seconds > 0){
        addToEndTime(session, e.seconds, label);
        return;
    }
    if (e.kind === "giveaway"){
        // a real prize the client ships by hand: whoever landed it goes on the Giveaways tab. a test spin
        // (or a drop rehearsal) logs nobody.
        const r = recipient(session, ctx);
        const what = e.giveaway || prize.name || "a giveaway";
        if (!r.login || r.test){
            emitTerminal(session.userId, `GIVEAWAY — ${prize.name || "Giveaway"}: a test spin logs nobody as winning "${what}".`);
            return;
        }
        recordGiveawayWin(session, what, r.login, r.name, label);
        chatAnnounce(session, `@${r.name || r.login} won ${what}! The streamer will be in touch to get it to you.`, "green");
        return;
    }
    if (e.kind === "removeTime" && e.seconds > 0){
        addToEndTime(session, -e.seconds, label);
        return;
    }
    if (e.kind === "emp" && e.seconds > 0){
        startEmp(session, e.seconds, prize.name || "EMP");
        return;
    }
    if ((e.kind === "emoteOnly" || e.kind === "subOnly") && e.seconds > 0){
        const mode: ChatMode = e.kind === "emoteOnly" ? "emote" : "subscriber";
        startChatMode(session, mode, e.seconds, prize.name || (mode === "emote" ? "Emote only" : "Sub only"))
            .catch((err) => reportError(session.userId, `turning on ${CHAT_MODES[mode].name}`, err));
        return;
    }
    if (e.kind === "pauseTimer" && e.seconds > 0){
        pauseTimerFor(session, e.seconds * 1000, label);
        return;
    }
    if (e.kind === "timebomb" && e.seconds > 0){
        // the same freeze as pauseTimer, but rolling: every contribution buys chat another e.seconds of it,
        // and it only lets go once they've gone that long without one
        const goal = timebombGoal(session, prize, ctx);
        const goalTaken = pauseTimerFor(session, e.seconds * 1000, prize.name || "Timebomb", {
            rollMs: e.seconds * 1000,
            sound: e.loopSound,
            volume: e.loopVolume,
            color: e.freezeColor,
            pulse: e.freezePulse,
            goal,
            last: timebombLast(session, prize, ctx),
        });
        if (goal && goalTaken)
            chatAnnounce(session, `${prize.name || "Timebomb"}! Keep the timer frozen for ${sayTime(goal.ms / 1000)} — every contribution resets the fuse — and chat earns ${goal.what}!`, "blue");
        return;
    }
    if (e.kind === "timeBoost" && e.seconds > 0 && e.factor > 1){
        // the prize's own name is what chat will hear it called, so that's what the terminal and the on-stream
        // banner say — "Bonfire Sale", not "x2 for 60s"
        startTimeBoost(session, e.seconds * 1000, e.factor, prize.name || "Boost", e.loopSound, e.loopVolume);
        return;
    }
    if (e.kind === "nuke" && e.seconds > 0 && e.percent > 0){
        // deliberately does NOT hold the lock, unlike the effects below it. the timeouts are a command that
        // runs and is over; nothing of it is on the overlay for a second box to land on top of. holding
        // opens for the length of a ten minute nuke would punish everyone holding a box for a prize
        // somebody else won.
        nukeChat(session, e.percent, Math.min(MAX_NUKE_SEC, e.seconds), prize.name || "Nuke");
        return;
    }
    // the thunder gun's shot length is fixed, and first aid's, so they don't wait on `seconds` being set
    if ((e.kind === "raygun" && e.charges > 0 && e.seconds > 0) || ((e.kind === "thundergun" || e.kind === "fuckyougun" || e.kind === "firstaid") && e.charges > 0)){
        // the winner is credited, not the target — this prize hands out a weapon rather than firing one, and
        // who it gets fired at is their decision to make later.
        const gun: GunKind = e.kind;
        const r = recipient(session, ctx);
        const who = r.login;
        if (!who || r.test)
            return; // a rehearsal must not credit a viewer called TEST
        const held = grantGun(session, gun, who, r.name, e.charges);
        const g = GUNS[gun];
        emitTerminal(session.userId, `MYSTERYBOX — ${r.name || who} was given ${charges(g, e.charges)} (${held} in hand).`, true);
        chatSay(session, g.heal
            ? `@${r.name || who} got ${charges(g, e.charges)} — !${g.command(session)} <name> to heal somebody out of a timeout. ${held} in hand.`
            : `@${r.name || who} got ${charges(g, e.charges)} — !${g.command(session)} <name> to time somebody out for ${shotLength(gunSeconds(session, gun))}. ${held} in hand.`);
        return;
    }
    if (e.kind === "extraBoxes" && e.boxes > 0){
        // the box that pays out in boxes. credited to the opener like the ray gun's shots are — and like
        // those, never to a rehearsal, which would mint currency for a viewer called TEST.
        const r = recipient(session, ctx);
        const who = r.login;
        if (!who || r.test)
            return;
        // more of the same kind of box as the one that paid it
        const kind: BoxKind = !ctx && getMysteryBox(session).kind === "wonder" ? "wonder" : "mystery";
        const held = grantMysteryBox(session, who, r.name, e.boxes, prize.name || "a prize", kind);
        chatSay(session, `@${r.name || who} won ${e.boxes} more ${boxesWord(kind, e.boxes)}. ${openHint(session, kind, "spend")} ${held} in hand.`);
        return;
    }
    if (e.kind === "wonderBoxes" && e.boxes > 0){
        // wonder box spins, won inside a mystery box: banked like extra boxes, opened with the wonder box's own
        // command — only one reel runs at a time, so they can't simply spin straight after
        const r = recipient(session, ctx);
        const who = r.login;
        if (!who || r.test)
            return;
        const held = grantMysteryBox(session, who, r.name, e.boxes, prize.name || "a prize", "wonder");
        chatSay(session, `@${r.name || who} won ${e.boxes} ${boxesWord("wonder", e.boxes)}. ${openHint(session, "wonder", "spend")} ${held} in hand.`);
        return;
    }
    if (e.kind === "icestaff" && e.charges > 0){
        // banked like the ray gun's shots, and like those never for a rehearsal. using one later freezes the
        // timer with THIS prize's timebomb settings (see useIceStaff).
        const r = recipient(session, ctx);
        const who = r.login;
        if (!who || r.test)
            return;
        const held = grantIceStaff(session, who, r.name, e.charges);
        const cmd = mbSettings(session).iceStaffCommand;
        emitTerminal(session.userId, `MYSTERYBOX — ${r.name || who} was given ${e.charges} ice staff use${e.charges === 1 ? "" : "s"} (${held} in hand).`, true);
        chatSay(session, `@${r.name || who} got ${e.charges} ice staff use${e.charges === 1 ? "" : "s"} — !${cmd} to freeze the timer whenever you like. ${held} in hand.`);
        return;
    }
    if (e.kind === "monkeybomb" && e.charges > 0){
        // banked like the ice staff; throwing one later starts the game with THIS prize's settings (useMonkeyBomb)
        const r = recipient(session, ctx);
        const who = r.login;
        if (!who || r.test)
            return;
        const held = grantMonkeyBomb(session, who, r.name, e.charges);
        const cmd = mbSettings(session).monkeyCommand;
        emitTerminal(session.userId, `MYSTERYBOX — ${r.name || who} was given ${e.charges} monkey bomb${e.charges === 1 ? "" : "s"} (${held} in hand).`, true);
        chatSay(session, `@${r.name || who} got ${e.charges} monkey bomb${e.charges === 1 ? "" : "s"} — !${cmd} to throw one whenever you like. ${held} in hand.`);
        return;
    }
    if (e.kind === "bff" && e.seconds > 0){
        // chat pairs up by @-ing each other; every pair is worth rewardSeconds, paid as it's made. a rehearsal
        // plays for real, time included — there's nothing in it to credit anybody with.
        const cfg = mbSettings(session);
        const res = startChallenge(session, {
            countSound: e.countSound,
            countVolume: e.countVolume,
            kind: "bff",
            title: prize.name || "BFFS",
            subtitle: "",
            unit: "PAIRS",
            seconds: e.seconds,
            goal: 0,
            music: e.loopSound,
            musicVolume: e.loopVolume,
            winSound: e.winSound,
            winVolume: e.winVolume,
            winText: "BFFS FOREVER!",
            failSound: e.failSound,
            failVolume: e.failVolume,
            failText: "FOREVER ALONE",
            holdSec: Math.max(cfg.revealHoldSec, 10),
            announce: true,
            phrase: "",
            rewardSeconds: e.rewardSeconds,
            streak: false,
            rounds: 1,
            chants: [],
            patientZero: "",
            patientZeroName: "",
            timeoutSeconds: 0,
            label,
            test: !!recipient(session, ctx).test,
        }, true);
        if (!res.ok)
            emitTerminal(session.userId, `MYSTERYBOX — ${res.message}`);
        return;
    }
    if (e.kind === "beatemup" && e.seconds > 0 && (e.timeoutSeconds > 0 || e.rewardSeconds > 0)){
        // chat beats up whoever opened it: every DIFFERENT chatter who @s them adds to the timeout they get at
        // the end, and puts time on the timer. a rehearsal picks somebody who has spoken lately, plays for
        // real — the time included — but times nobody out.
        const cfg = mbSettings(session);
        const r = recipient(session, ctx);
        const real = !!r.login && !r.test;
        const target = real ? String(r.login).toLowerCase() : randomChatter(session);
        const targetName = real ? (r.name || target) : (target ? chatterName(session, target) : "");
        const res = startChallenge(session, {
            countSound: e.countSound,
            countVolume: e.countVolume,
            kind: "beatemup",
            title: prize.name || "BEAT 'EM UP",
            subtitle: "",
            unit: "HITS",
            seconds: e.seconds,
            goal: 0,
            music: e.loopSound,
            musicVolume: e.loopVolume,
            winSound: e.winSound,
            winVolume: e.winVolume,
            winText: "",
            failSound: e.failSound,
            failVolume: e.failVolume,
            failText: "K.O.!",
            holdSec: Math.max(cfg.revealHoldSec, 10),
            announce: true,
            phrase: "",
            rewardSeconds: e.rewardSeconds,
            streak: false,
            rounds: 1,
            chants: [],
            patientZero: target,
            patientZeroName: targetName,
            timeoutSeconds: e.timeoutSeconds,
            label,
            test: !real,
        }, true);
        if (!res.ok)
            emitTerminal(session.userId, `MYSTERYBOX — ${res.message}`);
        return;
    }
    if (e.kind === "shield" && e.charges > 0){
        // banked like the ray gun's shots: chat.ts spends one on each timeout the bot would have given them
        const r = recipient(session, ctx);
        const who = r.login;
        if (!who || r.test)
            return;
        const held = grantShield(session, who, r.name, e.charges);
        emitTerminal(session.userId, `MYSTERYBOX — ${r.name || who} can now block ${held} timeout${held === 1 ? "" : "s"}.`, true);
        chatSay(session, `@${r.name || who} the next ${held === 1 ? "timeout" : `${held} timeouts`} the bot gives you ${held === 1 ? "is" : "are"} blocked!`);
        return;
    }
    if ((e.kind === "potato" || e.kind === "cup") && e.seconds > 0){
        // the opener starts holding it — the potato, or being "it". a rehearsal hands it to somebody who has
        // spoken lately, as the infection's does.
        const cfg = mbSettings(session);
        const r = recipient(session, ctx);
        const real = !!r.login && !r.test;
        const zero = real ? String(r.login).toLowerCase() : randomChatter(session);
        const zeroName = real ? (r.name || zero) : (zero ? chatterName(session, zero) : "");
        const potato = e.kind === "potato";
        const boxes = e.boxes;
        const res = startChallenge(session, {
            countSound: e.countSound,
            countVolume: e.countVolume,
            kind: e.kind,
            title: prize.name || (potato ? "HOT POTATO" : "CUP AND BALL"),
            subtitle: "",
            unit: potato ? "PASSES" : "STEALS",
            seconds: e.seconds,
            goal: 0,
            music: e.loopSound,
            musicVolume: e.loopVolume,
            winSound: e.winSound,
            winVolume: e.winVolume,
            winText: potato ? "" : "WINNER!",
            failSound: e.failSound,
            failVolume: e.failVolume,
            failText: potato ? "BURNED!" : "",
            holdSec: Math.max(cfg.revealHoldSec, 10),
            announce: true,
            phrase: "",
            rewardSeconds: potato ? e.rewardSeconds : 0,
            streak: false,
            rounds: 1,
            chants: [],
            patientZero: zero,
            patientZeroName: zeroName,
            timeoutSeconds: Math.min(MAX_NUKE_SEC, e.timeoutSeconds),
            label,
            prizeBoxes: boxes,
            prizeBoxKind: effectBoxKind(e),
            prizeGiveaway: e.kind === "infection" ? "" : e.giveaway,
            test: !real,
        }, true, potato ? undefined : (login: string, name: string) => {
            // whoever is "it" at the end. a rehearsal must not mint currency for whoever happened to play.
            if (!real || !login)
                return;
            payGameWinner(session, e, label, login, name, boxes, prize.name || "cup and ball");
        });
        if (!res.ok)
            emitTerminal(session.userId, `MYSTERYBOX — ${res.message}`);
        return;
    }
    if (e.kind === "vote" && e.seconds > 0 && e.timeoutSeconds > 0){
        const cfg = mbSettings(session);
        const res = startChallenge(session, {
            countSound: e.countSound,
            countVolume: e.countVolume,
            kind: "vote",
            title: prize.name || "VOTE 'EM OUT",
            subtitle: "",
            unit: "VOTES",
            seconds: e.seconds,
            goal: 0,
            music: e.loopSound,
            musicVolume: e.loopVolume,
            winSound: "",
            winVolume: 1,
            winText: "",
            failSound: e.failSound,
            failVolume: e.failVolume,
            failText: "THE VOTES ARE IN!",
            holdSec: Math.max(cfg.revealHoldSec, 10),
            announce: true,
            phrase: "",
            rewardSeconds: 0,
            streak: false,
            rounds: 1,
            chants: [],
            patientZero: "",
            patientZeroName: "",
            timeoutSeconds: Math.min(MAX_NUKE_SEC, e.timeoutSeconds),
            label,
            topCount: e.topCount,
        }, true);
        if (!res.ok)
            emitTerminal(session.userId, `MYSTERYBOX — ${res.message}`);
        return;
    }
    if (e.kind === "algebra" && e.seconds > 0 && (e.boxes > 0 || e.rewardSeconds > 0 || e.giveaway)){
        // an equation goes up; the first chatter to type x gets the boxes and/or puts time on the timer. a
        // rehearsal plays for real — the time included, like a chant's — but gives nobody boxes.
        const cfg = mbSettings(session);
        const real = !recipient(session, ctx).test;
        const eq = makeEquation(e.difficulty);
        const boxes = e.boxes;
        const res = startChallenge(session, {
            countSound: e.countSound,
            countVolume: e.countVolume,
            kind: "algebra",
            title: prize.name || "SOLVE FOR X",
            subtitle: "",
            unit: "",
            seconds: e.seconds,
            goal: 1,
            music: e.loopSound,
            musicVolume: e.loopVolume,
            winSound: e.winSound,
            winVolume: e.winVolume,
            winText: "SOLVED!",
            failSound: e.failSound,
            failVolume: e.failVolume,
            failText: "TIME'S UP!",
            holdSec: Math.max(cfg.revealHoldSec, 8),
            announce: true,
            phrase: eq.text,
            rewardSeconds: e.rewardSeconds,
            streak: false,
            rounds: 1,
            chants: [],
            patientZero: "",
            patientZeroName: "",
            timeoutSeconds: 0,
            label,
            guessNumber: eq.answer,
            prizeBoxes: boxes,
            prizeBoxKind: effectBoxKind(e),
            prizeGiveaway: e.kind === "infection" ? "" : e.giveaway,
            test: !real,
        }, true, (login: string, name: string) => {
            if (!real || !login)
                return;
            payGameWinner(session, e, label, login, name, boxes, prize.name || "solve for x");
        });
        if (!res.ok)
            emitTerminal(session.userId, `MYSTERYBOX — ${res.message}`);
        return;
    }
    if (e.kind === "shell" && e.seconds > 0 && (e.boxes > 0 || e.giveaway)){
        // the opener picks a shell by typing its number; the prize is under one of them. a rehearsal plays it
        // for real with nobody in particular picking (anybody's number counts) and pays nobody.
        const cfg = mbSettings(session);
        const r = recipient(session, ctx);
        const real = !!r.login && !r.test;
        const shells = Math.max(2, e.shells || 3);
        const boxes = e.boxes;
        const res = startChallenge(session, {
            countSound: e.countSound,
            countVolume: e.countVolume,
            kind: "shell",
            title: prize.name || "SHELL GAME",
            subtitle: "",
            unit: "",
            seconds: e.seconds,
            goal: 1,
            music: e.loopSound,
            musicVolume: e.loopVolume,
            winSound: e.winSound,
            winVolume: e.winVolume,
            winText: "FOUND IT!",
            failSound: e.failSound,
            failVolume: e.failVolume,
            failText: "WRONG SHELL!",
            holdSec: Math.max(cfg.revealHoldSec, 8),
            announce: true,
            phrase: "",
            rewardSeconds: 0,
            streak: false,
            rounds: 1,
            chants: [],
            patientZero: real ? String(r.login).toLowerCase() : "",
            patientZeroName: real ? (r.name || r.login) : "",
            timeoutSeconds: 0,
            label,
            shells,
            shellImage: e.shellImage,
            guessNumber: 1 + Math.floor(Math.random() * shells),
            prizeBoxes: boxes,
            prizeBoxKind: effectBoxKind(e),
            prizeGiveaway: e.kind === "infection" ? "" : e.giveaway,
            test: !real,
        }, true, (login: string, name: string) => {
            if (!real || !login)
                return;
            payGameWinner(session, e, label, login, name, boxes, prize.name || "shell game");
        });
        if (!res.ok)
            emitTerminal(session.userId, `MYSTERYBOX — ${res.message}`);
        return;
    }
    if (e.kind === "voteup" && e.seconds > 0 && (e.boxes > 0 || e.giveaway)){
        // vote 'em out turned round: chat @s who they want to WIN, and the most-voted gets the boxes. a
        // rehearsal plays for real but gives nobody anything.
        const cfg = mbSettings(session);
        const r = recipient(session, ctx);
        const real = !r.test;
        const boxes = e.boxes;
        const res = startChallenge(session, {
            countSound: e.countSound,
            countVolume: e.countVolume,
            kind: "voteup",
            title: prize.name || "VOTE 'EM UP",
            subtitle: "",
            unit: "VOTES",
            seconds: e.seconds,
            goal: 0,
            music: e.loopSound,
            musicVolume: e.loopVolume,
            winSound: e.winSound,
            winVolume: e.winVolume,
            winText: "THE VOTES ARE IN!",
            failSound: "",
            failVolume: 1,
            failText: "THE VOTES ARE IN!",
            holdSec: Math.max(cfg.revealHoldSec, 10),
            announce: true,
            phrase: "",
            rewardSeconds: 0,
            streak: false,
            rounds: 1,
            chants: [],
            patientZero: "",
            patientZeroName: "",
            timeoutSeconds: 0,
            label,
            prizeBoxes: boxes,
            prizeBoxKind: effectBoxKind(e),
            prizeGiveaway: e.kind === "infection" ? "" : e.giveaway,
            test: !real,
        }, true, (login: string, name: string) => {
            if (!real || !login)
                return;
            payGameWinner(session, e, label, login, name, boxes, prize.name || "vote 'em up");
        });
        if (!res.ok)
            emitTerminal(session.userId, `MYSTERYBOX — ${res.message}`);
        return;
    }
    if (e.kind === "weenie" && e.seconds > 0 && e.phrases.length){
        const cfg = mbSettings(session);
        const res = startChallenge(session, {
            countSound: e.countSound,
            countVolume: e.countVolume,
            kind: "weenie",
            title: prize.name || "WEENIE HUNT",
            subtitle: "",
            unit: "",
            seconds: e.seconds,
            goal: 0,
            music: e.loopSound,
            musicVolume: e.loopVolume,
            winSound: e.winSound,
            winVolume: e.winVolume,
            winText: e.rewardSeconds > 0 ? `+${sayTime(e.rewardSeconds).toUpperCase()}` : "NOBODY SAID IT!",
            failSound: e.failSound,
            failVolume: e.failVolume,
            failText: "SOMEBODY SAID IT!",
            holdSec: Math.max(cfg.revealHoldSec, 10),
            announce: true,
            phrase: "",
            rewardSeconds: e.rewardSeconds,
            streak: false,
            rounds: 1,
            chants: [],
            patientZero: "",
            patientZeroName: "",
            timeoutSeconds: 0,
            label,
            phrases: e.phrases.slice(),
        }, true);
        if (!res.ok)
            emitTerminal(session.userId, `MYSTERYBOX — ${res.message}`);
        return;
    }
    if (e.kind === "doubleTime"){
        // banked like the ray gun's shots: nothing happens now, their next sub/cheer/donation/order is doubled
        const r = recipient(session, ctx);
        const who = r.login;
        if (!who || r.test)
            return;
        const held = grantDoubleTime(session, who, r.name, 1);
        emitTerminal(session.userId, `MYSTERYBOX — ${r.name || who} will get double time on their next contribution${held > 1 ? ` (${held} held)` : ""}.`, true);
        chatSay(session, `@${r.name || who} your next contribution is worth DOUBLE time!${held > 1 ? ` (${held} banked)` : ""}`);
        return;
    }
    if (e.kind === "chant" && Array.isArray(e.chants) && e.chants.length && e.rounds > 0){
        // "say movies 20 times in 60 seconds for +5 minutes", in rounds: a challenge, run by the same
        // machinery as the quick revive and drawn over the reveal on the same source. each round draws one
        // chant from the list; the reward is paid there, once the last round is cleared. a rehearsal runs it
        // for real too — the operator has to be able to see it — and the time it pays is no different from
        // an "add time" prize's test.
        const cfg = mbSettings(session);
        const first = e.chants[0];
        const res = startChallenge(session, {
            countSound: e.countSound,
            countVolume: e.countVolume,
            kind: "chant",
            title: prize.name || "SAY IT!",
            subtitle: "", // built per round from the chant drawn — see quickRevive.ts
            unit: e.unique ? (e.streak ? "PEOPLE IN A ROW" : "PEOPLE SAID IT") : e.streak ? "IN A ROW" : "TIMES SAID",
            // placeholders: the first round's draw overwrites these before anything is shown
            seconds: first.seconds,
            goal: first.times,
            music: e.loopSound,
            musicVolume: e.loopVolume,
            winSound: e.winSound,
            winVolume: e.winVolume,
            winText: e.rewardSeconds > 0 ? `+${sayTime(e.rewardSeconds).toUpperCase()}` : "YOU DID IT!",
            failSound: e.failSound,
            failVolume: e.failVolume,
            failText: "TOO SLOW!",
            holdSec: cfg.revealHoldSec,
            announce: true,
            phrase: first.phrase,
            rewardSeconds: e.rewardSeconds,
            streak: !!e.streak,
            unique: e.unique !== false,
            rounds: e.rounds,
            chants: e.chants.map((c: any) => ({ phrase: String(c.phrase), times: c.times, seconds: c.seconds })),
            patientZero: "",
            patientZeroName: "",
            timeoutSeconds: 0,
            label,
        }, true);
        if (!res.ok)
            emitTerminal(session.userId, `MYSTERYBOX — ${res.message}`);
        return;
    }
    if (e.kind === "infection" && e.seconds > 0 && e.timeoutSeconds > 0){
        // the opener is patient zero — it's their prize, and it lands on them. a rehearsal has no opener, so
        // it picks somebody who has spoken lately (and says so if nobody has).
        const cfg = mbSettings(session);
        const r = recipient(session, ctx);
        const real = !!r.login && !r.test;
        const zero = real ? String(r.login).toLowerCase() : randomChatter(session);
        const zeroName = real ? (r.name || zero) : (zero ? chatterName(session, zero) : "");
        const res = startChallenge(session, {
            countSound: e.countSound,
            countVolume: e.countVolume,
            kind: "infection",
            title: prize.name || "INFECTION",
            subtitle: "@ SOMEONE TO INFECT THEM",
            unit: "INFECTED",
            seconds: e.seconds,
            goal: 0,
            music: e.loopSound,
            musicVolume: e.loopVolume,
            winSound: "",
            winVolume: 1,
            winText: "",
            failSound: e.failSound,
            failVolume: e.failVolume,
            failText: "OUTBREAK OVER!",
            holdSec: Math.max(cfg.revealHoldSec, 10),
            announce: true,
            phrase: "",
            rewardSeconds: 0,
            streak: false,
            rounds: 1,
            chants: [],
            patientZero: zero,
            patientZeroName: zeroName,
            timeoutSeconds: Math.min(MAX_NUKE_SEC, e.timeoutSeconds),
            label,
            infectGoal: e.infectGoal,
            infectBoxes: e.infectBoxes,
            shotBoxes: e.shotBoxes,
            prizeBoxKind: effectBoxKind(e),
            prizeGiveaway: e.kind === "infection" ? "" : e.giveaway,
            test: !real,
        }, true);
        if (!res.ok)
            emitTerminal(session.userId, `MYSTERYBOX — ${res.message}`);
        return;
    }
    if (e.kind === "rollcall" && e.seconds > 0 && e.phrases.length){
        // chat answers one at a time when called, and every answer is worth rewardSeconds — paid once the
        // clock runs out (see quickRevive.ts). a rehearsal plays it for real, like a chant's does.
        const cfg = mbSettings(session);
        const res = startChallenge(session, {
            countSound: e.countSound,
            countVolume: e.countVolume,
            kind: "rollcall",
            title: prize.name || "ROLL CALL",
            subtitle: "",
            unit: "ANSWERED",
            seconds: e.seconds,
            goal: 0,
            music: e.loopSound,
            musicVolume: e.loopVolume,
            winSound: e.winSound,
            winVolume: e.winVolume,
            winText: "ROLL CALL!",
            failSound: e.failSound,
            failVolume: e.failVolume,
            failText: "NOBODY ANSWERED",
            holdSec: Math.max(cfg.revealHoldSec, 10),
            announce: true,
            phrase: e.phrases[0],
            rewardSeconds: e.rewardSeconds,
            streak: false,
            rounds: 1,
            chants: [],
            patientZero: "",
            patientZeroName: "",
            timeoutSeconds: 0,
            label,
            phrases: e.phrases.slice(),
            answerSeconds: e.answerSeconds,
        }, true);
        if (!res.ok)
            emitTerminal(session.userId, `MYSTERYBOX — ${res.message}`);
        return;
    }
    if (e.kind === "jukebox" && e.track){
        // background music, minutes long. deliberately holds no lock — see startJukebox.
        startJukebox(session, e.track, e.trackVolume, prize.name || "Jukebox");
        return;
    }
    if (e.kind === "schizo" && e.seconds > 0){
        // chat read aloud by the source's own voice. no lock either — see startSchizo.
        startSchizo(session, e, prize.name || "Schizo");
        return;
    }
    if (e.kind === "playEvent" && e.eventId){
        // the same path the dashboard's Test button takes: the clip plays on the event's own /events layer,
        // and the event's delayed command (if it has one) runs too
        testTimerEvent(session, e.eventId);
        return;
    }
    if (e.kind === "command" && e.command.trim()){
        runPrizeCommands(session, prize, ctx);
        return;
    }
    if (e.kind === "textBox" && e.box){
        const prev = restorableText(session, e.box);
        const res = setTextBoxText(session, e.box, e.text);
        if (!res.ok){
            emitTerminal(session.userId, `MYSTERYBOX — ${res.message}`);
            return;
        }
        emitSync(session.userId); // pushes the words to that box's browser source(s)
        if (e.seconds > 0)
            holdEffect(session, e.seconds, prize.name || "that prize");
        // seconds = 0 means the words stay until someone changes them. otherwise put back whatever was there
        // before — including nothing, which is the usual case.
        if (e.seconds > 0){
            const t = slots(session.userId);
            const box = String(e.box);
            clearTimeout(t.restore[box]);
            t.restore[box] = setTimeout(() => {
                delete t.restore[box];
                try {
                    setTextBoxText(session, box, prev);
                    emitSync(session.userId);
                } catch (err) {
                    reportError(session.userId, "restoring a text box after a mystery box prize", err);
                }
            }, e.seconds * 1000);
        }
    }
}

// time out a share of the people currently talking. "currently talking" is what chat.ts's roster says: who
// has typed inside the activity window, minus the mods and the broadcaster, because twitch refuses a timeout
// on those and counting them would make the percentage a lie.
//
// picked at random, and the pick is made HERE rather than being handed to twitch as a filter — there is no
// such twitch feature. each timeout is its own command.
export function nukeChat(session: TimerUserSession, percent: number, seconds: number, reason: string): { hit: string[], pool: number } {
    const pool = activeChatters(session);
    if (!pool.length){
        emitTerminal(session.userId, `${reason} — nobody has said anything in the last ${Math.round(ACTIVE_WINDOW_MS / 60000)} minutes, so there was nobody to hit.`);
        return { hit: [], pool: 0 };
    }
    // shuffle, then take the share off the front
    const order = pool.slice();
    for (let i = order.length - 1; i > 0; i--){
        const j = Math.floor(Math.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
    }
    // at least one: a prize that announces itself and then does nothing because chat was quiet reads as broken
    const take = Math.max(1, Math.min(order.length, Math.round((order.length * percent) / 100)));
    const hit = order.slice(0, take);
    const names = hit.map((l) => chatterName(session, l)).join(", ");
    if (!canTimeout(session)){
        // no bot authorized: say exactly what would have happened rather than pretending it did
        emitTerminal(session.userId, `${reason} WOULD have timed out ${hit.length} of ${pool.length} chatters for ${seconds}s, but no bot account is connected: ${names}`);
        return { hit, pool: pool.length };
    }
    // fired and not awaited — the prize has already landed on screen and the reveal shouldn't wait on a
    // round trip per person. the count is reported once they've all been through.
    chatTimeoutMany(session, hit, seconds, reason).then((done) => {
        emitTerminal(session.userId, done === hit.length
            ? `${reason} — timed out ${done} of ${pool.length} chatters for ${seconds}s: ${names}`
            : `${reason} — timed out ${done} of the ${hit.length} it picked (of ${pool.length} talking) for ${seconds}s: ${names}`, true);
    }).catch((err) => reportError(session.userId, "running a nuke", err));
    return { hit, pool: pool.length };
}

// a prize that runs terminal commands, one per line, through the same runner the terminal uses. {user} is
// the opener, so a prize can hand them something ("mb give {user} 2"). a test spin has no opener, so a line
// that needs one is skipped rather than handing a real viewer called TEST whatever it gives.
// `seconds` delays the lot. the opener is read NOW, not when they run — by then the next box may be opening.
function runPrizeCommands(session: TimerUserSession, prize: any, ctx?: EffectFor){
    const r = recipient(session, ctx);
    const opener = r.test ? "" : String(r.name || r.login || "");
    const name = prize.name || prize.id;
    const from = ctx ? ctx.label : "mystery box";
    const lines = String(prize.effect.command || "").split(/\r?\n/).map((l) => l.trim()).filter((l) => l).slice(0, MAX_COMMAND_LINES);
    const run = () => {
        for (const raw of lines){
            const line = raw.replace(/^!/, "");
            if (/\{user\}/i.test(line) && !opener){
                emitTerminal(session.userId, `MYSTERYBOX — skipped "${line}": {user} needs someone who won it, and ${ctx ? "nobody in chat finished this one" : "a test spin has nobody"}.`);
                continue;
            }
            const text = line.replace(/\{user\}/gi, opener);
            try {
                const res = runCommandLine(session, text, `${from}: ${name}`);
                emitTerminal(session.userId, `MYSTERYBOX — ${name} ran "${text}": ${res.message}`, res.ok);
            } catch (err) {
                reportError(session.userId, `running "${text}" for a mystery box prize`, err);
            }
        }
    };
    const delay = Math.max(0, Number(prize.effect.seconds) || 0);
    if (!delay){
        run();
        return;
    }
    emitTerminal(session.userId, `MYSTERYBOX — ${name}'s command${lines.length === 1 ? "" : "s"} will run in ${delay}s.`);
    const t = slots(session.userId);
    const cmds = t.cmds || (t.cmds = new Set());
    const id = setTimeout(() => {
        cmds.delete(id);
        if (session.loggedOut)
            return;
        run();
    }, delay * 1000);
    cmds.add(id);
}

function restorableText(session: TimerUserSession, box: any): string {
    const boxes = Array.isArray(session.textBoxes) ? session.textBoxes : [];
    const want = String(box || "").trim().toLowerCase();
    const found = boxes.find((b: any) => String(b.name || "").trim().toLowerCase() === want)
        || boxes.find((b: any) => String(b.id) === String(box || "").trim());
    return found && typeof found.text === "string" ? found.text : "";
}

// a one-line description of a prize's effect, for the dashboard list and the terminal. kept here so the ui
// can't describe an effect the server doesn't implement.
export function describeEffect(effect: any): string {
    const e = effect || {};
    const mins = (s: number) => s >= 60 && s % 60 === 0 ? `${s / 60}m` : `${s}s`;
    if (e.kind === "michelin")
        return "a kitchen event in Hell's Slophouse (a test spin doesn't send it to the game)";
    if (e.kind === "addTime")
        return e.seconds > 0 ? `adds ${mins(e.seconds)}` : "adds nothing (set the seconds)";
    if (e.kind === "removeTime")
        return e.seconds > 0 ? `takes ${mins(e.seconds)}` : "takes nothing (set the seconds)";
    if (e.kind === "emp")
        return e.seconds > 0 ? `stops anybody opening a mystery box for ${mins(e.seconds)} (wonder boxes still open)` : "disables nothing (set the seconds)";
    if (e.kind === "emoteOnly")
        return e.seconds > 0 ? `turns chat emote-only for ${mins(e.seconds)}` : "does nothing (set the seconds)";
    if (e.kind === "subOnly")
        return e.seconds > 0 ? `turns chat sub-only for ${mins(e.seconds)}` : "does nothing (set the seconds)";
    if (e.kind === "pauseTimer")
        return e.seconds > 0 ? `pauses the timer ${mins(e.seconds)}` : "pauses nothing (set the seconds)";
    if (e.kind === "timebomb" || e.kind === "icestaff"){
        const bomb = e.seconds > 0
            ? `freezes the timer, and every contribution keeps it frozen another ${mins(e.seconds)}`
                + (e.bombGoalSec > 0 ? ` — keep it alive ${mins(e.bombGoalSec)} for ${e.bombReward === "boxes" ? `${e.boxes} ${boxesWord(effectBoxKind(e), e.boxes)}` : `+${mins(e.rewardSeconds)}`}` : "")
                + (e.bombLastBoxes > 0 ? `; the last to contribute before it goes off gets ${e.bombLastBoxes} ${boxesWord(effectBoxKind(e), e.bombLastBoxes)}` : "")
            : "freezes nothing (set the seconds)";
        if (e.kind === "timebomb")
            return bomb;
        return e.charges > 0 && e.seconds > 0
            ? `gives the winner ${e.charges} ice staff use${e.charges === 1 ? "" : "s"}; each one ${bomb}`
            : "gives nothing (set the uses and the seconds)";
    }
    if (e.kind === "beatemup")
        return e.seconds > 0 && (e.timeoutSeconds > 0 || e.rewardSeconds > 0)
            ? `for ${mins(e.seconds)}, every chatter who @s the opener adds ${mins(e.timeoutSeconds)} to their timeout${e.rewardSeconds > 0 ? ` and +${mins(e.rewardSeconds)} to the timer` : ""}`
            : "beats up nobody (set how long it runs and the timeout and/or time per hit)";
    if (e.kind === "shield")
        return e.charges > 0 ? `blocks the winner's next ${e.charges} timeout${e.charges === 1 ? "" : "s"} from the bot` : "blocks nothing (set how many)";
    if (e.kind === "potato")
        return e.seconds > 0
            ? `the opener holds a hot potato; @ passes it (+${mins(e.rewardSeconds)} each); holder at ${mins(e.seconds)} is timed out ${mins(e.timeoutSeconds)}`
            : "passes nothing (set how long it runs)";
    // a one-winner game's prize: its boxes, its time (solve for x only), its giveaway — "" when it has none
    const wins = (time = false) => [
        e.boxes > 0 ? `${e.boxes} ${boxesWord(effectBoxKind(e), e.boxes)}` : "",
        time && e.rewardSeconds > 0 ? `+${mins(e.rewardSeconds)}` : "",
        e.giveaway ? `the "${e.giveaway}" giveaway` : "",
    ].filter((x) => x).join(" and ");
    if (e.kind === "cup")
        return e.seconds > 0
            ? `the opener is "it"; @-ing whoever is it steals it; it at ${mins(e.seconds)} wins ${wins() || "nothing"}`
            : "plays nothing (set how long it runs)";
    if (e.kind === "algebra")
        return e.seconds > 0 && wins(true)
            ? `chat has ${mins(e.seconds)} to solve a difficulty ${e.difficulty} equation; the first right answer wins ${wins(true)}`
            : "solves nothing (set how long, and boxes, time and/or a giveaway)";
    if (e.kind === "shell")
        return e.seconds > 0 && wins()
            ? `the opener picks 1 of ${e.shells} shells within ${mins(e.seconds)}; the right one wins ${wins()}`
            : "plays nothing (set how long they get, and the boxes and/or a giveaway)";
    if (e.kind === "voteup")
        return e.seconds > 0 && wins()
            ? `chat @s for ${mins(e.seconds)}; the most-voted wins ${wins()}`
            : "votes on nothing (set how long it runs, and the boxes and/or a giveaway)";
    if (e.kind === "giveaway")
        return `whoever lands it wins ${e.giveaway ? `the "${e.giveaway}" giveaway` : "a giveaway named after this prize"} — logged on the Giveaways tab to ship`;
    if (e.kind === "vote")
        return e.seconds > 0 && e.timeoutSeconds > 0
            ? `chat @s for ${mins(e.seconds)}; the top ${e.topCount} are timed out ${mins(e.timeoutSeconds)}`
            : "votes on nothing (set how long it runs and the timeout)";
    if (e.kind === "weenie"){
        const phrases: string[] = Array.isArray(e.phrases) ? e.phrases : [];
        if (!(e.seconds > 0) || !phrases.length)
            return "hunts nothing (set how long it runs and a phrase)";
        return `nobody can say ${phrases.map((p) => `"${p}"`).join(" / ")} for ${mins(e.seconds)}${e.rewardSeconds > 0 ? ` — +${mins(e.rewardSeconds)} if nobody does` : ""}`;
    }
    if (e.kind === "timeBoost")
        return e.seconds > 0 && e.factor > 1
            ? `every contribution is worth x${e.factor} for ${mins(e.seconds)}`
            : "boosts nothing (set the seconds and a multiplier above 1)";
    if (e.kind === "nuke")
        return e.seconds > 0 && e.percent > 0
            ? `times out ${e.percent}% of the chatters who are talking, for ${mins(e.seconds)}`
            : "times out nobody (set the share and the seconds)";
    if (e.kind === "raygun")
        return e.charges > 0 && e.seconds > 0
            ? `gives the winner ${e.charges} ray gun shot${e.charges === 1 ? "" : "s"}, ${mins(e.seconds)} each`
            : "gives nothing (set the shots and the seconds)";
    if (e.kind === "thundergun")
        return e.charges > 0
            ? `gives the winner ${e.charges} thunder gun ${shots(e.charges)}, ${mins(THUNDERGUN_SEC)} each`
            : "gives nothing (set the shots)";
    if (e.kind === "fuckyougun")
        return e.charges > 0
            ? `gives the winner ${e.charges} fuck you gun ${shots(e.charges)}, 24 hours each`
            : "gives nothing (set the shots)";
    if (e.kind === "firstaid")
        return e.charges > 0
            ? `gives the winner ${e.charges} first aid kit${e.charges === 1 ? "" : "s"}, each ending somebody's timeout`
            : "gives nothing (set the kits)";
    if (e.kind === "doubleTime")
        return "doubles the time of the winner's next contribution";
    if (e.kind === "extraBoxes")
        return e.boxes > 0 ? `gives the winner ${e.boxes} more box${e.boxes === 1 ? "" : "es"}` : "gives nothing (set the boxes)";
    if (e.kind === "wonderBoxes")
        return e.boxes > 0 ? `gives the winner ${e.boxes} wonder box${e.boxes === 1 ? "" : "es"}` : "gives nothing (set the boxes)";
    if (e.kind === "chant"){
        const chants: any[] = Array.isArray(e.chants) ? e.chants : [];
        if (!chants.length)
            return "asks nothing (add a chant)";
        const list = chants.map((c) => `"${c.phrase}" x${c.times} in ${mins(c.seconds)}`).join(", ");
        return `${e.rounds > 1 ? `${e.rounds} rounds, each drawn from` : "chat has to say"} ${list}${e.unique !== false ? ", one per person" : ""}${e.streak ? ", in a row" : ""}${e.rewardSeconds > 0 ? ` — for +${mins(e.rewardSeconds)}` : ""}`;
    }
    if (e.kind === "infection")
        return e.seconds > 0 && e.timeoutSeconds > 0
            ? `the opener is patient zero; @-ing spreads it for ${mins(e.seconds)}, then everyone infected is timed out ${mins(e.timeoutSeconds)}`
                + (e.infectBoxes > 0 ? `; infecting more than ${e.infectGoal} earns ${e.infectBoxes} ${boxesWord(effectBoxKind(e), e.infectBoxes)}` : "")
                + (e.shotBoxes > 0 ? `; shooting somebody infected earns ${e.shotBoxes} ${boxesWord(effectBoxKind(e), e.shotBoxes)}` : "")
            : "infects nobody (set the spread time and the timeout)";
    if (e.kind === "monkeybomb")
        return e.charges > 0 && e.seconds > 0
            ? `gives the winner ${e.charges} monkey bomb${e.charges === 1 ? "" : "s"}; each one runs ${mins(e.seconds)}, everyone who types MONKEY adds +${mins(e.rewardSeconds)} and is timed out ${mins(e.timeoutSeconds)} when it blows`
            : "gives nothing (set the bombs and how long one runs)";
    if (e.kind === "bff")
        return e.seconds > 0
            ? `for ${mins(e.seconds)}, two chatters who @ each other become BFFs (one each)${e.rewardSeconds > 0 ? `; every pair puts +${mins(e.rewardSeconds)} on the timer` : ""}`
            : "pairs nobody (set how long it runs)";
    if (e.kind === "rollcall"){
        const phrases: string[] = Array.isArray(e.phrases) ? e.phrases : [];
        if (!(e.seconds > 0) || !phrases.length)
            return "calls nobody (set how long it runs and a phrase)";
        return `for ${mins(e.seconds)}, calls on chatters one at a time to say ${phrases.map((p) => `"${p}"`).join(" / ")} within ${e.answerSeconds}s — +${mins(e.rewardSeconds)} per answer`;
    }
    if (e.kind === "jukebox")
        return e.track ? `plays "${e.track}" through in the background` : "plays nothing (pick a track)";
    if (e.kind === "schizo")
        return e.seconds > 0 ? `reads chat aloud for ${mins(e.seconds)}${e.sayNames ? ", naming who said what" : ""}` : "reads nothing (set the seconds)";
    if (e.kind === "playEvent")
        return e.eventId ? "plays an event clip" : "plays nothing (pick an event)";
    if (e.kind === "textBox")
        return e.box ? `sets the "${e.box}" text box${e.seconds > 0 ? ` for ${mins(e.seconds)}` : ""}` : "sets nothing (pick a text box)";
    if (e.kind === "command"){
        const lines = String(e.command || "").split(/\r?\n/).map((l: string) => l.trim()).filter((l: string) => l);
        return lines.length
            ? `runs ${lines.length === 1 ? `"${lines[0]}"` : `${lines.length} commands`}${e.seconds > 0 ? ` after ${mins(e.seconds)}` : ""}`
            : "runs nothing (type a command)";
    }
    return "does nothing";
}

// ---------------------------------------------------------------------------
// the "mb <action>" command, from the dashboard terminal or from chat
// ---------------------------------------------------------------------------

// one implementation so the two can't drift, same contract as runFiresaleCommand. `self` is who typed it in
// chat (blank from the terminal); the actions that name somebody else are gated on `isMod` by the caller.
export function runMysteryBoxCommand(session: TimerUserSession, cmd: { action: string, name: string, count: number, kind?: BoxKind },
    self?: { login: string, displayName: string }): { ok: boolean, message: string } {
    const kind: BoxKind = cmd.kind === "wonder" || cmd.kind === "michelin" ? cmd.kind : "mystery";
    const cfg = boxSettings(session, kind);
    const head = kind === "wonder" ? "wb" : kind === "michelin" ? "mib" : "mb";
    const target = cmd.name || (self ? self.login : "");
    const targetName = cmd.name || (self ? self.displayName : "");

    if (cmd.action === "open"){
        if (!target)
            return { ok: false, message: `Usage: ${head} open <name> — or type !${cfg.command} open in chat.` };
        return openMysteryBox(session, target, targetName, kind);
    }
    if (cmd.action === "count"){
        if (!target)
            return { ok: false, message: `Usage: ${head} count <name>` };
        const n = boxCount(session, target, kind);
        return { ok: true, message: `${targetName || target} has ${n} ${boxesWord(kind, n)}.` };
    }
    if (cmd.action === "give"){
        if (!cmd.name)
            return { ok: false, message: `Usage: ${head} give <name> [count]` };
        const n = Math.max(1, Math.min(9999, Math.trunc(cmd.count) || 1));
        const held = grantMysteryBox(session, cmd.name, cmd.name, n, "", kind);
        return { ok: true, message: `Gave ${cmd.name} ${n} ${boxesWord(kind, n)} — they hold ${held}.` };
    }
    if (cmd.action === "take"){
        if (!cmd.name)
            return { ok: false, message: `Usage: ${head} take <name> [count]` };
        const have = boxCount(session, cmd.name, kind);
        if (!have)
            return { ok: false, message: `${cmd.name} isn't holding any ${boxWord(kind)}es.` };
        const n = Math.max(1, Math.min(have, Math.trunc(cmd.count) || 1));
        const held = grantMysteryBox(session, cmd.name, cmd.name, -n, "", kind);
        return { ok: true, message: `Took ${n} box${n === 1 ? "" : "es"} from ${cmd.name} — they hold ${held}.` };
    }
    if (cmd.action === "stop"){
        if (!isOpening(session))
            return { ok: false, message: "No mystery box is being opened." };
        endMysteryBox(session);
        return { ok: true, message: "Mystery box cleared off the overlay." };
    }
    if (cmd.action === "revive"){
        // "mb revive" starts it with whatever the tab has set; "mb revive stop" (or cancel) calls it off
        const sub = String(cmd.name || "").toLowerCase();
        if (sub === "stop" || sub === "cancel"){
            if (!isReviving(session))
                return { ok: false, message: "No quick revive is running." };
            endQuickRevive(session);
            return { ok: true, message: "Quick revive called off." };
        }
        return startQuickRevive(session);
    }
    // test: run the whole sequence on a named prize without spending anybody's box, so the operator can see
    // what a prize looks and sounds like — the effect fires for real, exactly as it would in front of chat
    const prize = cmd.name ? findPrize(session, cmd.name, kind) : null;
    if (cmd.name && !prize)
        return { ok: false, message: `No prize called "${cmd.name}". Try: ${boxPrizes(session, kind).map((p: any) => p.name || p.id).join(", ") || "(none set up)"}.` };
    return testMysteryBox(session, prize ? prize.id : "", kind);
}

// the dashboard's Test: spin the reel for real, landing on a named prize (or a fair draw when none is named),
// without taking a box off anybody.
export function testMysteryBox(session: TimerUserSession, prizeId: string, kind: BoxKind = "mystery"): { ok: boolean, message: string } {
    if (isOpening(session))
        return { ok: false, message: "A box is already being opened." };
    if (isReviving(session))
        return { ok: false, message: "A quick revive is running — wait for it to finish." };
    const prize = prizeId ? findPrize(session, prizeId, kind) : drawPrize(session, kind);
    if (!prize)
        return { ok: false, message: "No prize is set up to be won yet." };
    const cfg = mbSettings(session);
    const mb = getMysteryBox(session);
    mb.nonce = (mb.nonce || 0) + 1;
    mb.phase = "spinning";
    mb.kind = kind;
    mb.game = kind === "michelin" ? boxGame(session) : "";
    mb.opener = "test";
    mb.openerName = "TEST";
    mb.isTest = true; // a rehearsal changes the timer for real, but it must not announce itself to chat
    mb.prizeId = prize.id;
    const strip = buildReel(session, prize.id, kind);
    mb.reel = strip.reel;
    mb.startIndex = strip.startIndex;
    mb.landIndex = strip.landIndex;
    mb.startedAt = Date.now();
    mb.endsAt = Date.now() + cfg.spinSec * 1000;
    mb.wonAt = 0;
    pushMysteryBox(session);
    const t = slots(session.userId);
    clearTimeout(t.land);
    clearTimeout(t.done);
    t.land = setTimeout(() => {
        try {
            landMysteryBox(session);
        } catch (err) {
            reportError(session.userId, "landing a test mystery box", err);
            endMysteryBox(session);
        }
    }, cfg.spinSec * 1000);
    return { ok: true, message: `Testing "${prize.name || prize.id}" — ${describeEffect(prize.effect)}.` };
}

// ---------------------------------------------------------------------------
// the ray gun
// ---------------------------------------------------------------------------

// how long one shot times somebody out for. the thunder gun's is fixed. the ray gun's comes from the prize
// that granted the charges, but a charge doesn't remember which prize it came from, so the CURRENT ray gun
// prize's setting is what a shot is worth — which also means the operator can retune it without invalidating
// shots people are already holding.
export function gunSeconds(session: TimerUserSession, gun: GunKind): number {
    if (gun === "thundergun")
        return THUNDERGUN_SEC;
    if (gun === "firstaid")
        return FIRST_AID_SEC;
    if (gun === "fuckyougun")
        return FUCK_YOU_GUN_SEC;
    const prize = mbSettings(session).prizes.find((p: any) => p.effect && p.effect.kind === "raygun" && p.effect.seconds > 0);
    return prize ? Math.min(MAX_NUKE_SEC, prize.effect.seconds) : 600;
}

// fire one. the charge is spent up front and handed back if the shot doesn't land, because the alternative —
// checking first — can't tell the difference between a name nobody has and a name twitch will refuse.
// "random" as the target: somebody who has typed in the last randomShotMin minutes — not the shooter, not a mod
// or the broadcaster (twitch would refuse them), not the bot. "" when there's nobody.
function randomTarget(session: TimerUserSession, shooter: string): string {
    const channel = String((session.connections && session.connections.twitch && session.connections.twitch.channel) || "").toLowerCase();
    const bot = String((session.connections && session.connections.twitchBot && session.connections.twitchBot.botLogin) || "").toLowerCase();
    const pool = activeChatters(session, mbSettings(session).randomShotMin * 60000)
        .filter((k) => k !== shooter && k !== channel && k !== bot);
    return pool.length ? pool[Math.floor(Math.random() * pool.length)] : "";
}

export async function shootGun(session: TimerUserSession, gun: GunKind, shooter: any, shooterName: any, target: any): Promise<{ ok: boolean, message: string }> {
    const g = GUNS[gun];
    const key = boxKey(shooter);
    const who = str(shooterName, MAX_NAME) || key;
    // the ray gun, thunder gun and fuck you gun can be fired at random; first aid is always aimed
    if (key && michelinLive(session))
        return kitchenWeapon(session, gun, key, who, target, gunCount(session, gun, key), () => grantGun(session, gun, key, who, -1));
    const random = !g.heal && String(target || "").trim().toLowerCase() === "random";
    const at = random ? randomTarget(session, key) : resolveTarget(session, target);
    if (!key)
        return { ok: false, message: "" };
    if (random && !at)
        return { ok: false, message: `@${who} there's nobody around to hit at random. You keep it.` };
    if (!at)
        return { ok: false, message: `@${who} ${g.heal ? "heal" : "shoot"} who? Try !${g.command(session)} someone.` };
    if (gunCount(session, gun, key) < 1)
        return { ok: false, message: `@${who} you have no ${g.name} ${g.unit}s left.` };
    // somebody hit by the fuck you gun stays down: no first aid on them for a day after the hit. checked
    // before the charge is spent, so the medic keeps theirs.
    if (g.heal){
        const hitAt = fuckedRecently(session, at);
        if (hitAt)
            return { ok: false, message: `@${who} @${at} got hit with the ${GUNS.fuckyougun.name} — no first aid for them for another ${fmtWait(hitAt + FUCKED_MS - Date.now())}. You keep yours.` };
    }
    const secs = gunSeconds(session, gun);

    grantGun(session, gun, key, who, -1);
    // some guns go straight through a shield (the PHD Flopper); first aid's "timeout" is a heal and mustn't
    // spend one either
    const res = await chatTimeoutOne(session, at, secs, `${g.name} — ${who}`, g.heal || g.pierces);
    if (res.blocked){
        // it hit — it just hit a shield. the shot is spent, the same as if it had landed; the block itself
        // has already been said in chat.
        emitTerminal(session.userId, `${g.tag} — ${who} shot ${at}, who blocked it; ${gunCount(session, gun, key)} shot(s) left.`, true);
        return { ok: true, message: "" };
    }
    if (!res.ok){
        // it didn't land, so they keep the shot. a charge silently eaten by a typo'd name would be the
        // worst possible outcome for something won from a prize.
        grantGun(session, gun, key, who, 1);
        return { ok: false, message: `@${who} that ${g.heal ? "didn't work" : "shot missed"} — ${res.message}. You keep it.` };
    }
    const left = gunCount(session, gun, key);
    if (gun === "fuckyougun")
        fuckedYou(session)[at.toLowerCase()] = Date.now();
    // a hit on somebody carrying a running infection pays the shooter, when the infection says so
    if (!g.heal)
        shotLanded(session, key, who, at);
    if (g.heal){
        emitTerminal(session.userId, `${g.tag} — ${who} healed ${at}; ${charges(g, left)} left.`, true);
        return { ok: true, message: `@${who} used first aid on @${at} — back on their feet! ${charges(g, left)} left.` };
    }
    emitTerminal(session.userId, `${g.tag} — ${who} shot ${at}${random ? " at random" : ""} (${secs}s); ${left} ${shots(left)} left.`, true);
    return {
        ok: true,
        message: `@${who} ${random ? "fired blind and hit" : "shot"} @${random ? chatterName(session, at) : at} with the ${g.name} — ${shotLength(secs)} ${g.flavor}. ${left} ${shots(left)} left.`,
    };
}

// ---------------------------------------------------------------------------
// chat
// ---------------------------------------------------------------------------

// who the fuck you gun landed on, and when (ms), keyed by login. first aid won't work on them for a day
// after. saved with the session, so a restart doesn't hand out a loophole; entries older than a day are
// dropped whenever it's read.
const FUCKED_MS = 24 * 3600 * 1000;

function fuckedYou(session: TimerUserSession): { [login: string]: number } {
    const m = session.fuckedYou || (session.fuckedYou = {});
    const cutoff = Date.now() - FUCKED_MS;
    for (const k of Object.keys(m))
        if (!(m[k] > cutoff))
            delete m[k];
    return m;
}

// when they were hit, if it was in the last day; 0 if not
function fuckedRecently(session: TimerUserSession, login: string): number {
    return fuckedYou(session)[String(login || "").toLowerCase()] || 0;
}

// "!raygun <name>" / "!thundergun <name>" fires one; the command on its own says how many are left. open to
// every chatter, since the whole point is that a viewer won them. returns true if the line was consumed.
export function handleRaygunChat(session: TimerUserSession, login: string, displayName: string, text: string): boolean {
    const body = String(text || "").trim();
    if (!body.startsWith("!"))
        return false;
    const parts = body.slice(1).split(/\s+/);
    const head = parts[0].toLowerCase();
    // the ray gun wins if the two commands have been set the same
    const gun = GUN_KINDS.find((k) => GUNS[k].command(session) === head);
    if (!gun){
        if (head === mbSettings(session).monkeyCommand){
            handleMonkeyChat(session, login, String(displayName || login || ""), parts[1] || "");
            return true;
        }
        if (head !== mbSettings(session).iceStaffCommand)
            return false;
        handleIceStaffChat(session, login, String(displayName || login || ""), parts[1] || "");
        return true;
    }
    const g = GUNS[gun];
    const who = String(displayName || login || "");

    if (!parts[1]){
        const n = gunCount(session, gun, login);
        if (tellNow(session.userId, String(login || "")))
            chatSay(session, n > 0
                ? `@${who} you have ${charges(g, n)} — !${g.command(session)} <name> to use one${g.heal ? "" : `, or !${g.command(session)} random`}.`
                : `@${who} you have no ${g.name} ${g.unit}s.`);
        return true;
    }
    shootGun(session, gun, login, who, parts[1]).then((res) => {
        // a hit is always announced — that's the whole point of shooting somebody in front of chat. a miss
        // is rate limited like any other refusal, so a wrong name typed over and over can't flood.
        if (res.message && (res.ok || tellNow(session.userId, String(login || ""))))
            chatSay(session, res.message);
    }).catch((err) => reportError(session.userId, `firing a ${g.name}`, err));
    return true;
}

// ---------------------------------------------------------------------------
// the ice staff
// ---------------------------------------------------------------------------

// "!icestaff" uses one; "!icestaff count" says how many are left. like the guns, open to every chatter.
function handleIceStaffChat(session: TimerUserSession, login: string, who: string, arg: string){
    const cmd = mbSettings(session).iceStaffCommand;
    if (arg.toLowerCase() === "count"){
        const n = ledgerCount(mbIceStaffs(session), login);
        if (tellNow(session.userId, String(login || "")))
            chatSay(session, n > 0
                ? `@${who} you have ${n} ice staff use${n === 1 ? "" : "s"} — !${cmd} to freeze the timer.`
                : `@${who} you have no ice staff uses.`);
        return;
    }
    const res = useIceStaff(session, login, who);
    // a freeze is always announced; a refusal is rate limited like any other, so it can't be used to flood
    if (res.message && (res.ok || tellNow(session.userId, String(login || ""))))
        chatSay(session, res.message);
}

// use one: the timebomb, exactly as the prize would set it off, with the ICE STAFF prize's settings. a use
// doesn't remember which prize it came from, so the current ice staff prize is what one is worth — as the ray
// gun's shot length works — and the operator can retune it without invalidating uses people already hold.
// whoever used it is who a "boxes" keep-it-alive reward pays.
export function useIceStaff(session: TimerUserSession, login: any, displayName: any): { ok: boolean, message: string } {
    const key = boxKey(login);
    const who = str(displayName, MAX_NAME) || key;
    if (!key)
        return { ok: false, message: "" };
    const prize = mbSettings(session).prizes.find((p: any) => p.effect && p.effect.kind === "icestaff" && p.effect.seconds > 0);
    // Freezes the timer during Twitch Plays too, instead of becoming the kitchen's donation-streak bomb
    if (ledgerCount(mbIceStaffs(session), key) < 1)
        return { ok: false, message: `@${who} you have no ice staff uses.` };
    const name = (prize && prize.name) || "Ice Staff";
    // checked before the use is spent, so these never cost anybody theirs
    if (!prize)
        return { ok: false, message: `@${who} the ice staff isn't set up right now — you keep yours.` };
    if (!(session.endTime > Date.now()))
        return { ok: false, message: `@${who} the timer isn't running — nothing to freeze. You keep yours.` };
    if (session.timerPause)
        return { ok: false, message: `@${who} the timer is already frozen — save it for later. You keep yours.` };
    grantIceStaff(session, key, who, -1);
    applyEffect(session, { id: prize.id, name, effect: { ...prize.effect, kind: "timebomb" } }, { login: key, name: who, test: false, label: "ice staff" });
    const left = ledgerCount(mbIceStaffs(session), key);
    emitTerminal(session.userId, `ICESTAFF — ${who} froze the timer; ${left} use${left === 1 ? "" : "s"} left.`, true);
    return {
        ok: true,
        message: `@${who} used the ${name} — the timer is FROZEN! Every contribution keeps it frozen another ${sayTime(prize.effect.seconds)}. ${left} use${left === 1 ? "" : "s"} left.`,
    };
}

// ---------------------------------------------------------------------------
// the monkey bomb
// ---------------------------------------------------------------------------

// "!monkey" throws one; "!monkey count" says how many are left. open to every chatter, like the guns.
function handleMonkeyChat(session: TimerUserSession, login: string, who: string, arg: string){
    const cmd = mbSettings(session).monkeyCommand;
    if (arg.toLowerCase() === "count"){
        const n = ledgerCount(mbMonkeyBombs(session), login);
        if (tellNow(session.userId, String(login || "")))
            chatSay(session, n > 0
                ? `@${who} you have ${n} monkey bomb${n === 1 ? "" : "s"} — !${cmd} to throw one.`
                : `@${who} you have no monkey bombs.`);
        return;
    }
    const res = useMonkeyBomb(session, login, who);
    if (res.message && (res.ok || tellNow(session.userId, String(login || ""))))
        chatSay(session, res.message);
}

// throw one: a monkey bomb game with the CURRENT monkey bomb prize's settings, as the ice staff works. it shares
// the challenge slot on the Mystery Box source, so it waits for whatever is on there — and the bomb is kept.
export function useMonkeyBomb(session: TimerUserSession, login: any, displayName: any): { ok: boolean, message: string } {
    const key = boxKey(login);
    const who = str(displayName, MAX_NAME) || key;
    if (!key)
        return { ok: false, message: "" };
    const prize = mbSettings(session).prizes.find((p: any) => p.effect && p.effect.kind === "monkeybomb" && p.effect.seconds > 0);
    if (michelinLive(session))   // the kitchen's version: cooks who type MONKEY run to it, and the thrower takes their tips when it blows
        return kitchenWeapon(session, "monkeybomb", key, who, "", ledgerCount(mbMonkeyBombs(session), key), () => grantMonkeyBomb(session, key, who, -1), prize ? prize.effect.seconds : 0);
    if (ledgerCount(mbMonkeyBombs(session), key) < 1)
        return { ok: false, message: `@${who} you have no monkey bombs.` };
    if (!prize)
        return { ok: false, message: `@${who} the monkey bomb isn't set up right now — you keep yours.` };
    const e = prize.effect;
    const cfg = mbSettings(session);
    const res = startChallenge(session, {
        kind: "monkey",
        title: prize.name || "MONKEY BOMB",
        subtitle: "",
        unit: "MONKEYS",
        seconds: e.seconds,
        goal: 0,
        music: e.loopSound,
        musicVolume: e.loopVolume,
        countSound: e.countSound,
        countVolume: e.countVolume,
        winSound: "",
        winVolume: 1,
        winText: "",
        failSound: e.failSound,
        failVolume: e.failVolume,
        failText: "KABOOM!",
        holdSec: Math.max(cfg.revealHoldSec, 10),
        announce: true,
        phrase: "",
        rewardSeconds: e.rewardSeconds,
        streak: false,
        rounds: 1,
        chants: [],
        patientZero: key,
        patientZeroName: who,
        timeoutSeconds: Math.min(MAX_NUKE_SEC, e.timeoutSeconds),
        label: `monkey bomb: ${prize.name || prize.id}`,
    });
    if (!res.ok)
        return { ok: false, message: `@${who} you can't throw it right now — ${res.message.replace(/\.$/, "").toLowerCase()}. You keep it.` };
    grantMonkeyBomb(session, key, who, -1);
    const left = ledgerCount(mbMonkeyBombs(session), key);
    emitTerminal(session.userId, `MONKEYBOMB — ${who} threw one; ${left} left.`, true);
    return { ok: true, message: "" };
}

// how often one person may be told why they can't open a box
const TELL_COOLDOWN = 20000;
const toldAt: { [userId: number]: { [login: string]: number } } = {};

function tellNow(userId: number, login: string): boolean {
    const mine = toldAt[userId] || (toldAt[userId] = {});
    const now = Date.now();
    // sweep anyone whose cooldown lapsed, so a long stream can't grow this without bound
    for (const k of Object.keys(mine))
        if (now - mine[k] > TELL_COOLDOWN)
            delete mine[k];
    if (mine[login] !== undefined)
        return false;
    mine[login] = now;
    return true;
}

// how long ago each chatter was last reminded they're sitting on a box. transient: a restart just means
// the next reminder can come a little early
const remindedAt: { [userId: number]: { [login: string]: number } } = {};

function markReminded(userId: number, login: string){
    if (!login)
        return;
    const mine = remindedAt[userId] || (remindedAt[userId] = {});
    mine[login] = Date.now();
}

// what chat calls the double time prize — whatever the operator named it ("Pack-a-Punch"), so the reminder
// uses the word chat saw on the reel
function doubleTimeName(cfg: any, more: any[] = []): string {
    const p = cfg.prizes.concat(more).find((x: any) => x.effect && x.effect.kind === "doubleTime" && x.name);
    return p ? p.name : "double time";
}

// somebody talking in chat while holding an unopened box — or a double time they haven't spent yet — gets a
// nudge, once per remindEveryMin each. one line covers both, so holding both isn't two messages.
// command lines are skipped — "!mb open" is already them doing something about it.
export function remindUnopened(session: TimerUserSession, login: string, displayName: string, text: string){
    const cfg = mbSettings(session);
    if (!cfg.enabled || !cfg.remindUnopened)
        return;
    const key = boxKey(login);
    if (!key || String(text || "").trim().charAt(0) === "!")
        return;
    const bot = String((session.connections && session.connections.twitchBot && session.connections.twitchBot.botLogin) || "").toLowerCase();
    if (bot && key === bot)
        return;
    // boxes chat is being held off from opening aren't worth a nudge yet; a double is spent by contributing,
    // which nothing holds back
    // during twitch plays only michelin boxes can be opened, so those are the ones worth a nudge (and the others
    // the rest of the time)
    const wcfg = wbSettings(session);
    const mi = miSettings(session);
    const kitchen = michelinLive(session);
    // while the game shows videos (SlopTV, the clip show) no box of any kind is worth a nudge. the game may call its
    // kitchen closed then, which puts mystery and wonder boxes back on: they still open, chat just isn't pinged about it
    const tv = gameOnTv(session);
    const n = cfg.allowOpening && !kitchen && !tv ? boxCount(session, key) : 0;
    const w = wcfg.enabled && wcfg.allowOpening && !kitchen && !tv ? boxCount(session, key, "wonder") : 0;
    const m = kitchen && mi.allowOpening && !tv ? boxCount(session, key, "michelin") : 0;
    const doubles = ledgerCount(mbDoubleTime(session), key);
    if (n < 1 && w < 1 && m < 1 && doubles < 1)
        return;
    const mine = remindedAt[session.userId] || (remindedAt[session.userId] = {});
    const now = Date.now();
    const every = cfg.remindEveryMin * 60 * 1000;
    // sweep the stale ones so a long stream can't grow this without bound
    for (const k of Object.keys(mine))
        if (now - mine[k] > every)
            delete mine[k];
    if (mine[key] !== undefined)
        return;
    mine[key] = now;
    const who = str(displayName, MAX_NAME) || key;
    const boxLine = n > 0 ? `you have ${n} unopened mystery box${n === 1 ? "" : "es"} — type !${cfg.command} open to open ${n === 1 ? "it" : "one"}!` : "";
    const miLine = m > 0 ? `you have ${m} unopened Michelin box${m === 1 ? "" : "es"} — type !${michelinChatCommand(session)} open to send ${m === 1 ? "it" : "one"} to the kitchen!` : "";
    const wbLine = w > 0 ? `${n > 0 ? "You also have" : "you have"} ${w} unopened wonder box${w === 1 ? "" : "es"} — type !${wcfg.command} open to open ${w === 1 ? "it" : "one"}!` : "";
    const dtName = doubleTimeName(cfg);
    const dtLine = doubles > 0
        ? `${n > 0 || w > 0 || m > 0 ? "You also have" : "you have"} ${doubles > 1 ? `${doubles} ${dtName}` : dtName} ready — your next sub, cheer or donation is worth DOUBLE time!`
        : "";
    chatSay(session, `@${who} ${[boxLine, miLine, wbLine, dtLine].filter((l) => l).join(" ")}`);
}

// every twitch chat line gets offered here, the same way firesale does it. returns true if the line was
// consumed as mysterybox traffic and the caller should stop processing it.
// "!mb open" and "!mb count" are open to EVERY chatter — they're spending their own box and asking about
// their own wallet. the actions that name somebody else (give / take / stop / test) are mod-only.
// `may` is the Permissions tab's say on the mod-only actions; it reports its own refusals
function fmtWait(ms: number): string {
    const s = Math.ceil(ms / 1000);
    return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${s % 60 ? ` ${s % 60}s` : ""}`;
}

export function handleMysteryBoxChat(session: TimerUserSession, login: string, displayName: string, text: string, isMod: boolean,
    may: (key: string) => boolean = () => true): boolean {
    const body = String(text || "").trim();
    if (!body.startsWith("!"))
        return false;
    const parts = body.slice(1).split(/\s+/);
    const head = parts[0].toLowerCase();
    // the mystery box's command wins if the two have been set the same
    const mi = miSettings(session);
    let kind: BoxKind | "" = head === mbSettings(session).command ? "mystery" : head === wbSettings(session).command ? "wonder"
        : mi.enabled && head === mi.command ? "michelin" : "";
    if (!kind)
        return false;
    // during twitch plays the mystery box is off and michelin boxes are the box: chat's own "!mb open", "!mb count",
    // "!mb buy" and plain "!mb" act on michelin boxes then. a mod's give/take/stop/test on !mb still means mystery boxes.
    if (kind === "mystery" && michelinLive(session) && ["", "open", "count", "check", "buy", "shop", "credit", "credits"].includes((parts[1] || "").toLowerCase()))
        kind = "michelin";
    // "!mib buy" is hell's slophouse's: a viewer spending their game credit on a box. the game hears it in chat
    // itself and hands the box over to this wallet, so the bot says nothing.
    if (kind === "michelin" && /^(buy|shop|credit|credits)$/i.test(parts[1] || ""))
        return true;
    const cfg = boxSettings(session, kind);
    const word = boxWord(kind);

    // a plain "!mib" rolls, like "!mb" (SHiFT 2026-12-17: "!mib count should count, !mib should roll"); "check" is a
    // second word for count on every box ("!mib check", "!mb check")
    const said = (parts[1] || "").toLowerCase();
    const action = said === "check" ? "count" : said;
    const self = { login: String(login || ""), displayName: String(displayName || login || "") };

    if (action === "open" || action === ""){
        // chat's half of the feature can be held back on its own. checked HERE rather than in
        // openMysteryBox, so the dashboard can still open one on somebody's behalf and still rehearse a
        // prize while chat is held off — turning this off is about timing, not about breaking the operator's
        // own controls.
        if (!cfg.allowOpening){
            if (boxCount(session, self.login, kind) > 0 && tellNow(session.userId, self.login))
                chatSay(session, `@${self.displayName} ${word}es can't be opened right now — hang on to it, yours is safe.`);
            return true;
        }
        // the cooldown between openings, likewise chat's alone. only somebody holding a box hears about it,
        // and only once in a while, for the same reasons as every other refusal below.
        const wait = cooldownLeft(session, kind);
        if (wait > 0){
            if (boxCount(session, self.login, kind) > 0 && tellNow(session.userId, self.login))
                chatSay(session, `@${self.displayName} ${word}es are cooling down — try again in ${fmtWait(wait)}.`);
            return true;
        }
        const res = openMysteryBox(session, self.login, self.displayName, kind);
        if (res.ok || !res.message){
            // a blank message is the deliberate silence: the feature is off, or there was nothing to say
            if (res.message)
                emitTerminal(session.userId, `Chat (${self.login}): ${res.message}`, true);
            return true;
        }
        // a refusal is told to the person who asked — being ignored looks like the bot is broken. but only
        // once in a while per person: a modded account that answers every "!mb open" is a modded account
        // anyone can make flood chat, and twitch drops a bot's messages once it's over the rate limit.
        if (tellNow(session.userId, self.login))
            chatSay(session, res.message);
        return true;
    }
    if (action === "count"){
        // a mod may ask about somebody else; everyone else gets their own count however they type it. the
        // name is held to twitch's own login grammar because whatever comes back is SAID in chat, and
        // "!mb count <anything>" would otherwise be a way to make the bot repeat arbitrary text.
        const named = resolveTarget(session, parts[2]);
        const who = isMod && named ? named : self.login;
        const label = isMod && named ? (boxLedger(session, kind)[boxKey(named)] || {}).name || named : self.displayName;
        const n = boxCount(session, who, kind);
        // through the chat seam, which reports to the terminal when no bot account is connected — so this
        // answers in chat the moment one is, with no change here.
        // throttled per asker like every other reply: a modded account that answers every "!mb count" is one
        // a few viewers can push past its own rate limit, at which point twitch drops the messages that
        // matter (a prize landing, a ray gun hit) along with the spam.
        if (tellNow(session.userId, self.login))
            chatSay(session, `@${label} has ${n} ${boxesWord(kind, n)}.`);
        return true;
    }
    if (!isMod)
        return true; // consumed: a non-mod typing "!mb give" gets silence, not a passthrough to the parser
    const known = MB_ACTIONS.includes(action) ? action : "count";
    if (!may(mbPermission(known)))
        return true; // consumed too: a mod kept off "give" mustn't fall through to the canonical parser
    const res = runMysteryBoxCommand(session, {
        action: known,
        name: (parts[2] || "").replace(/^@/, ""),
        count: Number(parts[3]) || 1,
        kind,
    }, self);
    if (res.message)
        emitTerminal(session.userId, `Chat (${self.login}): ${res.message}`, res.ok);
    return true;
}
