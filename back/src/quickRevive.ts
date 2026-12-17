// quick revive: a timed challenge the operator starts by hand from the mystery box tab. chat is given so many
// seconds to put up so many SUB POINTS, and the /mysterybox browser source shows the clock running down and
// the points climbing. hit the goal and the win sound plays and the win message goes up; run out of time and
// the fail sound and message do instead. nothing else happens — it's a moment on stream, not a prize.
//
// sub points are weighted the way twitch weights them for the sub-count sources (and the way the /subcount
// "subpoints" number reads): a tier 1 or prime sub is 1, tier 2 is 2, tier 3 is 6. a gift bomb of five tier
// 1s is 5. a youtube or kick membership has no tiers to weigh, so it's 1 each.
//
// LIVE STATE ONLY. the settings (how long, how many, which sounds) ride the mystery box config blob, so they
// persist with it; the run itself never does — a process that dies mid-challenge comes back idle, like a
// firesale or a spin does. there is no wallet here and nothing owed, so there's nothing to lose by that.
//
// one at a time, and never on top of a box: the source is one frame, and a reel spinning behind a countdown
// would be two things shouting at once. mysterybox.ts refuses "!mb open" while this runs for the same reason.
//
// THE SAME MACHINERY RUNS THE CHANT PRIZE. "say movies 20 times in 60 seconds for +5 minutes" is the same
// thing with a different counter: a clock, a goal, a number climbing toward it, a win and a fail. so a run
// is a CHALLENGE with a spec — what's being counted, what the words on screen are, what winning pays — and
// the quick revive is one spec (built from the tab's settings) while a chant prize is another (built from the
// prize that landed). the source draws both the same way and the tab watches both the same way.
//
// INFECTION is the third kind: one person is patient zero, anyone infected spreads it by @-ing somebody, and
// when the clock runs out everyone carrying it is timed out. no goal, no win or lose — the counter is how
// many are infected, and the end is the end.
//
// a chant prize is ROUNDS of that, warioware-style: it carries a list of chants, each round draws one at
// random, clearing it starts the next straight away with a fresh clock, and only the last one pays. failing
// any round fails the lot.
//
// DROPS (drops.ts) run on this too, and bring four more counters: COUNT (chat counts from one number to another,
// one number per line), SCRAMBLE (first to type the unscrambled word gets it), SECRET (a hint goes up, first
// to type the phrase it points at gets it) and GUESS (a number is picked between two others, first to say it
// gets it — with `narrow` on, every miss shrinks the range on screen). a drop is a challenge with a
// reward on the end, and the reward is paid through the onWin hook startChallenge takes — this file never has
// to know what a drop is worth.
//
// FOUR MORE PRIZES are played by @-ing people, like the infection:
//   HOT POTATO — the opener holds it, and the holder passes it on by @-ing somebody. every pass puts so many
//     seconds on the donation timer; whoever is holding it when the clock runs out is timed out.
//   CUP AND BALL — the opener is "it". @-ing whoever is it STEALS it: the pinger becomes it. whoever is it
//     when the clock runs out wins so many boxes (paid through the onWin hook, like a drop's reward).
//   VOTE 'EM OUT — chat @s people for the length of the clock; the most-@'d (by how many different people
//     @'d them) are timed out at the end.
//   WEENIE HUNT — a phrase goes up on screen; if NOBODY says it before the clock runs out, chat gets the
//     time. the first person to say it loses it for everybody.
//
// ROLL CALL is a prize: for so many minutes the bot calls on one chatter at a time (anyone who has spoken in
// the last ten minutes), and that person has so many seconds to say the phrase. answer or not, the next one is
// called. when the clock runs out, every answer is worth so many seconds on the timer. nobody is called twice
// until everyone who's around has had a turn, so a small chat still has a game and a big one spreads it out.

import { TimerUserSession, TimerEvent } from "./types";
import { readAnswer } from "./algebra";
import { emitQuickRevive, emitTerminal, reportError } from "./bus";
import { chatAnnounce, chatSay, chatTimeoutMany, canTimeout, activeChatters, chatterName, chatters, ACTIVE_WINDOW_MS } from "./chat";
import { addToEndTime } from "./timer";

const MAX_PATH = 300;
const MAX_TEXT = 80;

export const DEFAULT_QUICK_REVIVE = {
    // how long chat gets, in seconds
    seconds: 60,
    // how many sub points they have to put up in that time
    points: 10,
    // the heading on stream while it runs
    title: "QUICK REVIVE",
    // a file in public/media, looped for as long as the clock is running. stops the moment it's decided.
    music: "",
    musicVolume: 0.6,
    // one-shots and the words that go up with them
    winSound: "",
    winVolume: 1,
    winText: "REVIVED!",
    failSound: "",
    failVolume: 1,
    failText: "YOU DIED",
    // how long the result stays on screen before the source goes back to drawing nothing
    holdSec: 8,
    // call the start and the result out in chat, as highlighted twitch announcements (through the bot
    // account, or to the terminal without one). if twitch won't take an announcement from this bot — missing
    // permission, not a mod — chat.ts sends the same line as a plain message instead.
    announce: true,
};

function str(v: any, max: number): string {
    return typeof v === "string" ? v.slice(0, max) : "";
}

function numIn(v: any, min: number, max: number, fallback: number): number {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
}

function vol(v: any, fallback: number): number {
    return Math.min(1, Math.max(0, Number.isFinite(Number(v)) ? Number(v) : fallback));
}

export function normalizeQuickRevive(raw: any): any {
    const d = DEFAULT_QUICK_REVIVE;
    const r = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    return {
        seconds: numIn(r.seconds, 5, 3600, d.seconds),
        points: numIn(r.points, 1, 100000, d.points),
        title: str(r.title, MAX_TEXT).trim() || d.title,
        music: str(r.music, MAX_PATH),
        musicVolume: vol(r.musicVolume, d.musicVolume),
        winSound: str(r.winSound, MAX_PATH),
        winVolume: vol(r.winVolume, d.winVolume),
        winText: str(r.winText, MAX_TEXT).trim() || d.winText,
        failSound: str(r.failSound, MAX_PATH),
        failVolume: vol(r.failVolume, d.failVolume),
        failText: str(r.failText, MAX_TEXT).trim() || d.failText,
        holdSec: numIn(r.holdSec, 1, 60, d.holdSec),
        announce: r.announce === undefined ? d.announce : !!r.announce,
    };
}

// the settings live inside the mystery box blob (mysterybox.ts normalizes them in with the rest), so this
// only ever reads; it never has to create the parent.
export function qrSettings(session: TimerUserSession): any {
    const mb = session.mysteryBoxSettings;
    return (mb && mb.quickRevive) || normalizeQuickRevive(null);
}

// ---------------------------------------------------------------------------
// what a sub is worth
// ---------------------------------------------------------------------------

// twitch's own weighting, the one its sub-points figure uses. anything that isn't a sub or a membership is
// worth nothing here — bits and donations are somebody else's game.
export function subPointsFor(event: TimerEvent): number {
    const count = Math.max(1, Math.trunc(Number(event.count) || 1));
    if (event.platform === "twitch" && event.kind === "sub"){
        const tier = Math.trunc(Number(event.tier) || 1);
        const each = tier >= 3 ? 6 : tier === 2 ? 2 : 1;
        return each * count;
    }
    if ((event.platform === "youtube" || event.platform === "kick") && event.kind === "member")
        return count;
    return 0;
}

// ---------------------------------------------------------------------------
// the run
// ---------------------------------------------------------------------------

// everything a run needs to know about itself, fixed at the start. it's copied onto the live state rather
// than read back from the settings while it runs, so retuning the tab mid-run can't move the goalposts.
export interface ChallengeSpec {
    // what's being counted: sub points (the quick revive) or chat lines saying a phrase (the chant prize)
    kind: "subpoints" | "chant" | "infection" | "count" | "scramble" | "secret" | "guess" | "rollcall" | "potato" | "cup" | "vote" | "voteup" | "weenie" | "shell" | "algebra" | "beatemup" | "bff" | "monkey"
    title: string
    // an instruction line under the title, for a run whose title alone doesn't say what to do
    subtitle: string
    // the counter's label on screen, e.g. "SUB POINTS" / "TIMES SAID"
    unit: string
    seconds: number
    goal: number
    music: string
    musicVolume: number
    winSound: string
    winVolume: number
    winText: string
    failSound: string
    failVolume: number
    failText: string
    holdSec: number
    announce: boolean
    // chant only: what chat has to say THIS ROUND (drawn from `chants`), and what clearing every round buys
    // (seconds on the timer). `seconds` and `goal` above are this round's too.
    phrase: string
    rewardSeconds: number
    // chant only: the lines have to be CONSECUTIVE — any line that doesn't say the phrase puts the count
    // back to zero. off = every line that says it counts, whatever comes between.
    streak: boolean
    // chant only: how many rounds have to be cleared, and the pool each round is drawn from
    rounds: number
    chants: Chant[]
    // infection only: who starts it, and how long everyone carrying it is timed out for at the end
    patientZero: string
    patientZeroName: string
    timeoutSeconds: number
    // how the reward shows up in the timer log
    label: string
    // count only: where chat starts and where it has to get to (either direction), and whether a wrong
    // number sends it back to the start
    countFrom?: number
    countTo?: number
    resetOnMistake?: boolean
    // scramble and secret only: the words as they have to be typed. `phrase` carries what's shown instead —
    // the letters shuffled for a scramble, the hint for a secret.
    answer?: string
    // secret only: a picture hint, put up instead of the words when the drawn hint is an image (`phrase` is
    // blank then). a file in public/prizes or a full url.
    hintImage?: string
    // guess only: the range chat is told (both ends count), the number picked inside it, and whether a miss
    // closes the range in on it — "higher" or "lower", shown on the source
    guessLow?: number
    guessHigh?: number
    guessNumber?: number
    narrow?: boolean
    // a drop's extras: the reward's art over the title, the heading above it, the sting as it appears, and
    // the reward's name for chat. blank on everything that isn't a drop.
    image?: string
    kicker?: string
    startSound?: string
    startVolume?: number
    dropName?: string
    // roll call only: the phrases one is drawn from per call (`phrase` is the one up now), and how long each
    // person called gets to say it. `rewardSeconds` is what ONE answer is worth.
    phrases?: string[]
    answerSeconds?: number
    // chant only: count PEOPLE rather than lines — each chatter counts once per round however often they say it
    unique?: boolean
    // vote only: how many of the most-@'d are timed out
    topCount?: number
    // shell only: how many shells there are (1 to this), and which one hides the prize (`guessNumber`). the
    // player is `patientZero`; blank (a rehearsal with nobody around) lets anybody pick.
    shells?: number
    // …and the art each shell is drawn as (blank = plain shells)
    shellImage?: string
    // cup, voteup and shell: how many boxes the winner gets (whoever is "it" at the end / the most-voted)
    prizeBoxes?: number
    // …and which kind of box that is. absent = mystery, which is all they paid before wonder boxes could be won
    prizeBoxKind?: "mystery" | "wonder" | "michelin"
    // cup, voteup, shell and algebra: a giveaway the winner also wins (blank = none), logged for the client to
    // ship by the hook that pays them
    prizeGiveaway?: string
    // infection only: infecting MORE than infectGoal people earns the spreader infectBoxes (0 = off), and a gun
    // shot landing on somebody infected earns the shooter shotBoxes (0 = off). paid in prizeBoxKind boxes.
    infectGoal?: number
    infectBoxes?: number
    shotBoxes?: number
    // a one-shot the source plays every time the count goes up (a pass, an answer, an infection, a hit…).
    // blank = silent, as every game was before it could be set.
    countSound?: string
    countVolume?: number
    // a rehearsal from the dashboard: plays for real, but credits nobody with currency
    test?: boolean
}

// paying somebody boxes lives in mysterybox.ts, which imports this file — so it hands its payer in at load
// rather than this file importing it back
type BoxPayer = (session: TimerUserSession, kind: "mystery" | "wonder" | "michelin", login: string, name: string, n: number, why: string) => void;
let payBoxes: BoxPayer | undefined;
export function setBoxPayer(fn: BoxPayer){
    payBoxes = fn;
}
function pay(session: TimerUserSession, spec: ChallengeSpec, login: string, name: string, n: number, why: string){
    if (!(n > 0) || !login)
        return;
    if (spec.test){
        emitTerminal(session.userId, `${spec.title} — ${name} would earn ${prizeBoxesText(spec, n)} (${why}), but a test pays nobody.`);
        return;
    }
    if (!payBoxes){
        emitTerminal(session.userId, `${spec.title} — couldn't pay ${name} (${why}): nothing to pay boxes with.`);
        return;
    }
    payBoxes(session, spec.prizeBoxKind === "wonder" || spec.prizeBoxKind === "michelin" ? spec.prizeBoxKind : "mystery", login, name, n, why);
}

// one thing chat can be asked to say: the phrase, how many lines have to say it, and how long they get
export interface Chant {
    phrase: string
    times: number
    seconds: number
}

// phase timers per user, off the session for the usual reason: a Timeout is not state anyone should serialize
// or sync, and ending a run must never leave one behind.
// `onWin` is the reward a drop pays, held here with the run's nonce so it can only ever pay the run it came with.
const timers: { [userId: number]: { end?: any, done?: any, spread?: any, call?: any, onWin?: { nonce: number, fn: (login: string, name: string) => void } } } = {};

function slots(userId: number){
    return timers[userId] || (timers[userId] = {});
}

export function getQuickRevive(session: TimerUserSession): any {
    if (!session.quickRevive || typeof session.quickRevive !== "object")
        session.quickRevive = { nonce: 0, phase: "idle", startedAt: 0, endsAt: 0, goal: 0, points: 0, resultAt: 0, resetAt: 0, round: 0, roundAt: 0, lastChant: -1, spec: null, infected: {}, names: [], pendingNames: [], next: 0, lastBy: "", lastByName: "", lastCounter: "", counters: [], called: "", calledName: "", callEndsAt: 0, callAt: 0, turns: {}, low: 0, high: 0, lastGuess: null, lastGuessBy: "", guessAt: 0, guesses: 0, holder: "", holderName: "", holderAt: 0, passedBy: "", votes: {}, sayers: {} };
    return session.quickRevive;
}

// is a challenge on screen right now? this is what mysterybox.ts checks before letting a box open.
export function isReviving(session: TimerUserSession): boolean {
    return getQuickRevive(session).phase !== "idle";
}

// the quick revive as a spec, straight off the tab's settings
function quickReviveSpec(session: TimerUserSession): ChallengeSpec {
    const cfg = qrSettings(session);
    return {
        kind: "subpoints",
        title: cfg.title,
        subtitle: "",
        unit: "SUB POINTS",
        seconds: cfg.seconds,
        goal: cfg.points,
        music: cfg.music,
        musicVolume: cfg.musicVolume,
        winSound: cfg.winSound,
        winVolume: cfg.winVolume,
        winText: cfg.winText,
        failSound: cfg.failSound,
        failVolume: cfg.failVolume,
        failText: cfg.failText,
        holdSec: cfg.holdSec,
        announce: cfg.announce,
        phrase: "",
        rewardSeconds: 0,
        streak: false,
        rounds: 1,
        chants: [],
        patientZero: "",
        patientZeroName: "",
        timeoutSeconds: 0,
        label: "quick revive",
    };
}

// "5 minutes" / "90 seconds", for the words on screen and in chat
export function sayTime(seconds: number): string {
    const s = Math.max(0, Math.round(seconds));
    if (s >= 60 && s % 60 === 0)
        return `${s / 60} minute${s === 60 ? "" : "s"}`;
    return `${s} second${s === 1 ? "" : "s"}`;
}

// the instruction line for a chant round, rebuilt each time because the round changes what it says
function chantSubtitle(spec: ChallengeSpec): string {
    return (spec.unique
        ? `${spec.goal} ${spec.goal === 1 ? "PERSON" : "PEOPLE"} SAY "${String(spec.phrase).toUpperCase()}"${spec.streak ? " IN A ROW" : ""}`
        : `SAY "${String(spec.phrase).toUpperCase()}" ${spec.goal} TIME${spec.goal === 1 ? "" : "S"}${spec.streak ? " IN A ROW" : ""}`)
        + (spec.rewardSeconds > 0 && spec.rounds <= 1 ? ` FOR +${sayTime(spec.rewardSeconds).toUpperCase()}` : "");
}

// a game's box prize in words: "3 mystery boxes", "1 wonder box"
function prizeBoxesText(spec: ChallengeSpec, n = Number(spec.prizeBoxes) || 0): string {
    return `${n} ${spec.prizeBoxKind === "wonder" ? "wonder" : spec.prizeBoxKind === "michelin" ? "Michelin" : "mystery"} box${n === 1 ? "" : "es"}`;
}

// what a one-winner game (cup, shell, vote 'em up) is worth, in words: its boxes, its giveaway, or both —
// "3 mystery boxes", "a Signed Hoodie", "2 wonder boxes and a Signed Hoodie"
function gamePrizeText(spec: ChallengeSpec): string {
    const boxes = Number(spec.prizeBoxes) || 0;
    const parts: string[] = [];
    if (boxes > 0)
        parts.push(prizeBoxesText(spec, boxes));
    if (spec.prizeGiveaway)
        parts.push(spec.prizeGiveaway);
    return parts.join(" and ") || "nothing";
}

// what the source puts under the title, per counter
function subtitleFor(spec: ChallengeSpec): string {
    if (spec.kind === "chant")
        return chantSubtitle(spec);
    if (spec.kind === "count")
        return `COUNT FROM ${spec.countFrom} TO ${spec.countTo}${spec.resetOnMistake ? " — A WRONG NUMBER STARTS IT OVER" : ""}`;
    if (spec.kind === "scramble")
        return "UNSCRAMBLE IT!";
    if (spec.kind === "secret")
        return "GUESS THE SECRET PHRASE!";
    if (spec.kind === "guess")
        return `GUESS THE NUMBER FROM ${spec.guessLow} TO ${spec.guessHigh}!`;
    if (spec.kind === "rollcall")
        return `ANSWER WHEN YOU'RE CALLED — +${sayTime(spec.rewardSeconds).toUpperCase()} EACH`;
    if (spec.kind === "potato")
        // the stakes go on screen for as long as it runs: the potato is only frightening if chat can see what
        // holding it at the end costs
        return `@ SOMEONE TO PASS IT${spec.rewardSeconds > 0 ? ` — +${sayTime(spec.rewardSeconds).toUpperCase()} PER PASS` : ""} — HOLDER GETS TIMED OUT FOR ${sayTime(spec.timeoutSeconds).toUpperCase()}`;
    if (spec.kind === "cup")
        return `@ WHOEVER IS IT TO STEAL IT — ${gamePrizeText(spec).toUpperCase()} AT THE END`;
    if (spec.kind === "vote")
        return `@ SOMEONE TO VOTE — THE TOP ${spec.topCount} GET TIMED OUT`;
    if (spec.kind === "algebra")
        return `SOLVE FOR X — FIRST RIGHT ANSWER WINS ${algebraPrize(spec).toUpperCase()}`;
    if (spec.kind === "shell")
        return `${spec.patientZeroName ? `@${String(spec.patientZeroName).toUpperCase()}: ` : ""}PICK A SHELL — TYPE 1 TO ${spec.shells}`;
    if (spec.kind === "voteup")
        return `@ SOMEONE TO VOTE THEM UP — THE WINNER GETS ${gamePrizeText(spec).toUpperCase()}`;
    if (spec.kind === "beatemup")
        return `@${String(spec.patientZeroName || spec.patientZero || "THEM").toUpperCase()} TO HIT THEM — +${sayTime(spec.timeoutSeconds).toUpperCase()} TIMEOUT PER HIT${spec.rewardSeconds > 0 ? `, +${sayTime(spec.rewardSeconds).toUpperCase()} ON THE TIMER` : ""} — ONE HIT EACH`;
    if (spec.kind === "monkey")
        return `TYPE MONKEY${spec.rewardSeconds > 0 ? ` FOR +${sayTime(spec.rewardSeconds).toUpperCase()}` : ""} — EVERYONE WHO DOES IS TIMED OUT ${sayTime(spec.timeoutSeconds).toUpperCase()} WHEN IT BLOWS`;
    if (spec.kind === "bff")
        return `@ SOMEONE — IF THEY @ YOU BACK YOU'RE BFFS${spec.rewardSeconds > 0 ? ` — +${sayTime(spec.rewardSeconds).toUpperCase()} PER PAIR` : ""}`;
    if (spec.kind === "weenie")
        return `NOBODY SAY IT${spec.rewardSeconds > 0 ? ` FOR +${sayTime(spec.rewardSeconds).toUpperCase()}` : ""}`;
    return spec.subtitle;
}

export function quickReviveView(session: TimerUserSession): any {
    const qr = getQuickRevive(session);
    // idle carries the quick revive's own words, so a source has sensible defaults to hand before anything runs
    const spec: ChallengeSpec = qr.spec || quickReviveSpec(session);
    return {
        // warioware-style rounds: which one this is, of how many, and when it began (the source pops the new
        // instruction in on that). a single-round challenge reports 1 of 1 and the source shows no counter.
        round: qr.round || 0,
        rounds: spec.rounds || 1,
        roundAt: qr.roundAt || 0,
        active: qr.phase !== "idle",
        nonce: qr.nonce,
        // running -> won | lost -> idle
        phase: qr.phase,
        kind: spec.kind,
        startedAt: qr.startedAt,
        endsAt: qr.endsAt,
        goal: qr.goal,
        points: qr.points,
        // when it was decided, so a source that connects while the result is already up doesn't replay the
        // sound — the same guard the reel puts on its prize sound
        resultAt: qr.resultAt,
        // when a streak was last broken, so the source can flinch the count as it drops to zero
        resetAt: qr.resetAt || 0,
        title: spec.title,
        subtitle: subtitleFor(spec),
        // count: the number chat has to say next. scramble: the letters to unscramble. secret: the hint. the
        // answer never leaves the server until it's been got or the clock has run out.
        next: spec.kind === "count" ? qr.next : 0,
        scrambled: spec.kind === "scramble" ? spec.phrase : "",
        hint: spec.kind === "secret" ? spec.phrase : "",
        hintImage: spec.kind === "secret" ? spec.hintImage || "" : "",
        answer: (spec.kind === "scramble" || spec.kind === "secret") && qr.phase !== "running" ? spec.answer || ""
            : spec.kind === "guess" && qr.phase !== "running" ? String(spec.guessNumber) : "",
        // guess: where the number can still be (the whole range, unless misses have closed it in), the last
        // miss and which way it was off, and how many tries chat has had. the number itself waits like an answer.
        low: spec.kind === "guess" ? qr.low : 0,
        high: spec.kind === "guess" ? qr.high : 0,
        lastGuess: spec.kind === "guess" ? qr.lastGuess : null,
        lastGuessBy: spec.kind === "guess" ? qr.lastGuessBy || "" : "",
        lastGuessWay: spec.kind === "guess" && qr.lastGuess !== null ? (qr.lastGuess < Number(spec.guessNumber) ? "higher" : "lower") : "",
        guessAt: spec.kind === "guess" ? qr.guessAt || 0 : 0,
        guesses: spec.kind === "guess" ? qr.guesses || 0 : 0,
        // whoever finished it — the solver of a scramble, the last number of a count
        winner: qr.phase === "won" ? qr.lastByName || qr.lastBy || "" : "",
        // a count that made it: everyone who said one of its numbers, in the order they first did
        counters: spec.kind === "count" && qr.phase === "won" && Array.isArray(qr.counters) ? qr.counters.slice(0, 40) : [],
        // roll call: who's up, what they have to say, when their turn runs out, and what each answer is worth.
        // `names` (below) is everyone who has answered, newest last.
        called: spec.kind === "rollcall" ? qr.calledName || qr.called || "" : "",
        callAt: spec.kind === "rollcall" ? qr.callAt || 0 : 0,
        callEndsAt: spec.kind === "rollcall" ? qr.callEndsAt || 0 : 0,
        phrase: spec.kind === "rollcall" || spec.kind === "weenie" ? spec.phrase : "",
        rewardSeconds: spec.kind === "rollcall" || spec.kind === "potato" || spec.kind === "beatemup" || spec.kind === "bff" || spec.kind === "monkey" ? spec.rewardSeconds : 0,
        // bffs: every pair made, newest last ("A & B")
        pairs: spec.kind === "bff" && Array.isArray(qr.counters) ? qr.counters.slice(-12) : [],
        // beat 'em up: what each hit adds to the timeout
        timeoutSeconds: spec.kind === "beatemup" || spec.kind === "monkey" ? spec.timeoutSeconds : 0,
        // hot potato / cup and ball: who has it now, and when they got it (the source pops the name on that)
        holder: spec.kind === "potato" || spec.kind === "cup" || spec.kind === "beatemup" ? qr.holderName || qr.holder || "" : "",
        holderAt: spec.kind === "potato" || spec.kind === "cup" || spec.kind === "beatemup" ? qr.holderAt || 0 : 0,
        // vote: the standings, most votes first, and how many of them go
        board: spec.kind === "vote" || spec.kind === "voteup" ? voteBoard(qr).slice(0, 10).map((v) => ({ name: v.name, votes: v.votes })) : [],
        topCount: spec.kind === "vote" ? spec.topCount || 1 : spec.kind === "voteup" ? 1 : 0,
        // weenie hunt: whoever said it (when somebody did)
        saidBy: spec.kind === "weenie" && qr.phase === "lost" ? qr.lastByName || qr.lastBy || "" : "",
        // shell game: how many shells, who's picking, what they picked, and — once it's decided — where the
        // prize was. the answer stays on the server until then, like every other answer.
        shells: spec.kind === "shell" ? spec.shells || 3 : 0,
        shellImage: spec.kind === "shell" ? spec.shellImage || "" : "",
        shellPlayer: spec.kind === "shell" ? spec.patientZeroName || spec.patientZero || "" : "",
        shellPick: spec.kind === "shell" ? qr.shellPick || 0 : 0,
        // solve for x: the equation, how many wrong answers chat has had, and — once it's over — x
        equation: spec.kind === "algebra" ? spec.phrase : "",
        wrongAnswers: spec.kind === "algebra" ? qr.guesses || 0 : 0,
        xAnswer: spec.kind === "algebra" && qr.phase !== "running" ? String(spec.guessNumber) : "",
        shellPickedBy: spec.kind === "shell" && qr.shellPick ? qr.lastByName || qr.lastBy || "" : "",
        shellAnswer: spec.kind === "shell" && qr.phase !== "running" ? Number(spec.guessNumber) || 0 : 0,
        image: spec.image || "",
        kicker: spec.kicker || "",
        startSound: spec.startSound || "",
        startVolume: Number.isFinite(Number(spec.startVolume)) ? Number(spec.startVolume) : 1,
        // infection: the most recently infected, newest last, for the source to show scrolling in
        names: Array.isArray(qr.names) ? qr.names.slice(-8) : [],
        unit: spec.kind === "count" && qr.phase !== "running" ? "COUNTED" : spec.unit,
        music: spec.music,
        musicVolume: spec.musicVolume,
        countSound: spec.countSound || "",
        countVolume: Number.isFinite(Number(spec.countVolume)) ? Number(spec.countVolume) : 1,
        winSound: spec.winSound,
        winVolume: spec.winVolume,
        winText: spec.winText,
        failSound: spec.failSound,
        failVolume: spec.failVolume,
        failText: spec.failText,
        holdSec: spec.holdSec,
    };
}

export function pushQuickRevive(session: TimerUserSession){
    emitQuickRevive(session.userId, quickReviveView(session));
}

// start the clock on a spec. `fromPrize` is a challenge a landing prize started: that one is allowed to begin
// while the reel is still showing the prize (the source draws it over the top), where a hand-started one is
// refused until the box on screen has finished.
// `onWin` pays out when it's won (a drop's reward), handed whoever finished it — "" when nobody in chat did.
export function startChallenge(session: TimerUserSession, spec: ChallengeSpec, fromPrize = false,
    onWin?: (login: string, name: string) => void): { ok: boolean, message: string } {
    if (isReviving(session))
        return { ok: false, message: "A challenge is already running." };
    const mb = session.mysterybox;
    if (!fromPrize && mb && mb.phase && mb.phase !== "idle")
        return { ok: false, message: "A mystery box is being opened — wait for it to land." };
    if (spec.kind === "chant" && !spec.chants.length)
        return { ok: false, message: "That chant has nothing for chat to say — add a chant to it." };
    if (spec.kind === "infection" && !spec.patientZero)
        return { ok: false, message: "Nobody to be patient zero — nobody has said anything in chat lately." };
    if (spec.kind === "scramble" && !spec.answer)
        return { ok: false, message: "That scramble has no word to unscramble." };
    if (spec.kind === "secret" && !spec.answer)
        return { ok: false, message: "That secret phrase has no phrase to guess." };
    if (spec.kind === "guess" && !Number.isFinite(Number(spec.guessNumber)))
        return { ok: false, message: "That number guess has no number to guess." };
    if (spec.kind === "rollcall" && !(spec.phrases && spec.phrases.length))
        return { ok: false, message: "That roll call has no phrase to answer with — give it one." };
    if ((spec.kind === "potato" || spec.kind === "cup" || spec.kind === "beatemup") && !spec.patientZero)
        return { ok: false, message: "Nobody to start it — nobody has said anything in chat lately." };
    if (spec.kind === "weenie" && !(spec.phrases && spec.phrases.length))
        return { ok: false, message: "That weenie hunt has no phrase — give it one." };
    const qr = getQuickRevive(session);
    const now = Date.now();
    qr.nonce = (qr.nonce || 0) + 1;
    qr.phase = "running";
    qr.spec = spec;
    qr.startedAt = now;
    qr.endsAt = now + spec.seconds * 1000;
    qr.goal = spec.goal;
    qr.points = 0;
    qr.resultAt = 0;
    qr.resetAt = 0;
    qr.round = 1;
    qr.roundAt = now;
    qr.lastChant = -1;
    qr.infected = {};
    qr.names = [];
    qr.pendingNames = [];
    qr.next = 0;
    qr.lastBy = "";
    qr.lastByName = "";
    qr.lastCounter = "";
    qr.counters = [];
    qr.called = "";
    qr.calledName = "";
    qr.callEndsAt = 0;
    qr.callAt = 0;
    qr.turns = {};
    qr.low = 0;
    qr.high = 0;
    qr.lastGuess = null;
    qr.lastGuessBy = "";
    qr.guessAt = 0;
    qr.guesses = 0;
    qr.holder = "";
    qr.holderName = "";
    qr.holderAt = 0;
    qr.passedBy = "";
    qr.votes = {};
    qr.sayers = {};
    qr.shellPick = 0;
    const t = slots(session.userId);
    clearTimeout(t.done);
    clearTimeout(t.spread);
    clearTimeout(t.call);
    t.call = undefined;
    t.onWin = onWin ? { nonce: qr.nonce, fn: onWin } : undefined;
    if (spec.dropName)
        return startDrop(session, qr, spec);
    if (spec.kind === "infection"){
        // patient zero is the first case, so the count starts at one
        qr.infected[spec.patientZero] = spec.patientZeroName || spec.patientZero;
        qr.names = [spec.patientZeroName || spec.patientZero];
        qr.points = 1;
        armClock(session, spec.seconds);
        emitTerminal(session.userId, `${spec.title} — ${spec.patientZeroName || spec.patientZero} is patient zero. Spreads for ${spec.seconds}s; everyone infected is then timed out for ${sayTime(spec.timeoutSeconds)}.`, true);
        if (spec.announce)
            chatAnnounce(session, `${spec.title}! @${spec.patientZeroName || spec.patientZero} is PATIENT ZERO. Anyone infected can @ someone to infect them. When the clock runs out in ${spec.seconds} seconds, everyone infected gets timed out for ${sayTime(spec.timeoutSeconds)}!${(spec.infectBoxes || 0) > 0 ? ` Infect more than ${spec.infectGoal || 0} and win ${prizeBoxesText(spec, spec.infectBoxes)}.` : ""}${(spec.shotBoxes || 0) > 0 ? ` Shoot somebody infected and win ${prizeBoxesText(spec, spec.shotBoxes)}.` : ""}`, "orange");
        pushQuickRevive(session);
        return { ok: true, message: `${spec.title} started — ${spec.patientZeroName || spec.patientZero} is patient zero, ${spec.seconds}s to spread.` };
    }
    if (spec.kind === "potato" || spec.kind === "cup"){
        qr.goal = 0;
        qr.holder = spec.patientZero;
        qr.holderName = spec.patientZeroName || spec.patientZero;
        qr.holderAt = now;
        qr.names = [qr.holderName];
        armClock(session, spec.seconds);
        const who = qr.holderName;
        if (spec.kind === "potato"){
            emitTerminal(session.userId, `${spec.title} — ${who} has it. ${spec.seconds}s on the clock; +${spec.rewardSeconds}s per pass; whoever holds it at the end is timed out for ${sayTime(spec.timeoutSeconds)}.`, true);
            if (spec.announce)
                chatAnnounce(session, `${spec.title}! @${who} is holding it — @ somebody to pass it on.${spec.rewardSeconds > 0 ? ` Every pass puts ${sayTime(spec.rewardSeconds)} on the timer.` : ""} Whoever's holding it when the ${spec.seconds} seconds run out gets timed out for ${sayTime(spec.timeoutSeconds)}!`, "orange");
        } else {
            emitTerminal(session.userId, `${spec.title} — ${who} is it. ${spec.seconds}s on the clock; whoever is it at the end wins ${gamePrizeText(spec)}${spec.test ? " (test: nobody is paid)" : ""}.`, true);
            if (spec.announce)
                chatAnnounce(session, `${spec.title}! @${who} is IT. @ whoever is it to steal it — whoever is it when the ${spec.seconds} seconds run out wins ${gamePrizeText(spec)}!`, "purple");
        }
        pushQuickRevive(session);
        return { ok: true, message: `${spec.title} started — ${who} ${spec.kind === "potato" ? "has it" : "is it"}, ${spec.seconds}s.` };
    }
    if (spec.kind === "beatemup"){
        // the opener is the one being hit: `holder` is them for the source, `names` the hitters, newest last
        qr.goal = 0;
        qr.holder = spec.patientZero;
        qr.holderName = spec.patientZeroName || spec.patientZero;
        qr.holderAt = now;
        armClock(session, spec.seconds);
        const who = qr.holderName;
        emitTerminal(session.userId, `${spec.title} — beating up ${who} for ${spec.seconds}s; +${sayTime(spec.timeoutSeconds)} timeout and +${sayTime(spec.rewardSeconds)} on the timer per hit${spec.test ? " (test: nobody is timed out)" : ""}.`, true);
        if (spec.announce)
            chatAnnounce(session, `${spec.title}! @ @${who} to land a hit — every hit adds ${sayTime(spec.timeoutSeconds)} to their timeout${spec.rewardSeconds > 0 ? ` and puts ${sayTime(spec.rewardSeconds)} on the timer` : ""}. One hit each, ${spec.seconds} seconds!`, "orange");
        pushQuickRevive(session);
        return { ok: true, message: `${spec.title} started — beating up ${who}, ${spec.seconds}s.` };
    }
    if (spec.kind === "monkey"){
        // `votes` is who has said it (once each); `names` them, newest last. whoever set it off is `patientZero`.
        qr.goal = 0;
        armClock(session, spec.seconds);
        const by = spec.patientZeroName || spec.patientZero;
        emitTerminal(session.userId, `${spec.title} — ${by ? `${by} set it off; ` : ""}${spec.seconds}s; +${sayTime(spec.rewardSeconds)} per person who types MONKEY, each timed out ${sayTime(spec.timeoutSeconds)} when it blows.`, true);
        if (spec.announce)
            chatAnnounce(session, `${by ? `@${by} threw a ` : ""}${spec.title}! Type MONKEY to put ${sayTime(spec.rewardSeconds)} on the timer — but everyone who does gets timed out for ${sayTime(spec.timeoutSeconds)} when it blows in ${spec.seconds} seconds!`, "orange");
        pushQuickRevive(session);
        return { ok: true, message: `${spec.title} started — ${spec.seconds}s.` };
    }
    if (spec.kind === "bff"){
        // `votes` is who has @'d whom (their latest ask), `turns` who is already in a pair, `counters` the pairs
        qr.goal = 0;
        armClock(session, spec.seconds);
        emitTerminal(session.userId, `${spec.title} — ${spec.seconds}s to pair up; +${sayTime(spec.rewardSeconds)} on the timer per pair.`, true);
        if (spec.announce)
            chatAnnounce(session, `${spec.title}! @ somebody — if they @ you back, you're BFFs${spec.rewardSeconds > 0 ? ` and ${sayTime(spec.rewardSeconds)} goes on the timer` : ""}. One BFF each, ${spec.seconds} seconds!`, "purple");
        pushQuickRevive(session);
        return { ok: true, message: `${spec.title} started — ${spec.seconds}s.` };
    }
    if (spec.kind === "vote"){
        qr.goal = 0;
        armClock(session, spec.seconds);
        emitTerminal(session.userId, `${spec.title} — ${spec.seconds}s of voting; the top ${spec.topCount} are timed out for ${sayTime(spec.timeoutSeconds)}.`, true);
        if (spec.announce)
            chatAnnounce(session, `${spec.title}! For the next ${spec.seconds} seconds, @ who you want gone. The ${spec.topCount === 1 ? "most-voted person gets" : `top ${spec.topCount} get`} timed out for ${sayTime(spec.timeoutSeconds)}! One vote per person per name.`, "orange");
        pushQuickRevive(session);
        return { ok: true, message: `${spec.title} started — ${spec.seconds}s, top ${spec.topCount} go.` };
    }
    if (spec.kind === "algebra"){
        qr.goal = 1;
        armClock(session, spec.seconds);
        const prize = algebraPrize(spec);
        emitTerminal(session.userId, `${spec.title} — ${spec.phrase}  (x = ${spec.guessNumber}). ${spec.seconds}s.`, true);
        if (spec.announce)
            chatAnnounce(session, `${spec.title}! Solve for x: ${spec.phrase} — first to type x wins ${prize}. ${spec.seconds} seconds!`, "blue");
        pushQuickRevive(session);
        return { ok: true, message: `${spec.title} started — x = ${spec.guessNumber}, ${spec.seconds}s.` };
    }
    if (spec.kind === "shell"){
        qr.goal = 1;
        armClock(session, spec.seconds);
        const who = spec.patientZeroName || spec.patientZero;
        const prize = gamePrizeText(spec);
        emitTerminal(session.userId, `${spec.title} — ${who || "anybody (test)"} picks a shell, 1 to ${spec.shells}; the prize is under #${spec.guessNumber}. ${spec.seconds}s.`, true);
        if (spec.announce)
            chatAnnounce(session, `${spec.title}! ${who ? `@${who}` : "Somebody"}, the prize is under one of ${spec.shells} shells — type a number from 1 to ${spec.shells} to pick one! Find it and win ${prize}. You have ${spec.seconds} seconds.`, "purple");
        pushQuickRevive(session);
        return { ok: true, message: `${spec.title} started — ${who || "anybody"} picks 1 to ${spec.shells}, ${spec.seconds}s.` };
    }
    if (spec.kind === "voteup"){
        qr.goal = 0;
        armClock(session, spec.seconds);
        const boxes = gamePrizeText(spec);
        emitTerminal(session.userId, `${spec.title} — ${spec.seconds}s of voting; the most-voted wins ${boxes}.`, true);
        if (spec.announce)
            chatAnnounce(session, `${spec.title}! For the next ${spec.seconds} seconds, @ who you want to win. The most-voted person gets ${boxes}! One vote per person per name, and you can't vote for yourself.`, "green");
        pushQuickRevive(session);
        return { ok: true, message: `${spec.title} started — ${spec.seconds}s, the winner gets ${boxes}.` };
    }
    if (spec.kind === "weenie"){
        const pool = spec.phrases || [];
        spec.phrase = pool[Math.floor(Math.random() * pool.length)] || "";
        qr.goal = 0;
        armClock(session, spec.seconds);
        emitTerminal(session.userId, `${spec.title} — nobody can say "${spec.phrase}" for ${spec.seconds}s${spec.rewardSeconds > 0 ? `, for +${sayTime(spec.rewardSeconds)}` : ""}.`, true);
        if (spec.announce)
            chatAnnounce(session, `${spec.title}! Nobody say "${spec.phrase}" for the next ${spec.seconds} seconds${spec.rewardSeconds > 0 ? ` and ${sayTime(spec.rewardSeconds)} goes on the timer` : ""}. One slip and it's gone for everyone!`, "blue");
        pushQuickRevive(session);
        return { ok: true, message: `${spec.title} started — don't say "${spec.phrase}" for ${spec.seconds}s.` };
    }
    if (spec.kind === "rollcall"){
        qr.goal = 0;
        armClock(session, spec.seconds);
        emitTerminal(session.userId, `${spec.title} — ${sayTime(spec.seconds)} of roll call; ${spec.answerSeconds}s to answer each, +${sayTime(spec.rewardSeconds)} per answer.`, true);
        if (spec.announce)
            chatAnnounce(session, `${spec.title}! For the next ${sayTime(spec.seconds)} I'll call on chatters one at a time — when it's you, say the phrase within ${spec.answerSeconds} seconds. Every answer puts ${sayTime(spec.rewardSeconds)} on the timer!`, "blue");
        callNext(session, "");
        return { ok: true, message: `${spec.title} started — ${sayTime(spec.seconds)}, +${sayTime(spec.rewardSeconds)} per answer.` };
    }
    if (spec.kind === "chant"){
        dealChant(session, qr, spec);
        const rounds = spec.rounds > 1 ? ` (${spec.rounds} rounds)` : "";
        emitTerminal(session.userId, `${spec.title}${rounds} — round 1: chat has ${spec.seconds}s to say "${spec.phrase}" ${spec.goal} ${spec.unique ? "different people" : `time${spec.goal === 1 ? "" : "s"}`}${spec.rewardSeconds > 0 ? `; clear ${spec.rounds > 1 ? "them all" : "it"} for +${sayTime(spec.rewardSeconds)}` : ""}.`, true);
        if (spec.announce)
            chatAnnounce(session, `${spec.title}!${spec.rounds > 1 ? ` ${spec.rounds} rounds —` : ""} ${roundWords(spec)}${spec.rewardSeconds > 0 ? ` Clear ${spec.rounds > 1 ? "every round" : "it"} and ${sayTime(spec.rewardSeconds)} goes on the timer.` : ""} Go!`, "blue");
        return { ok: true, message: `${spec.title} started — ${spec.rounds} round${spec.rounds === 1 ? "" : "s"}, first up "${spec.phrase}" x${spec.goal} in ${spec.seconds}s.` };
    }
    const goalWords = `${spec.goal} ${spec.unit.toLowerCase()}`;
    armClock(session, spec.seconds);
    emitTerminal(session.userId, `QUICK REVIVE — chat has ${spec.seconds}s to put up ${goalWords}.`, true);
    if (spec.announce)
        chatAnnounce(session, `${spec.title}! Chat has ${spec.seconds} seconds to hit ${spec.goal} sub point${spec.goal === 1 ? "" : "s"} — Tier 1 = 1, Tier 2 = 2, Tier 3 = 6. Go!`, "blue");
    pushQuickRevive(session);
    return { ok: true, message: `${spec.title} started — ${spec.seconds}s for ${goalWords}.` };
}

// somebody to be patient zero when the box has no real opener (a rehearsal): whoever has spoken lately,
// at random. "" if the room is silent.
export function randomChatter(session: TimerUserSession): string {
    const pool = activeChatters(session);
    return pool.length ? pool[Math.floor(Math.random() * pool.length)] : "";
}

// the instruction for the current round, as chat is told it
function roundWords(spec: ChallengeSpec): string {
    if (spec.unique)
        return `Get ${spec.goal} different ${spec.goal === 1 ? "person" : "people"} to say "${spec.phrase}"${spec.streak ? " in a row (anything else resets it)" : ""} within ${spec.seconds} seconds — each person only counts once.`;
    return `Say "${spec.phrase}" ${spec.goal} time${spec.goal === 1 ? "" : "s"}${spec.streak ? " in a row (anything else resets it)" : ""} within ${spec.seconds} seconds.`;
}

// what chat is told to do, whatever the counter
function instruction(spec: ChallengeSpec): string {
    if (spec.kind === "chant")
        return roundWords(spec);
    if (spec.kind === "count")
        return `Count from ${spec.countFrom} to ${spec.countTo}, one number per message${spec.resetOnMistake ? " — a wrong number starts it over" : ""}, within ${spec.seconds} seconds.`;
    if (spec.kind === "scramble")
        return `Unscramble "${spec.phrase}" — first to type it within ${spec.seconds} seconds gets it for chat.`;
    if (spec.kind === "secret")
        return spec.hintImage
            ? `Guess the secret phrase from the picture on stream — first to type it within ${spec.seconds} seconds gets it for chat.`
            : `Guess the secret phrase. Hint: "${spec.phrase}" — first to type it within ${spec.seconds} seconds gets it for chat.`;
    if (spec.kind === "guess")
        return `Guess the number from ${spec.guessLow} to ${spec.guessHigh} — type just the number. First to get it within ${spec.seconds} seconds gets it for chat${spec.narrow ? " (watch the screen for higher or lower)" : ""}.`;
    return `Put up ${spec.goal} sub point${spec.goal === 1 ? "" : "s"} within ${spec.seconds} seconds — Tier 1 = 1, Tier 2 = 2, Tier 3 = 6.`;
}

// a drop: one round of whichever counter it drew, with the reward named up front so chat knows what it's
// playing for. the counter's own setup is the same as when it runs on its own.
function startDrop(session: TimerUserSession, qr: any, spec: ChallengeSpec): { ok: boolean, message: string } {
    if (spec.kind === "chant"){
        dealChant(session, qr, spec);
    } else {
        if (spec.kind === "count"){
            qr.next = Number(spec.countFrom) || 0;
            qr.goal = Math.abs((Number(spec.countTo) || 0) - qr.next) + 1;
        }
        if (spec.kind === "scramble" || spec.kind === "secret")
            qr.goal = 1;
        if (spec.kind === "guess"){
            qr.goal = 1;
            qr.low = Number(spec.guessLow);
            qr.high = Number(spec.guessHigh);
        }
        armClock(session, spec.seconds);
        pushQuickRevive(session);
    }
    emitTerminal(session.userId, `DROP — ${spec.dropName}: ${instruction(spec)}`, true);
    if (spec.announce)
        chatAnnounce(session, `${spec.kicker || "DROP!"} ${spec.dropName} — ${instruction(spec)} Do it and it's chat's!`, "purple");
    return { ok: true, message: `Drop up — ${spec.dropName}: ${instruction(spec)}` };
}

// the round's clock: one timer per user, re-armed for every round, so a cleared round's deadline can't fire
// into the next one
function armClock(session: TimerUserSession, seconds: number){
    const t = slots(session.userId);
    clearTimeout(t.end);
    t.end = setTimeout(() => {
        try {
            decide(session, false);
        } catch (err) {
            reportError(session.userId, "ending a challenge", err);
            endQuickRevive(session);
        }
    }, seconds * 1000);
}

// draw this round's chant and put it on the clock. at random, but never the one just cleared when there is
// a choice — the same phrase twice running reads as the draw being stuck rather than as chance.
function dealChant(session: TimerUserSession, qr: any, spec: ChallengeSpec){
    const pool = spec.chants.map((c, i) => i).filter((i) => spec.chants.length < 2 || i !== qr.lastChant);
    const pick = pool[Math.floor(Math.random() * pool.length)];
    const c = spec.chants[pick];
    qr.lastChant = pick;
    spec.phrase = c.phrase;
    spec.seconds = c.seconds;
    spec.goal = c.times;
    qr.goal = c.times;
    qr.points = 0;
    qr.resetAt = 0;
    qr.sayers = {};
    qr.endsAt = Date.now() + c.seconds * 1000;
    armClock(session, c.seconds);
    pushQuickRevive(session);
}

// the tab's button and "mb revive": the quick revive, with whatever the tab has set
export function startQuickRevive(session: TimerUserSession): { ok: boolean, message: string } {
    if (isReviving(session))
        return { ok: false, message: "A quick revive is already running." };
    return startChallenge(session, quickReviveSpec(session));
}

// one more toward the goal. shared by both counters; decides the run the moment the goal is met.
function credit(session: TimerUserSession, qr: any, n: number, login = "", name = ""){
    // the deadline is checked here as well as by the timer, so something arriving in the same tick the clock
    // ran out can't be counted after the fact
    if (Date.now() >= qr.endsAt)
        return;
    qr.points += n;
    // whoever put in the last one is who finished it, if this is what finishes it
    qr.lastBy = String(login || "").toLowerCase();
    qr.lastByName = String(name || login || "");
    pushQuickRevive(session);
    if (qr.points >= qr.goal)
        decide(session, true);
}

// a sub landed. called from events.ts for every sub and membership, typed ones included — a mod adding a
// sub the bot missed is still a sub chat put up, and it's also how the operator rehearses this from the
// terminal ("twitch sub_t3 2") without waiting on a real one.
export function creditQuickRevive(session: TimerUserSession, event: TimerEvent){
    const qr = getQuickRevive(session);
    if (qr.phase !== "running" || !qr.spec || qr.spec.kind !== "subpoints")
        return;
    const pts = subPointsFor(event);
    if (pts)
        credit(session, qr, pts, event.gifted && !event.anonymous ? String(event.gifter || "") : "");
}

// a chat line arrived. a line that contains the phrase counts ONCE, however many times it repeats it — so
// "movies movies movies" is one, and the count is how many messages chat sent, which is what "say it 20
// times" means to the people typing. matched loosely on purpose: case doesn't matter, and the phrase inside
// a longer sentence still counts, because "MOVIES!!!" and "we want movies" are people doing what was asked.
// anyone may chant, and the same person as often as they like: this is a race, and spam is the point of it.
//
// with `streak` on, a line that DOESN'T say it puts the count back to zero — chat has to hold the line, and
// one person typing anything else costs everybody. the bot's own lines are ignored either way: it announces
// the chant and reports the result in this same chat, and must not be the one to break it.
export function creditChant(session: TimerUserSession, text: string, login = "", displayName = ""){
    const qr = getQuickRevive(session);
    if (qr.phase !== "running" || !qr.spec || qr.spec.kind !== "chant")
        return;
    const spec: ChallengeSpec = qr.spec;
    const want = String(spec.phrase || "").toLowerCase().replace(/\s+/g, " ").trim();
    if (!want)
        return;
    const bot = String((session.connections && session.connections.twitchBot && session.connections.twitchBot.botLogin) || "").toLowerCase();
    if (bot && String(login || "").toLowerCase() === bot)
        return;
    const said = String(text || "").toLowerCase().replace(/\s+/g, " ");
    if (said.includes(want)){
        // with `unique` on, each chatter counts once a round — so "20 people said it", not one person
        // pasting it twenty times. a repeat is neither a count nor a break in the streak: they DID say it.
        if (spec.unique){
            const who = String(login || "").toLowerCase();
            if (!who || qr.sayers[who])
                return;
            qr.sayers[who] = 1;
        }
        credit(session, qr, 1, login, displayName);
        return;
    }
    if (spec.streak && qr.points > 0 && Date.now() < qr.endsAt){
        qr.points = 0;
        qr.sayers = {};
        qr.resetAt = Date.now();
        pushQuickRevive(session);
    }
}

function isBot(session: TimerUserSession, login: string): boolean {
    const bot = String((session.connections && session.connections.twitchBot && session.connections.twitchBot.botLogin) || "").toLowerCase();
    return !!bot && String(login || "").toLowerCase() === bot;
}

// a chat line during a count. a line that IS a number (a "!" or "." after it is fine) is a go at the next one;
// anything else is chat talking and is ignored. the right number moves it on. with resetOnMistake a wrong
// number sends it back to the start. the same person can't say two in a row — otherwise one fast typist
// counts to a hundred alone, and the point is that chat does it together.
export function creditCount(session: TimerUserSession, text: string, login = "", displayName = ""){
    const qr = getQuickRevive(session);
    if (qr.phase !== "running" || !qr.spec || qr.spec.kind !== "count")
        return;
    if (isBot(session, login) || Date.now() >= qr.endsAt)
        return;
    const m = String(text || "").trim().match(/^(-?\d+)[!.?]*$/);
    if (!m)
        return;
    const said = Number(m[1]);
    const who = String(login || "").toLowerCase();
    const spec: ChallengeSpec = qr.spec;
    if (said === qr.next){
        if (who && who === qr.lastCounter)
            return;
        qr.lastCounter = who;
        // who's in this run. a wrong number that starts it over clears the list, so what's shown at the
        // end is the people who did the count that made it
        const name = String(displayName || login || "");
        if (name && !qr.counters.includes(name))
            qr.counters.push(name);
        qr.next += (Number(spec.countTo) >= Number(spec.countFrom)) ? 1 : -1;
        credit(session, qr, 1, login, displayName);
        return;
    }
    if (spec.resetOnMistake && qr.points > 0){
        qr.points = 0;
        qr.next = Number(spec.countFrom) || 0;
        qr.lastCounter = "";
        qr.counters = [];
        qr.resetAt = Date.now();
        pushQuickRevive(session);
    }
}

// what a scramble answer is compared as: letters and digits only, so "Zombies!" and "z o m b i e s" both land
function bare(s: string): string {
    return String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

// a chat line during a scramble or a secret phrase: the first one that spells the answer wins it, for
// everybody. a scramble wants the whole line to be the word; a secret is a guess, so "is it zombies?" counts —
// the phrase anywhere in the line lands.
export function creditScramble(session: TimerUserSession, text: string, login = "", displayName = ""){
    const qr = getQuickRevive(session);
    if (qr.phase !== "running" || !qr.spec || (qr.spec.kind !== "scramble" && qr.spec.kind !== "secret"))
        return;
    if (isBot(session, login))
        return;
    const want = bare(qr.spec.answer || "");
    const said = bare(text);
    if (want && (qr.spec.kind === "secret" ? said.includes(want) : said === want))
        credit(session, qr, 1, login, displayName);
}

// a chat line during a number guess. like a count, only a line that IS a number is a guess; anything else is
// chat talking. the number wins it. a miss inside the range is noted for the source, and with `narrow` on it
// closes the range in from that side — so chat can work it down, and a guess the range has already ruled
// out is ignored rather than shown as if it were news. anyone may guess as often as they like.
export function creditGuess(session: TimerUserSession, text: string, login = "", displayName = ""){
    const qr = getQuickRevive(session);
    if (qr.phase !== "running" || !qr.spec || qr.spec.kind !== "guess")
        return;
    if (isBot(session, login) || Date.now() >= qr.endsAt)
        return;
    const m = String(text || "").trim().match(/^(-?\d+)[!.?]*$/);
    if (!m)
        return;
    const said = Number(m[1]);
    const spec: ChallengeSpec = qr.spec;
    if (said < qr.low || said > qr.high)
        return;
    qr.guesses = (qr.guesses || 0) + 1;
    if (said === Number(spec.guessNumber)){
        credit(session, qr, 1, login, displayName);
        return;
    }
    qr.lastGuess = said;
    qr.lastGuessBy = String(displayName || login || "");
    qr.guessAt = Date.now();
    if (spec.narrow){
        if (said < Number(spec.guessNumber))
            qr.low = said + 1;
        else
            qr.high = said - 1;
    }
    pushQuickRevive(session);
}

// a chat line during solve for x: "7", "x = -3", "x is 7". the first right one wins; a wrong one just counts.
export function creditAlgebra(session: TimerUserSession, text: string, login = "", displayName = ""){
    const qr = getQuickRevive(session);
    if (qr.phase !== "running" || !qr.spec || qr.spec.kind !== "algebra")
        return;
    const from = String(login || "").toLowerCase();
    if (!from || isBot(session, from) || Date.now() >= qr.endsAt)
        return;
    const said = readAnswer(text);
    if (said === null)
        return;
    if (said !== Number(qr.spec.guessNumber)){
        qr.guesses = (qr.guesses || 0) + 1;
        pushQuickRevive(session);
        return;
    }
    qr.lastBy = from;
    qr.lastByName = String(displayName || login);
    decide(session, true);
}

// what solving it is worth, in words: "3 mystery boxes", "+5 min on the timer", or both
function algebraPrize(spec: ChallengeSpec): string {
    const boxes = Number(spec.prizeBoxes) || 0;
    const parts: string[] = [];
    if (boxes > 0)
        parts.push(prizeBoxesText(spec, boxes));
    if (spec.prizeGiveaway)
        parts.push(spec.prizeGiveaway);
    if (spec.rewardSeconds > 0)
        parts.push(`+${sayTime(spec.rewardSeconds)} on the timer`);
    return parts.join(" and ") || "nothing";
}

function decideAlgebra(session: TimerUserSession, qr: any, spec: ChallengeSpec, now: number){
    const t = slots(session.userId);
    const solved = !!qr.lastBy;
    qr.phase = solved ? "won" : "lost";
    qr.resultAt = now;
    const who = qr.lastByName || qr.lastBy;
    const prize = algebraPrize(spec);
    pushQuickRevive(session);
    // the time is chat's — it goes on through the timer's own path (cap, stop-at-zero, the log) like a chant's
    if (solved && spec.rewardSeconds > 0){
        try {
            addToEndTime(session, spec.rewardSeconds, spec.label);
        } catch (err) {
            reportError(session.userId, `paying out ${spec.title}'s time`, err);
        }
    }
    emitTerminal(session.userId, `${spec.title} — ${solved ? `${who} solved it (x = ${spec.guessNumber}) and wins ${prize}${spec.test && (Number(spec.prizeBoxes) > 0 || spec.prizeGiveaway) ? " (test: prize not given)" : ""}` : `nobody solved it; x = ${spec.guessNumber}`}. ${qr.guesses || 0} wrong answer${qr.guesses === 1 ? "" : "s"}.`, solved);
    if (spec.announce)
        chatAnnounce(session, solved
            ? `${spec.winText} @${who} got it — x = ${spec.guessNumber} — and wins ${prize}!`
            : `${spec.failText} Nobody solved it — x = ${spec.guessNumber}.`, solved ? "green" : "orange");
    const hook = t.onWin;
    t.onWin = undefined;
    if (solved && hook && hook.nonce === qr.nonce){
        try {
            hook.fn(qr.lastBy, who);
        } catch (err) {
            reportError(session.userId, `paying out ${spec.title}`, err);
        }
    }
    holdThenEnd(session, spec, "solve for x");
}

// a chat line during a shell game: the player's first number from 1 to the shell count is their pick, and
// it's final. anything else they say, and anything anybody else says, is ignored.
export function creditShell(session: TimerUserSession, text: string, login = "", displayName = ""){
    const qr = getQuickRevive(session);
    if (qr.phase !== "running" || !qr.spec || qr.spec.kind !== "shell" || qr.shellPick)
        return;
    const spec: ChallengeSpec = qr.spec;
    const from = String(login || "").toLowerCase();
    if (!from || isBot(session, from) || Date.now() >= qr.endsAt)
        return;
    if (spec.patientZero && from !== spec.patientZero)
        return;
    const m = String(text || "").trim().match(/^#?(\d+)[!.?]*$/);
    if (!m)
        return;
    const pick = Number(m[1]);
    if (pick < 1 || pick > Number(spec.shells))
        return;
    qr.shellPick = pick;
    qr.lastBy = from;
    qr.lastByName = String(displayName || login);
    decide(session, pick === Number(spec.guessNumber));
}

// the pick is in, or the clock ran out first. found it: the boxes, through the hook it started with.
function decideShell(session: TimerUserSession, qr: any, spec: ChallengeSpec, now: number){
    const t = slots(session.userId);
    const found = !!qr.shellPick && qr.shellPick === Number(spec.guessNumber);
    qr.phase = found ? "won" : "lost";
    qr.resultAt = now;
    const who = qr.lastByName || spec.patientZeroName || spec.patientZero || "";
    const prize = gamePrizeText(spec);
    spec.failText = qr.shellPick ? "WRONG SHELL!" : "TOO SLOW!";
    pushQuickRevive(session);
    emitTerminal(session.userId, `${spec.title} — ${!qr.shellPick ? `${who || "nobody"} didn't pick in time` : `${who} picked #${qr.shellPick}`}; the prize was under #${spec.guessNumber}.${found ? ` Wins ${prize}${spec.test ? " (test: not given)" : ""}.` : ""}`, found);
    if (spec.announce)
        chatAnnounce(session, found
            ? `${spec.winText} @${who} found it under shell #${spec.guessNumber} and wins ${prize}!`
            : !qr.shellPick
            ? `${spec.failText} ${who ? `@${who}` : "Nobody"} didn't pick in time — it was under shell #${spec.guessNumber}.`
            : `${spec.failText} @${who} picked #${qr.shellPick}, but it was under shell #${spec.guessNumber}.`, found ? "green" : "orange");
    const hook = t.onWin;
    t.onWin = undefined;
    if (found && hook && hook.nonce === qr.nonce){
        try {
            hook.fn(qr.lastBy, who);
        } catch (err) {
            reportError(session.userId, `paying out ${spec.title}`, err);
        }
    }
    holdThenEnd(session, spec, "shell game");
}

// ---------------------------------------------------------------------------
// roll call
// ---------------------------------------------------------------------------

// how often an empty room is checked again for somebody to call
const ROLLCALL_RETRY_MS = 3000;

// everyone who could be called: spoken in the last ten minutes, mods included (they're chatters too), but
// not the bot, which can't answer, or the broadcaster, who is the one being entertained
function rollCallable(session: TimerUserSession): string[] {
    const list = chatters(session);
    const cutoff = Date.now() - ACTIVE_WINDOW_MS;
    const channel = String((session.connections && session.connections.twitch && session.connections.twitch.channel) || "").toLowerCase();
    return Object.keys(list).filter((k) => list[k].t >= cutoff && k !== channel && !isBot(session, k));
}

// call on the next person: whoever has had the fewest turns, at random among them, and never the one just
// called while there's anyone else. `lead` is a line about the last call to say before the new one, so a
// turn is one chat message rather than two. an empty room is tried again every few seconds.
function callNext(session: TimerUserSession, lead: string){
    const qr = getQuickRevive(session);
    const t = slots(session.userId);
    clearTimeout(t.call);
    t.call = undefined;
    if (qr.phase !== "running" || !qr.spec || qr.spec.kind !== "rollcall")
        return;
    const spec: ChallengeSpec = qr.spec;
    const now = Date.now();
    if (now >= qr.endsAt)
        return;
    const prev = qr.called;
    let pool = rollCallable(session);
    if (pool.length > 1)
        pool = pool.filter((l) => l !== prev);
    if (!pool.length){
        qr.called = "";
        qr.calledName = "";
        qr.callAt = 0;
        qr.callEndsAt = 0;
        pushQuickRevive(session);
        if (lead)
            chatSay(session, lead);
        t.call = setTimeout(() => callNext(session, ""), ROLLCALL_RETRY_MS);
        return;
    }
    const fewest = Math.min(...pool.map((l) => qr.turns[l] || 0));
    pool = pool.filter((l) => (qr.turns[l] || 0) === fewest);
    const pick = pool[Math.floor(Math.random() * pool.length)];
    const phrases = spec.phrases || [];
    qr.turns[pick] = (qr.turns[pick] || 0) + 1;
    qr.called = pick;
    qr.calledName = chatterName(session, pick) || pick;
    spec.phrase = phrases[Math.floor(Math.random() * phrases.length)] || "";
    qr.callAt = now;
    qr.callEndsAt = Math.min(qr.endsAt, now + (spec.answerSeconds || 30) * 1000);
    pushQuickRevive(session);
    const secs = Math.max(1, Math.round((qr.callEndsAt - now) / 1000));
    chatSay(session, `${lead ? `${lead} ` : ""}ROLL CALL: @${qr.calledName} say "${spec.phrase}" in the next ${secs} seconds for +${sayTime(spec.rewardSeconds)}!`);
    t.call = setTimeout(() => {
        try {
            if (qr.phase !== "running" || qr.called !== pick)
                return;
            emitTerminal(session.userId, `${spec.title} — ${qr.calledName} didn't answer.`);
            callNext(session, `@${qr.calledName} missed it.`);
        } catch (err) {
            reportError(session.userId, "moving a roll call on", err);
        }
    }, qr.callEndsAt - now);
}

// a chat line during a roll call. only the person called can answer, and only with the phrase in the line;
// matched loosely like a chant is, so "HERE!!" answers "here".
export function creditRollCall(session: TimerUserSession, text: string, login = "", displayName = ""){
    const qr = getQuickRevive(session);
    if (qr.phase !== "running" || !qr.spec || qr.spec.kind !== "rollcall")
        return;
    const who = String(login || "").toLowerCase();
    if (!who || who !== qr.called || Date.now() >= qr.callEndsAt)
        return;
    const spec: ChallengeSpec = qr.spec;
    const want = String(spec.phrase || "").toLowerCase().replace(/\s+/g, " ").trim();
    if (!want || !String(text || "").toLowerCase().replace(/\s+/g, " ").includes(want))
        return;
    const name = String(displayName || login);
    qr.points += 1;
    qr.names.push(name);
    if (qr.names.length > 50)
        qr.names.splice(0, qr.names.length - 50);
    emitTerminal(session.userId, `${spec.title} — ${name} answered (${qr.points} so far, +${sayTime(qr.points * spec.rewardSeconds)}).`, true);
    callNext(session, `@${name} is here! ${qr.points} answered (+${sayTime(qr.points * spec.rewardSeconds)}).`);
}

// a chat line from somebody. if they're infected, every @name in it catches it. names are taken as typed
// (so chat sees "@Bob" and not "bob"), keyed by login. nothing spreads from the healthy, and nothing spreads
// after the clock — a message that crosses the deadline arrives too late to count.
// MODS AND THE BROADCASTER CAN'T CATCH IT. they can't be timed out, so infecting them would be a name on the
// board that never pays off; the one way a mod is in the game is by opening the box themselves.
// ONE PING PER LINE, AND ONLY PEOPLE WHO ARE AROUND. chat worked out it could paste a list of names and time
// out hundreds at once, so only the FIRST @name in a line counts, and only somebody who has spoken in the
// last ten minutes (the roster's activity window) can catch it.
const MENTION = /@([a-zA-Z0-9_]{1,25})/g;
export function spreadInfection(session: TimerUserSession, login: string, text: string){
    const qr = getQuickRevive(session);
    if (qr.phase !== "running" || !qr.spec || qr.spec.kind !== "infection")
        return;
    if (Date.now() >= qr.endsAt)
        return;
    const from = String(login || "").toLowerCase();
    if (!from || !qr.infected[from])
        return;
    const roster = chatters(session);
    const channel = String((session.connections && session.connections.twitch && session.connections.twitch.channel) || "").toLowerCase();
    const first = mentionsIn(text)[0];
    if (!first)
        return;
    const key = first.key;
    if (key === from || qr.infected[key])
        return;
    if (key === channel || (roster[key] && roster[key].mod) || isBot(session, key))
        return;
    if (!roster[key] || roster[key].t < Date.now() - ACTIVE_WINDOW_MS)
        return; // hasn't spoken lately — not in the room to catch it
    const typed = roster[key].name || first.typed;
    qr.infected[key] = typed;
    qr.names.push(typed);
    // who has infected how many, for the spreader's reward: paid once, the moment they pass the goal
    const spread = qr.turns || (qr.turns = {});
    spread[from] = (spread[from] || 0) + 1;
    const spec: ChallengeSpec = qr.spec;
    if ((spec.infectBoxes || 0) > 0 && spread[from] === (spec.infectGoal || 0) + 1){
        const who = qr.infected[from] || roster[from] && roster[from].name || from;
        chatSay(session, `@${who} has infected ${spread[from]} people and earns ${prizeBoxesText(spec, spec.infectBoxes)}!`);
        pay(session, spec, from, who, spec.infectBoxes || 0, `${spec.title} — infected ${spread[from]}`);
    }
    const caught = [typed];
    qr.points = Object.keys(qr.infected).length;
    if (qr.names.length > 50)
        qr.names.splice(0, qr.names.length - 50);
    pushQuickRevive(session);
    // one chat line for everyone caught in the last few seconds, not one per victim: a spreading infection
    // is exactly the thing that would otherwise have the bot flooding chat past its own rate limit
    qr.pendingNames.push(...caught);
    const t = slots(session.userId);
    if (!t.spread){
        t.spread = setTimeout(() => {
            t.spread = undefined;
            const names: string[] = qr.pendingNames.splice(0);
            if (!names.length || qr.phase !== "running")
                return;
            const list = names.length > 8 ? `${names.slice(0, 8).map((n) => `@${n}`).join(", ")} and ${names.length - 8} more` : names.map((n) => `@${n}`).join(", ");
            chatSay(session, `${list} ${names.length === 1 ? "is" : "are"} INFECTED! ${qr.points} infected so far.`);
        }, 3000);
    }
}

// a chat line during a monkey bomb: saying MONKEY anywhere in it (any case) counts that chatter, once. each one
// puts rewardSeconds on the timer now and buys a timeout when it blows. commands don't count — "!monkey" typed
// while one is already going is somebody trying to throw another, not joining in.
const MONKEY = /\bmonkeys?\b/i;
export function creditMonkey(session: TimerUserSession, text: string, login = "", displayName = ""){
    const qr = getQuickRevive(session);
    if (qr.phase !== "running" || !qr.spec || qr.spec.kind !== "monkey" || Date.now() >= qr.endsAt)
        return;
    const body = String(text || "").trim();
    const from = String(login || "").toLowerCase();
    if (!from || isBot(session, from) || body.startsWith("!") || !MONKEY.test(body) || qr.votes[from])
        return;
    const spec: ChallengeSpec = qr.spec;
    qr.votes[from] = 1;
    qr.points += 1;
    qr.names.push(String(displayName || login));
    if (qr.names.length > 50)
        qr.names.splice(0, qr.names.length - 50);
    pushQuickRevive(session);
    if (spec.rewardSeconds > 0){
        try {
            addToEndTime(session, spec.rewardSeconds, spec.label);
        } catch (err) {
            reportError(session.userId, "paying a monkey", err);
        }
    }
}

function decideMonkey(session: TimerUserSession, qr: any, spec: ChallengeSpec, now: number){
    qr.phase = "lost";
    qr.resultAt = now;
    pushQuickRevive(session);
    const all = Object.keys(qr.votes || {});
    const hit = all.filter((l) => !untouchable(session, l));
    const added = qr.points * spec.rewardSeconds;
    emitTerminal(session.userId, `${spec.title} — blew up. ${all.length} said MONKEY${added > 0 ? ` (+${sayTime(added)} on the timer)` : ""}; timing out ${hit.length} for ${sayTime(spec.timeoutSeconds)}${hit.length < all.length ? ` (${all.length - hit.length} mods/broadcaster spared)` : ""}.`, true);
    if (spec.announce)
        chatAnnounce(session, all.length
            ? `${spec.failText} ${all.length} monkey${all.length === 1 ? "" : "s"} put ${sayTime(added)} on the timer${hit.length ? ` — and ${hit.length === 1 ? "is" : "are"} timed out for ${sayTime(spec.timeoutSeconds)}` : ""}!`
            : `${spec.failText} Nobody took the bait.`, "orange");
    if (hit.length && !spec.test)
        timeOutAtEnd(session, spec, hit, "monkey bomb");
    holdThenEnd(session, spec, "monkey bomb");
}

// a gun shot just landed on `target`. if they're carrying a running infection, the shooter is paid for it.
export function shotLanded(session: TimerUserSession, shooter: string, shooterName: string, target: string){
    const qr = getQuickRevive(session);
    const spec: ChallengeSpec | null = qr.spec;
    if (qr.phase !== "running" || !spec || spec.kind !== "infection" || !((spec.shotBoxes || 0) > 0))
        return;
    const key = String(target || "").toLowerCase();
    if (!qr.infected[key])
        return;
    const from = String(shooter || "").toLowerCase();
    chatSay(session, `@${shooterName} shot an infected @${qr.infected[key]} and earns ${prizeBoxesText(spec, spec.shotBoxes)}!`);
    pay(session, spec, from, shooterName, spec.shotBoxes || 0, `${spec.title} — shot ${qr.infected[key]}`);
}

// ---------------------------------------------------------------------------
// hot potato, cup and ball, vote 'em out, weenie hunt
// ---------------------------------------------------------------------------

// the @names in a line, as typed (so chat sees "@Bob" said back as "@Bob") and as the login underneath
function mentionsIn(text: string): { key: string, typed: string }[] {
    const out: { key: string, typed: string }[] = [];
    let m: RegExpExecArray | null;
    MENTION.lastIndex = 0;
    while ((m = MENTION.exec(String(text || ""))))
        out.push({ key: m[1].toLowerCase(), typed: m[1] });
    return out;
}

// who can't be handed a potato or voted out: the broadcaster and mods (twitch won't time them out, so they'd
// be a safe place to dump it) and the bot itself
function untouchable(session: TimerUserSession, key: string): boolean {
    const channel = String((session.connections && session.connections.twitch && session.connections.twitch.channel) || "").toLowerCase();
    const roster = chatters(session);
    return key === channel || !!(roster[key] && roster[key].mod) || isBot(session, key);
}

// who can't be voted UP: the broadcaster (boxes for themselves off their own chat's votes) and the bot
function cantWinVote(session: TimerUserSession, key: string): boolean {
    const channel = String((session.connections && session.connections.twitch && session.connections.twitch.channel) || "").toLowerCase();
    return key === channel || isBot(session, key);
}

// the standings, most different voters first; a tie goes to whoever got there first
function voteBoard(qr: any): { key: string, name: string, votes: number, at: number }[] {
    const votes = qr.votes || {};
    return Object.keys(votes)
        .map((k) => ({ key: k, name: votes[k].name || k, votes: Object.keys(votes[k].voters || {}).length, at: votes[k].at || 0 }))
        .filter((v) => v.votes > 0)
        .sort((a, b) => b.votes - a.votes || a.at - b.at);
}

// one chat line for a burst of hand-offs, a couple of seconds after the last — a potato flying round chat
// would otherwise have the bot saying a line per pass, past its own rate limit
function sayHolderSoon(session: TimerUserSession){
    const t = slots(session.userId);
    if (t.spread)
        return;
    t.spread = setTimeout(() => {
        t.spread = undefined;
        const qr = getQuickRevive(session);
        if (qr.phase !== "running" || !qr.spec || !qr.holder)
            return;
        const left = Math.max(0, Math.ceil((qr.endsAt - Date.now()) / 1000));
        chatSay(session, qr.spec.kind === "potato"
            ? `@${qr.holderName} has the potato! @ someone to pass it — ${left}s left.`
            : `@${qr.holderName} is IT! @${qr.holderName} to steal it — ${left}s left.`);
    }, 2000);
}

// a chat line during one of the @ games
export function creditPing(session: TimerUserSession, login: string, displayName: string, text: string){
    const qr = getQuickRevive(session);
    if (qr.phase !== "running" || !qr.spec)
        return;
    const spec: ChallengeSpec = qr.spec;
    if (spec.kind !== "potato" && spec.kind !== "cup" && spec.kind !== "vote" && spec.kind !== "voteup" && spec.kind !== "beatemup" && spec.kind !== "bff")
        return;
    const now = Date.now();
    if (now >= qr.endsAt)
        return;
    const from = String(login || "").toLowerCase();
    if (!from || isBot(session, from))
        return;
    const pings = mentionsIn(text);
    if (!pings.length)
        return;
    if (spec.kind === "potato"){
        // only the holder can pass it, to the first somebody in the line who can take it — not themselves, not
        // straight back to whoever just gave it to them (two people batting it back and forth would farm the
        // timer), and not a mod
        if (from !== qr.holder)
            return;
        const to = pings.find((p) => p.key !== from && p.key !== qr.passedBy && !untouchable(session, p.key));
        if (!to){
            // tried to dump it on a mod (or the broadcaster): say so, or it just looks like the pass broke.
            // once per holder per few seconds, so a holder spamming a mod's name can't make the bot flood.
            const mod = pings.find((p) => p.key !== from && untouchable(session, p.key) && !isBot(session, p.key));
            if (mod && now - (qr.modWarnAt || 0) > 5000){
                qr.modWarnAt = now;
                chatSay(session, `@${String(displayName || login)} you can't pass the potato to a moderator — @ somebody else!`);
            }
            return;
        }
        qr.passedBy = from;
        qr.holder = to.key;
        qr.holderName = chatterName(session, to.key) !== to.key ? chatterName(session, to.key) : to.typed;
        qr.holderAt = now;
        qr.points += 1;
        qr.names.push(qr.holderName);
        if (qr.names.length > 50)
            qr.names.splice(0, qr.names.length - 50);
        pushQuickRevive(session);
        if (spec.rewardSeconds > 0){
            try {
                addToEndTime(session, spec.rewardSeconds, spec.label);
            } catch (err) {
                reportError(session.userId, "paying a hot potato pass", err);
            }
        }
        sayHolderSoon(session);
        return;
    }
    if (spec.kind === "bff"){
        // the FIRST @name in the line is who they're asking. if that person already asked them, it's a pair.
        // nobody in a pair can ask or be asked again; asking somebody else replaces your last ask.
        const paired = qr.turns;
        if (paired[from])
            return;
        const to = pings[0];
        if (to.key === from || isBot(session, to.key) || paired[to.key])
            return;
        const ask = qr.votes[to.key];
        if (!ask || ask.to !== from){
            qr.votes[from] = { to: to.key, name: String(displayName || login) };
            return;
        }
        delete qr.votes[from];
        delete qr.votes[to.key];
        paired[from] = 1;
        paired[to.key] = 1;
        const a = String(displayName || login);
        const b = ask.name || (chatterName(session, to.key) !== to.key ? chatterName(session, to.key) : to.typed);
        qr.points += 1;
        qr.counters.push(`${b} & ${a}`);
        qr.names.push(`${b} & ${a}`);
        if (qr.names.length > 50)
            qr.names.splice(0, qr.names.length - 50);
        pushQuickRevive(session);
        if (spec.rewardSeconds > 0){
            try {
                addToEndTime(session, spec.rewardSeconds, spec.label);
            } catch (err) {
                reportError(session.userId, "paying a bff pair", err);
            }
        }
        // one chat line for a burst of pairs, like the infection's
        qr.pendingNames.push(`@${b} & @${a}`);
        const t = slots(session.userId);
        if (!t.spread){
            t.spread = setTimeout(() => {
                t.spread = undefined;
                const made: string[] = qr.pendingNames.splice(0);
                if (!made.length || qr.phase !== "running")
                    return;
                const list = made.length > 6 ? `${made.slice(0, 6).join(", ")} and ${made.length - 6} more pairs` : made.join(", ");
                chatSay(session, `${list} ${made.length === 1 ? "are" : "are all"} BFFs! ${qr.points} pair${qr.points === 1 ? "" : "s"} so far.`);
            }, 3000);
        }
        return;
    }
    if (spec.kind === "beatemup"){
        // @-ing whoever is being beaten up is a hit — anywhere in the line, once per chatter for the whole
        // game. they can't hit themselves. `votes` doubles as who has already swung.
        if (from === qr.holder || qr.votes[from] || !pings.some((p) => p.key === qr.holder))
            return;
        qr.votes[from] = 1;
        qr.points += 1;
        qr.names.push(String(displayName || login));
        if (qr.names.length > 50)
            qr.names.splice(0, qr.names.length - 50);
        pushQuickRevive(session);
        if (spec.rewardSeconds > 0){
            try {
                addToEndTime(session, spec.rewardSeconds, spec.label);
            } catch (err) {
                reportError(session.userId, "paying a beat 'em up hit", err);
            }
        }
        return;
    }
    if (spec.kind === "cup"){
        // @-ing whoever is it steals it. being it already, there's nothing to steal. only the FIRST @name in a
        // line counts — a pasted list of names that happens to include whoever is it is not a steal.
        if (from === qr.holder || pings[0].key !== qr.holder)
            return;
        qr.passedBy = qr.holder;
        qr.holder = from;
        qr.holderName = String(displayName || login);
        qr.holderAt = now;
        qr.points += 1;
        qr.names.push(qr.holderName);
        if (qr.names.length > 50)
            qr.names.splice(0, qr.names.length - 50);
        pushQuickRevive(session);
        sayHolderSoon(session);
        return;
    }
    // vote / voteup: every name in the line gets this voter's vote, once each. counted by DIFFERENT voters,
    // so spamming one name is worth no more than saying it once. voting somebody UP has no timeout to dodge,
    // so mods can win it — only the broadcaster and the bot are left out.
    let changed = false;
    for (const p of pings){
        if (p.key === from || (spec.kind === "voteup" ? cantWinVote(session, p.key) : untouchable(session, p.key)))
            continue;
        const row = qr.votes[p.key] || (qr.votes[p.key] = { name: chatterName(session, p.key) !== p.key ? chatterName(session, p.key) : p.typed, voters: {}, at: 0 });
        if (row.voters[from])
            continue;
        row.voters[from] = 1;
        row.at = now;
        qr.points += 1;
        changed = true;
    }
    if (changed)
        pushQuickRevive(session);
}

// a chat line during a weenie hunt: the phrase anywhere in it, by anyone but the bot (which announced it),
// ends it there and then
export function creditWeenie(session: TimerUserSession, text: string, login = "", displayName = ""){
    const qr = getQuickRevive(session);
    if (qr.phase !== "running" || !qr.spec || qr.spec.kind !== "weenie")
        return;
    if (isBot(session, login) || Date.now() >= qr.endsAt)
        return;
    const want = String(qr.spec.phrase || "").toLowerCase().replace(/\s+/g, " ").trim();
    if (!want || !String(text || "").toLowerCase().replace(/\s+/g, " ").includes(want))
        return;
    qr.lastBy = String(login || "").toLowerCase();
    qr.lastByName = String(displayName || login || "");
    decide(session, false);
}

// the result stays up for holdSec, then the source goes back to nothing
function holdThenEnd(session: TimerUserSession, spec: ChallengeSpec, what: string){
    const t = slots(session.userId);
    clearTimeout(t.done);
    t.done = setTimeout(() => {
        try {
            endQuickRevive(session);
        } catch (err) {
            reportError(session.userId, `clearing a finished ${what}`, err);
        }
    }, spec.holdSec * 1000);
}

// time some people out at the end of a game, saying on the terminal how it went (a shield, a mod, or no bot
// account can each mean it didn't land)
function timeOutAtEnd(session: TimerUserSession, spec: ChallengeSpec, logins: string[], why: string, seconds = spec.timeoutSeconds){
    const secs = seconds;
    if (!logins.length)
        return;
    if (!canTimeout(session)){
        emitTerminal(session.userId, `${spec.title} WOULD have timed out ${logins.join(", ")} for ${secs}s, but no bot account is connected.`);
        return;
    }
    chatTimeoutMany(session, logins, secs, `${spec.title} — ${why}`).then((done) => {
        emitTerminal(session.userId, `${spec.title} — timed out ${done} of ${logins.length} for ${secs}s.`, true);
    }).catch((err) => reportError(session.userId, `timing out at the end of ${spec.title}`, err));
}

function decidePingGame(session: TimerUserSession, qr: any, spec: ChallengeSpec, won: boolean, now: number){
    const t = slots(session.userId);
    clearTimeout(t.spread);
    t.spread = undefined;
    qr.resultAt = now;
    if (spec.kind === "potato"){
        qr.phase = "lost";
        pushQuickRevive(session);
        const who = qr.holderName || qr.holder;
        const total = qr.points * spec.rewardSeconds;
        const safe = untouchable(session, qr.holder);
        emitTerminal(session.userId, `${spec.title} — over. ${who} was holding it after ${qr.points} pass${qr.points === 1 ? "" : "es"}${total > 0 ? ` (+${sayTime(total)} on the timer)` : ""}${safe ? " — but they can't be timed out" : ""}.`, true);
        if (spec.announce)
            chatAnnounce(session, `${spec.failText} @${who} was holding it${safe ? " — and got away with it" : ` and is timed out for ${sayTime(spec.timeoutSeconds)}`}. ${qr.points} pass${qr.points === 1 ? "" : "es"}${total > 0 ? ` put ${sayTime(total)} on the timer` : ""}.`, "orange");
        if (!safe)
            timeOutAtEnd(session, spec, [qr.holder], "holding the potato");
        holdThenEnd(session, spec, "hot potato");
        return;
    }
    if (spec.kind === "bff"){
        qr.phase = qr.points > 0 ? "won" : "lost";
        qr.pendingNames = [];
        pushQuickRevive(session);
        const added = qr.points * spec.rewardSeconds;
        emitTerminal(session.userId, `${spec.title} — over. ${qr.points} pair${qr.points === 1 ? "" : "s"}${added > 0 ? `, +${sayTime(added)} on the timer` : ""}.`, true);
        if (spec.announce)
            chatAnnounce(session, qr.points
                ? `${spec.winText} ${qr.points} pair${qr.points === 1 ? "" : "s"} of BFFs${added > 0 ? ` put ${sayTime(added)} on the timer` : ""}!`
                : `${spec.failText} Nobody paired up.`, "purple");
        holdThenEnd(session, spec, "bffs");
        return;
    }
    if (spec.kind === "beatemup"){
        // the beating is over: the timeout is every hit's worth added up (chat.ts caps one at a day). the
        // time went on the timer hit by hit, as it landed.
        qr.phase = "lost";
        pushQuickRevive(session);
        const who = qr.holderName || qr.holder;
        const total = qr.points * spec.timeoutSeconds;
        const added = qr.points * spec.rewardSeconds;
        const safe = untouchable(session, qr.holder);
        const spared = safe ? " — but they can't be timed out" : spec.test ? " (test: not timed out)" : "";
        emitTerminal(session.userId, `${spec.title} — over. ${who} took ${qr.points} hit${qr.points === 1 ? "" : "s"}${total > 0 ? `, ${sayTime(total)} timeout` : ""}${added > 0 ? `, +${sayTime(added)} on the timer` : ""}${spared}.`, true);
        if (spec.announce)
            chatAnnounce(session, qr.points
                ? `${spec.failText} @${who} took ${qr.points} hit${qr.points === 1 ? "" : "s"}${total > 0 && !safe && !spec.test ? ` and is timed out for ${sayTime(total)}` : safe ? " and walked away from it" : ""}${added > 0 ? ` — ${sayTime(added)} went on the timer` : ""}!`
                : `Nobody laid a finger on @${who}.`, "orange");
        if (qr.points > 0 && total > 0 && !safe && !spec.test)
            timeOutAtEnd(session, spec, [qr.holder], "beaten up", total);
        holdThenEnd(session, spec, "beat 'em up");
        return;
    }
    if (spec.kind === "cup"){
        qr.phase = "won";
        qr.lastBy = qr.holder;
        qr.lastByName = qr.holderName;
        pushQuickRevive(session);
        const who = qr.holderName || qr.holder;
        emitTerminal(session.userId, `${spec.title} — over. ${who} is it after ${qr.points} steal${qr.points === 1 ? "" : "s"} and wins ${gamePrizeText(spec)}${spec.test ? " (test: not given)" : ""}.`, true);
        if (spec.announce)
            chatAnnounce(session, `${spec.winText} @${who} was IT when time ran out and wins ${gamePrizeText(spec)}!`, "green");
        const hook = t.onWin;
        t.onWin = undefined;
        if (hook && hook.nonce === qr.nonce){
            try {
                hook.fn(qr.holder, who);
            } catch (err) {
                reportError(session.userId, `paying out ${spec.title}`, err);
            }
        }
        holdThenEnd(session, spec, "cup and ball");
        return;
    }
    if (spec.kind === "vote"){
        qr.phase = "lost";
        pushQuickRevive(session);
        const out = voteBoard(qr).slice(0, Math.max(1, spec.topCount || 1));
        const list = out.map((v) => `@${v.name} (${v.votes})`).join(", ");
        emitTerminal(session.userId, `${spec.title} — over. ${qr.points} vote${qr.points === 1 ? "" : "s"}; voted out: ${list || "nobody"}.`, true);
        if (spec.announce)
            chatAnnounce(session, out.length
                ? `${spec.failText} Chat voted out ${list} — timed out for ${sayTime(spec.timeoutSeconds)}.`
                : `${spec.failText} Nobody got a single vote.`, "orange");
        timeOutAtEnd(session, spec, out.map((v) => v.key), "voted out");
        holdThenEnd(session, spec, "vote");
        return;
    }
    if (spec.kind === "voteup"){
        const top = voteBoard(qr)[0];
        const boxes = gamePrizeText(spec);
        qr.phase = top ? "won" : "lost";
        qr.lastBy = top ? top.key : "";
        qr.lastByName = top ? top.name : "";
        pushQuickRevive(session);
        emitTerminal(session.userId, `${spec.title} — over. ${qr.points} vote${qr.points === 1 ? "" : "s"}; ${top ? `@${top.name} wins ${boxes} with ${top.votes}${spec.test ? " (test: not given)" : ""}` : "nobody got a vote"}.`, true);
        if (spec.announce)
            chatAnnounce(session, top
                ? `${spec.winText} Chat voted up @${top.name} (${top.votes} vote${top.votes === 1 ? "" : "s"}) — they win ${boxes}!`
                : `${spec.failText} Nobody got a single vote.`, top ? "green" : "orange");
        const hook = t.onWin;
        t.onWin = undefined;
        if (top && hook && hook.nonce === qr.nonce){
            try {
                hook.fn(top.key, top.name);
            } catch (err) {
                reportError(session.userId, `paying out ${spec.title}`, err);
            }
        }
        holdThenEnd(session, spec, "vote 'em up");
        return;
    }
}

// weenie hunt: the clock running out with nobody having said it is the win. somebody saying it is the only
// way to lose, and creditWeenie notes who before calling this — so `lastBy` is what tells the two apart.
function decideWeenie(session: TimerUserSession, qr: any, spec: ChallengeSpec, now: number){
    const by = qr.lastByName || qr.lastBy;
    qr.phase = by ? "lost" : "won";
    qr.resultAt = now;
    pushQuickRevive(session);
    if (by){
        emitTerminal(session.userId, `${spec.title} — ${by} said "${spec.phrase}". No time for chat.`, true);
        if (spec.announce)
            chatAnnounce(session, `${spec.failText} @${by} said "${spec.phrase}"${spec.rewardSeconds > 0 ? ` — there goes the ${sayTime(spec.rewardSeconds)}` : ""}!`, "orange");
    } else {
        emitTerminal(session.userId, `${spec.title} — nobody said "${spec.phrase}".${spec.rewardSeconds > 0 ? ` +${sayTime(spec.rewardSeconds)} on the timer.` : ""}`, true);
        if (spec.announce)
            chatAnnounce(session, `${spec.winText} Nobody said "${spec.phrase}"!${spec.rewardSeconds > 0 ? ` ${sayTime(spec.rewardSeconds)} goes on the timer.` : ""}`, "green");
        if (spec.rewardSeconds > 0){
            try {
                addToEndTime(session, spec.rewardSeconds, spec.label);
            } catch (err) {
                reportError(session.userId, "paying out a weenie hunt", err);
            }
        }
    }
    holdThenEnd(session, spec, "weenie hunt");
}

// the clock stops, one way or the other. the sound and the words are the source's job; this says which, and
// pays out a chant's reward — the one thing a challenge does to the rest of the app.
function decide(session: TimerUserSession, won: boolean){
    const qr = getQuickRevive(session);
    if (qr.phase !== "running" || !qr.spec)
        return;
    const spec: ChallengeSpec = qr.spec;
    const t = slots(session.userId);
    clearTimeout(t.end);
    t.end = undefined;
    const now = Date.now();
    const spare = Math.max(0, Math.round((qr.endsAt - now) / 1000));
    // a round cleared with more to go: straight into the next one, new chant, fresh clock. nothing is paid
    // yet — that's the last round's job.
    if (won && spec.kind === "chant" && qr.round < spec.rounds){
        const cleared = `round ${qr.round} of ${spec.rounds}`;
        qr.round += 1;
        qr.roundAt = now;
        dealChant(session, qr, spec);
        emitTerminal(session.userId, `${spec.title} — ${cleared} cleared with ${spare}s to spare. Round ${qr.round}: "${spec.phrase}" x${spec.goal} in ${spec.seconds}s.`, true);
        if (spec.announce)
            chatAnnounce(session, `Round ${qr.round - 1} cleared! Round ${qr.round} of ${spec.rounds}: ${roundWords(spec)}`, "blue");
        return;
    }
    if (spec.kind === "potato" || spec.kind === "cup" || spec.kind === "vote" || spec.kind === "voteup" || spec.kind === "beatemup" || spec.kind === "bff"){
        decidePingGame(session, qr, spec, won, now);
        return;
    }
    if (spec.kind === "weenie"){
        decideWeenie(session, qr, spec, now);
        return;
    }
    if (spec.kind === "monkey"){
        decideMonkey(session, qr, spec, now);
        return;
    }
    if (spec.kind === "shell"){
        decideShell(session, qr, spec, now);
        return;
    }
    if (spec.kind === "algebra"){
        decideAlgebra(session, qr, spec, now);
        return;
    }
    if (spec.kind === "infection"){
        // the outbreak ends: everyone carrying it is timed out. mods and the broadcaster are left alone —
        // twitch would refuse them anyway, and saying they were timed out when they weren't reads as a bug.
        clearTimeout(t.spread);
        t.spread = undefined;
        qr.pendingNames = [];
        qr.phase = "lost"; // the "result" phase; the source shows failText and the count
        qr.resultAt = now;
        pushQuickRevive(session);
        const roster = chatters(session);
        const channel = String((session.connections && session.connections.twitch && session.connections.twitch.channel) || "").toLowerCase();
        const all: string[] = Object.keys(qr.infected);
        const hit = all.filter((l) => l !== channel && !(roster[l] && roster[l].mod));
        const names = hit.map((l) => qr.infected[l]).join(", ");
        const secs = spec.timeoutSeconds;
        emitTerminal(session.userId, `${spec.title} — over. ${all.length} infected${hit.length < all.length ? ` (${all.length - hit.length} immune: mods/broadcaster)` : ""}; timing out ${hit.length} for ${secs}s: ${names || "nobody"}`, true);
        if (spec.announce)
            chatAnnounce(session, `${spec.failText} ${all.length} infected — ${hit.length ? `${hit.map((l) => `@${qr.infected[l]}`).slice(0, 15).join(", ")}${hit.length > 15 ? ` and ${hit.length - 15} more` : ""} ${hit.length === 1 ? "is" : "are"} timed out for ${sayTime(secs)}.` : "nobody left to time out."}`, "orange");
        if (hit.length){
            if (!canTimeout(session)){
                emitTerminal(session.userId, `${spec.title} WOULD have timed out ${hit.length} for ${secs}s, but no bot account is connected.`);
            } else {
                chatTimeoutMany(session, hit, secs, `${spec.title} — infected`).then((done) => {
                    emitTerminal(session.userId, `${spec.title} — timed out ${done} of ${hit.length} for ${secs}s.`, true);
                }).catch((err) => reportError(session.userId, "timing out the infected", err));
            }
        }
        clearTimeout(t.done);
        t.done = setTimeout(() => {
            try {
                endQuickRevive(session);
            } catch (err) {
                reportError(session.userId, "clearing a finished infection", err);
            }
        }, spec.holdSec * 1000);
        return;
    }
    if (spec.kind === "rollcall"){
        // time's up: every answer pays. nobody answering is the "lost" result, so the fail sound plays
        clearTimeout(t.call);
        t.call = undefined;
        const answers = qr.points;
        const total = answers * spec.rewardSeconds;
        qr.phase = answers > 0 ? "won" : "lost";
        qr.resultAt = now;
        qr.called = "";
        qr.calledName = "";
        qr.callEndsAt = 0;
        if (total > 0)
            spec.winText = `+${sayTime(total).toUpperCase()}`;
        pushQuickRevive(session);
        emitTerminal(session.userId, `${spec.title} — over. ${answers} answer${answers === 1 ? "" : "s"}${total > 0 ? `, +${sayTime(total)} on the timer` : ""}.`, true);
        if (spec.announce)
            chatAnnounce(session, answers > 0
                ? `Roll call's over! ${answers} answer${answers === 1 ? "" : "s"} — ${sayTime(total)} goes on the timer.`
                : `${spec.failText} Nobody answered the roll call.`, answers > 0 ? "green" : "orange");
        if (total > 0){
            try {
                addToEndTime(session, total, spec.label);
            } catch (err) {
                reportError(session.userId, "paying out a roll call", err);
            }
        }
        clearTimeout(t.done);
        t.done = setTimeout(() => {
            try {
                endQuickRevive(session);
            } catch (err) {
                reportError(session.userId, "clearing a finished roll call", err);
            }
        }, spec.holdSec * 1000);
        return;
    }
    qr.phase = won ? "won" : "lost";
    qr.resultAt = now;
    pushQuickRevive(session);
    if (spec.dropName){
        decideDrop(session, qr, spec, won, spare);
        return;
    }
    const tag = spec.kind === "chant" ? spec.title : "QUICK REVIVE";
    const tally = spec.kind === "chant"
        ? `"${spec.phrase}" — ${qr.points} of ${qr.goal} ${spec.unique ? (qr.goal === 1 ? "person" : "people") : `time${qr.goal === 1 ? "" : "s"}`}${spec.rounds > 1 ? ` in round ${qr.round} of ${spec.rounds}` : ""}`
        : `${qr.points} of ${qr.goal} sub point${qr.goal === 1 ? "" : "s"}`;
    if (won){
        // the reward goes through the timer's own path — cap, stop-at-zero and the log all apply, exactly as
        // they would to an "add time" prize
        const paid = spec.kind === "chant" && spec.rewardSeconds > 0 ? ` +${sayTime(spec.rewardSeconds)} on the timer.` : "";
        emitTerminal(session.userId, `${tag} — ${spec.winText} chat ${spec.kind === "chant" ? "said" : "hit"} ${tally} with ${spare}s to spare.${paid}`, true);
        if (spec.announce)
            chatAnnounce(session, `${spec.winText} Chat ${spec.kind === "chant" ? "said" : "hit"} ${tally} with ${spare} second${spare === 1 ? "" : "s"} to spare!${paid}`, "green");
        if (spec.kind === "chant" && spec.rewardSeconds > 0){
            try {
                addToEndTime(session, spec.rewardSeconds, spec.label);
            } catch (err) {
                reportError(session.userId, "paying out a chant's time", err);
            }
        }
    } else {
        emitTerminal(session.userId, `${tag} — ${spec.failText} chat ${spec.kind === "chant" ? "said" : "got"} ${tally}.`);
        if (spec.announce)
            chatAnnounce(session, `${spec.failText} Chat ${spec.kind === "chant" ? "said" : "got"} ${tally} before the clock ran out.`, "orange");
    }
    clearTimeout(t.done);
    t.done = setTimeout(() => {
        try {
            endQuickRevive(session);
        } catch (err) {
            reportError(session.userId, "clearing a finished challenge", err);
        }
    }, spec.holdSec * 1000);
}

// how a drop went, in words: what chat managed, per counter
function dropTally(qr: any, spec: ChallengeSpec, won: boolean): string {
    const who = qr.lastByName || qr.lastBy;
    if (spec.kind === "scramble")
        return won ? `${who ? `@${who}` : "Chat"} unscrambled "${spec.answer}"` : `Nobody got it — it was "${spec.answer}"`;
    if (spec.kind === "secret")
        return won ? `${who ? `@${who}` : "Chat"} guessed "${spec.answer}"` : `Nobody guessed it — it was "${spec.answer}"`;
    if (spec.kind === "guess"){
        const tries = `${qr.guesses} guess${qr.guesses === 1 ? "" : "es"}`;
        return won ? `${who ? `@${who}` : "Chat"} guessed ${spec.guessNumber} after ${tries}` : `Nobody got it in ${tries} — it was ${spec.guessNumber}`;
    }
    if (spec.kind === "count"){
        const step = Number(spec.countTo) >= Number(spec.countFrom) ? 1 : -1;
        return won ? `Chat counted ${spec.countFrom} to ${spec.countTo}` : qr.points ? `Chat only got to ${qr.next - step} of ${spec.countTo}` : "Chat never got counting";
    }
    if (spec.kind === "chant")
        return `Chat said "${spec.phrase}" ${qr.points} of ${qr.goal} time${qr.goal === 1 ? "" : "s"}`;
    return `Chat put up ${qr.points} of ${qr.goal} sub point${qr.goal === 1 ? "" : "s"}`;
}

// a drop is decided: the reward is paid (through the hook it started with) or it's gone
function decideDrop(session: TimerUserSession, qr: any, spec: ChallengeSpec, won: boolean, spare: number){
    const t = slots(session.userId);
    const tally = dropTally(qr, spec, won);
    if (won){
        // a count is a group effort, so its result names the group
        const crew: string[] = spec.kind === "count" && Array.isArray(qr.counters) ? qr.counters : [];
        const crewWords = crew.length ? ` Counted by ${crew.slice(0, 15).map((n) => `@${n}`).join(", ")}${crew.length > 15 ? ` and ${crew.length - 15} more` : ""}.` : "";
        emitTerminal(session.userId, `DROP — ${spec.dropName}: ${tally} with ${spare}s to spare.${crew.length ? ` Counted by ${crew.join(", ")}.` : qr.lastBy ? ` Finished by ${qr.lastByName || qr.lastBy}.` : ""}`, true);
        if (spec.announce)
            chatAnnounce(session, `${spec.winText} ${tally} with ${spare} second${spare === 1 ? "" : "s"} to spare — ${spec.dropName} is chat's!${crewWords}`, "green");
        const hook = t.onWin;
        t.onWin = undefined;
        if (hook && hook.nonce === qr.nonce){
            try {
                hook.fn(qr.lastBy || "", qr.lastByName || qr.lastBy || "");
            } catch (err) {
                reportError(session.userId, `paying out the "${spec.dropName}" drop`, err);
            }
        }
    } else {
        t.onWin = undefined;
        emitTerminal(session.userId, `DROP — ${spec.dropName}: ${spec.failText} ${tally}.`);
        if (spec.announce)
            chatAnnounce(session, `${spec.failText} ${tally}. The ${spec.dropName} is gone.`, "orange");
    }
    clearTimeout(t.done);
    t.done = setTimeout(() => {
        try {
            endQuickRevive(session);
        } catch (err) {
            reportError(session.userId, "clearing a finished drop", err);
        }
    }, spec.holdSec * 1000);
}

// back to idle: the source draws nothing and a box can be opened again. also the operator's Cancel.
export function endQuickRevive(session: TimerUserSession){
    const qr = getQuickRevive(session);
    const t = slots(session.userId);
    clearTimeout(t.end);
    clearTimeout(t.done);
    t.end = t.done = undefined;
    clearTimeout(t.spread);
    t.spread = undefined;
    clearTimeout(t.call);
    t.call = undefined;
    t.onWin = undefined;
    const wasRunning = qr.phase === "running";
    const tag = qr.spec && qr.spec.dropName ? `DROP — ${qr.spec.dropName}` : qr.spec && qr.spec.kind !== "subpoints" ? qr.spec.title : "QUICK REVIVE";
    qr.phase = "idle";
    qr.spec = null;
    qr.startedAt = 0;
    qr.endsAt = 0;
    qr.goal = 0;
    qr.points = 0;
    qr.resultAt = 0;
    qr.resetAt = 0;
    qr.round = 0;
    qr.roundAt = 0;
    qr.lastChant = -1;
    qr.infected = {};
    qr.names = [];
    qr.pendingNames = [];
    qr.next = 0;
    qr.lastBy = "";
    qr.lastByName = "";
    qr.lastCounter = "";
    qr.counters = [];
    qr.called = "";
    qr.calledName = "";
    qr.callEndsAt = 0;
    qr.callAt = 0;
    qr.turns = {};
    qr.low = 0;
    qr.high = 0;
    qr.lastGuess = null;
    qr.lastGuessBy = "";
    qr.guessAt = 0;
    qr.guesses = 0;
    qr.holder = "";
    qr.holderName = "";
    qr.holderAt = 0;
    qr.passedBy = "";
    qr.votes = {};
    qr.sayers = {};
    if (wasRunning)
        emitTerminal(session.userId, `${tag} — called off.`, true);
    pushQuickRevive(session);
}

// tear down on logout so a phase timer can't fire against a detached session
export function endQuickReviveTimers(userId: number){
    const t = slots(userId);
    clearTimeout(t.end);
    clearTimeout(t.done);
    clearTimeout(t.spread);
    clearTimeout(t.call);
    delete timers[userId];
}
