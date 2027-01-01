import { normalizeGameBoxes } from "./michelinGames";
// the mystery box, shared by the /mysterybox browser source and the dashboard tab that configures it, so what
// the operator sets up is what OBS draws. the settings live on the server — see back/src/mysterybox.ts, whose
// defaults and allowed values these MUST match, or a save would quietly reset a field the dashboard just set.

export const DEFAULT_MYSTERYBOX = {
	enabled: true,
	allowOpening: true,
	cooldownSec: 0,
	command: "mb",
	raygunCommand: "raygun",
	thundergunCommand: "thundergun",
	firstAidCommand: "firstaid",
	fuckYouGunCommand: "fuckyougun",
	iceStaffCommand: "icestaff",
	monkeyCommand: "monkey",
	randomShotMin: 10,
	activeProfile: "",
	grantOnFiresale: true,
	firesaleItems: [] as string[],
	firesaleBoxes: 1,
	giftSubsEnabled: false,
	giftSubsPerBox: 25,
	giftSubsMode: "batch",
	remindUnopened: true,
	remindEveryMin: 60,
	pointsEnabled: false,
	pointsReward: "",
	pointsBoxes: 1,
	music: "",
	volume: 0.7,
	spinSec: 6,
	spinTiles: 20,
	revealHoldSec: 8,
	bgColor: "transparent",
	titleColor: "#ffd400",
	nameColor: "#ffffff",
	prizes: [] as any[],
	quickRevive: {
		seconds: 60,
		points: 10,
		title: "QUICK REVIVE",
		music: "",
		musicVolume: 0.6,
		winSound: "",
		winVolume: 1,
		winText: "REVIVED!",
		failSound: "",
		failVolume: 1,
		failText: "YOU DIED",
		holdSec: 8,
		announce: true,
	},
};

// the quick revive's own settings, tidied exactly as back/src/quickRevive.ts does — same reason as
// canonMysteryBox: this is what the tab compares against to know its draft has landed
export function canonQuickRevive(raw: any) {
	const r = raw && typeof raw === "object" ? raw : {};
	const d = DEFAULT_MYSTERYBOX.quickRevive;
	const vol = (v: any, fallback: number) => Math.min(1, Math.max(0, Number.isFinite(Number(v)) ? Number(v) : fallback));
	const text = (v: any, fallback: string) => (typeof v === "string" ? v.slice(0, 80).trim() : "") || fallback;
	return {
		seconds: numIn(r.seconds, 5, 3600, d.seconds),
		points: numIn(r.points, 1, 100000, d.points),
		title: text(r.title, d.title),
		music: typeof r.music === "string" ? r.music.slice(0, 300) : d.music,
		musicVolume: vol(r.musicVolume, d.musicVolume),
		winSound: typeof r.winSound === "string" ? r.winSound.slice(0, 300) : d.winSound,
		winVolume: vol(r.winVolume, d.winVolume),
		winText: text(r.winText, d.winText),
		failSound: typeof r.failSound === "string" ? r.failSound.slice(0, 300) : d.failSound,
		failVolume: vol(r.failVolume, d.failVolume),
		failText: text(r.failText, d.failText),
		holdSec: numIn(r.holdSec, 1, 60, d.holdSec),
		announce: r.announce === undefined ? d.announce : !!r.announce,
	};
}

export const DEFAULT_PRIZE = {
	name: "",
	profile: "",
	enabled: true,
	weight: 10,
	wonderWeight: 0,
	gag: false,
	image: "",
	sound: "",
	volume: 1,
	blurb: "",
	effect: { kind: "none", seconds: 0, factor: 2, percent: 50, charges: 5, boxes: 2, chants: [] as any[], rounds: 3, rewardSeconds: 300, phrases: [] as string[], answerSeconds: 30, streak: false, winSound: "", winVolume: 1, failSound: "", failVolume: 1, track: "", trackVolume: 0.8, ttsRate: 1, ttsPitch: 1, ttsVolume: 1, sayNames: false, timeoutSeconds: 600, unique: true, topCount: 3, shells: 3, shellImage: "", difficulty: 2, bombGoalSec: 0, bombReward: "time", bombLastBoxes: 0, infectGoal: 5, infectBoxes: 0, shotBoxes: 0, countSound: "", countVolume: 1, boxKind: "mystery", loopSound: "", loopVolume: 0.6, freezeColor: "#5bd5ff", freezePulse: false, eventId: "", box: "", text: "", command: "", giveaway: "" },
};

// how many prizes may fly past the marker on one spin. the spin always takes spinSec, so this is the reel's
// speed rather than its length — more prizes over the same seconds is a faster reel.
export const MIN_SPIN_TILES = 5;
export const MAX_SPIN_TILES = 200;

// every effect a prize can have, in the order the editor lists them. `needs` is what the tab has to ask for
// once that kind is picked — it's why the editor can show one set of inputs per kind without a switch.
export const EFFECT_KINDS: { key: string; label: string; needs: string[]; hint: string }[] = [
	{ key: "none", label: "Nothing (a dud)", needs: [], hint: "Lands, plays its sound, grants nothing. Rarity needs stakes." },
	{ key: "addTime", label: "Add time", needs: ["seconds"], hint: "Goes through the timer's own cap, exactly like a donation." },
	{ key: "removeTime", label: "Take time away", needs: ["seconds"], hint: "Ignored if the timer is at 0 with \"stop at zero\" on." },
	{ key: "pauseTimer", label: "Pause the timer", needs: ["seconds"], hint: "The countdown holds still, then carries on where it left off. Time won during a pause still counts." },
	{ key: "timebomb", label: "Timebomb (freeze chat can chain)", needs: ["seconds", "bombGoal", "bombLast", "loopSound", "freezeColor"], hint: "Freezes the countdown, and every contribution pushes the freeze back out to its full length again. Chat keeps it frozen by chaining subs and donations; it only lets go once they've gone this long without one. Time won during it still counts. Set \"keep it alive\" above 0 to reward chat for holding it that long — time on the timer, or boxes for whoever opened it (paid the moment it gets there; a test spin pays no boxes). \"Last to contribute\" pays whoever's sub, cheer, donation or order was the last before it went off — an anonymous one pays nobody, and resuming the timer by hand isn't it going off." },
	{ key: "timeBoost", label: "Multiply all contributions", needs: ["factor", "seconds", "loopSound"], hint: "A bonfire sale: for this long, every sub, cheer, donation and order grants multiplied time. A typed \"time\" command is left alone, so you can still correct the clock. Overlapping sales take the later end and the bigger multiplier rather than compounding." },
	{ key: "nuke", label: "Nuke chat", needs: ["percent", "seconds"], hint: "Times out a random share of the people who have actually typed in the last 10 minutes. Mods and the broadcaster are left out — Twitch refuses a timeout on them, so counting them would make the share a lie. Needs a bot account with mod powers in chat; until then it reports who it would have hit." },
	{ key: "emp", label: "EMP (no mystery box opening for a while)", needs: ["seconds"], hint: "Knocks the mystery box offline for this long — wonder boxes can still be opened. Anybody trying !mb open is told an EMP is up and how long is left, and the bot says when they're back. Mystery boxes keep being earned and banked as normal. Another EMP while one is up pushes the end out to the later of the two. The dashboard can't open one on somebody's behalf during it either, but Test still works. A server restart ends it early." },
	{ key: "emoteOnly", label: "Emote only (chat goes emote-only for a while)", needs: ["seconds"], hint: "Turns on Twitch's emote-only mode, the same as /emoteonly, and switches it back off when the time is up — even if the server restarts in between. If chat was already emote-only it's left alone, so this never turns off a setting you chose. A second one landing while it runs adds to the time. Mods can still type normally. Needs a bot account with mod powers; a bot authorized before this prize existed needs Re-authorize on the Connections tab once." },
	{ key: "subOnly", label: "Sub only (chat goes subscriber-only for a while)", needs: ["seconds"], hint: "Turns on Twitch's subscriber-only mode, the same as /subscribers, and switches it back off when the time is up — even if the server restarts in between. If chat was already sub-only it's left alone, so this never turns off a setting you chose. A second one landing while it runs adds to the time. Mods and VIPs can still type. Needs a bot account with mod powers; a bot authorized before these prizes existed needs Re-authorize on the Connections tab once." },
	{ key: "raygun", label: "Ray gun (shots to spend later)", needs: ["charges", "seconds"], hint: "Credits the winner with shots they keep and fire whenever they like, with \"!raygun <name>\", timing that person out. A shot that doesn't land — a name nobody has, a mod Twitch refuses — is handed back. Needs a bot account with mod powers." },
	{ key: "thundergun", label: "Thunder gun (20 min shots to spend later)", needs: ["charges"], hint: "The ray gun's big brother, with its own wallet: credits the winner with shots they fire with \"!thundergun <name>\", and every shot is a 20 minute timeout. A shot that doesn't land is handed back. It goes straight through a shield. Needs a bot account with mod powers." },
	{ key: "fuckyougun", label: "Fuck you gun (24 hour shots to spend later)", needs: ["charges"], hint: "The thunder gun, but meaner, with its own wallet: credits the winner with shots they fire with \"!fuckyougun <name>\", and every shot is a 24 hour timeout. A shot that doesn't land is handed back. It goes straight through a shield. Needs a bot account with mod powers." },
	{ key: "firstaid", label: "First aid (kits that end a timeout)", needs: ["charges"], hint: "Credits the winner with first aid kits they use with \"!firstaid <name>\" on somebody who's timed out: the bot swaps their timeout for a 1 second one, so they're back in chat straight away. It doesn't use up the target's shield. It won't work on anybody the fuck you gun hit in the last 24 hours — the medic is told so and keeps the kit. A kit that doesn't work — a name nobody has, a mod — is handed back. Twitch clears the target's recent messages on any timeout, this one included. Needs a bot account with mod powers." },
	{ key: "icestaff", label: "Ice staff (timebomb freezes to use later)", needs: ["charges", "seconds", "bombGoal", "bombLast", "loopSound", "freezeColor"], hint: "Credits the winner with ice staff uses they keep and spend whenever they like with \"!icestaff\" (\"!icestaff count\" says how many they have). Each use sets off exactly what the Timebomb prize does, with the settings here: the countdown freezes, and every contribution pushes the freeze back out to its full length. A \"boxes\" keep-it-alive reward goes to whoever used it. One can't be used while the timer is already frozen or isn't running — they keep it. The uses don't remember which prize they came from, so whatever this prize is set to when one is USED is what it does; to keep the setup without it being won, set both rarities to 0. A test spin credits nobody." },
	{ key: "extraBoxes", label: "More boxes (same kind)", needs: ["boxes"], hint: "Hands the winner more boxes of the kind they just opened (a mystery box pays mystery boxes, a wonder box pays wonder boxes), which they can open straight away — so this one can chain into itself. The odds shown are for a single spin; set the rarity with that in mind. A test spin credits nobody." },
	{ key: "wonderBoxes", label: "Wonder boxes", needs: ["boxes"], hint: "Hands the winner wonder boxes, which they open with the wonder box's own command once this box is done (only one box spins at a time). A test spin credits nobody." },
	{ key: "doubleTime", label: "Double time (next contribution x2)", needs: [], hint: "Banks a double for the winner: the next sub, cheer, donation, membership or order they make is worth twice the time. Stacks with a bonfire sale. Matched by name, so it only works where the platform says who gave it — an anonymous gift can't spend it. Winning it twice banks two. A test spin credits nobody." },
	{ key: "chant", label: "Chant rounds (say a phrase X times for time)", needs: ["chants", "rounds", "reward", "unique", "streak", "loopSound", "countSound", "resultSounds"], hint: "WarioWare-style: each round draws one chant from the list at random — \"say movies 20 times in 60 seconds\" — and clearing it starts the next with a fresh clock. Clear every round and the time goes on the timer through the usual cap; run out of time in any round and it's over. With \"one per person\" on, the number is how many DIFFERENT chatters say it — saying it again doesn't count twice. Off, every chat line that contains the phrase counts once, whoever typed it. With \"in a row\" on, any line that doesn't say it puts the count back to zero (the bot's own lines don't). A test spin runs it for real." },
	{ key: "infection", label: "Infection (@ to spread, then timeouts)", needs: ["seconds", "timeoutSeconds", "infectRewards", "loopSound", "countSound", "endSound"], hint: "The opener is patient zero, announced in chat. Anyone infected can @ someone to infect them — only the first @name in a message counts, and only somebody who has typed in the last 10 minutes can catch it, so pasting a list of names does nothing extra — and the clock and the infected count show on the Mystery Box source. When the time runs out, everyone infected is timed out. Mods and the broadcaster can't catch it — the only way a mod is in it is by opening the box — and are never timed out. Needs a bot account with mod powers; a test spin picks a random recent chatter as patient zero. Box rewards: whoever infects more than the number set here earns the boxes the moment they pass it (once a game), and anybody who lands a ray gun, thunder gun or fuck you gun shot on somebody infected earns the shooter's boxes for each hit. A test spin pays no boxes." },
	{ key: "rollcall", label: "Roll call (answer when called, time per answer)", needs: ["seconds", "answerSeconds", "reward", "phrases", "loopSound", "countSound", "resultSounds"], hint: "For as long as it runs, the bot calls on one chatter at a time — anyone who has typed in the last 10 minutes, but not the bot or the broadcaster — and they have so many seconds to say the phrase (one drawn from the list per call). Answer or not, the next person is called; nobody gets a second turn until everyone around has had one. When it ends, every answer puts the time set here on the timer, through the usual cap. Box opens wait until it's over, like a chant. Needs a bot account to call names in chat; a test spin runs it for real." },
	{ key: "shield", label: "Timeout shield (blocks the bot's timeouts)", needs: ["charges"], hint: "Banks blocks for the winner: the next timeouts the bot would give them — a nuke, a ray gun shot, an infection, a hot potato, a vote — are shrugged off instead, one block each, and chat is told. The thunder gun and the fuck you gun go straight through. Won twice, it stacks. A mod can't be timed out anyway, so a mod's blocks are never spent. A test spin credits nobody." },
	{ key: "potato", label: "Hot potato (@ to pass, holder timed out)", needs: ["seconds", "reward", "timeoutSeconds", "loopSound", "countSound", "endSound"], hint: "The opener is holding the potato. Whoever holds it passes it by @-ing somebody, and every pass puts the time set here on the timer. Whoever is holding it when the clock runs out is timed out. It can't be passed to a mod or the broadcaster (they can't be timed out, and the bot tells the holder so), nor straight back to whoever just passed it — two people batting it back and forth would farm the timer. Needs a bot account with mod powers; a test spin hands it to a random recent chatter." },
	{ key: "cup", label: "Cup and ball (@ whoever is it to steal it, win boxes)", needs: ["seconds", "boxes", "boxKind", "giveaway", "loopSound", "countSound", "winSound"], hint: "The opener is \"it\". Anybody who @s whoever is it steals it and becomes it themselves — the @ has to be the first name in their message, so a pasted list of names doesn't count. Whoever is it when the clock runs out wins the boxes. A test spin starts it on a random recent chatter and gives nobody the boxes. Set a giveaway below and the winner also wins it — logged on the Giveaways tab with the giveaway's name so you can ship it; with a giveaway set, the boxes can be 0." },
	{ key: "algebra", label: "Solve for X (first to solve it wins boxes)", needs: ["seconds", "difficulty", "boxes", "boxKind", "reward", "giveaway", "loopSound", "resultSounds"], hint: "A fresh equation is made up every time — brackets, negatives, x on both sides — and goes up on the Mystery Box source and in chat. The first chatter to type the right x (\"7\", \"x = -3\" and \"x is 7\" all count) wins the boxes, and the time goes on the timer — set either one to 0 to pay only the other. x is always a whole number from -1000 to 1000 (never a small one), so chat can't win by spamming 1 to 10 — they have to solve it. Difficulty 1 keeps x on one side, 2 puts it on both, 3 nests brackets inside brackets. A test spin plays it for real — the time included — but gives nobody the boxes. Set a giveaway below and the winner also wins it — logged on the Giveaways tab with the giveaway's name so you can ship it; with a giveaway set, the boxes can be 0." },
	{ key: "shell", label: "Shell game (pick the right number, win boxes)", needs: ["seconds", "shells", "shellImage", "boxes", "boxKind", "giveaway", "loopSound", "resultSounds"], hint: "The prize is hidden under one of so many shells. Whoever opened the box types a number — 1 to 3 with three shells — within the time, and their first number in range is their pick; it's final. Pick the right one and they win the boxes; anything else anyone says is ignored. The shells show on the Mystery Box source, and the reveal shows where it was. A test spin plays it for real with ANYBODY's number counting, and gives nobody the boxes. Set a giveaway below and the winner also wins it — logged on the Giveaways tab with the giveaway's name so you can ship it; with a giveaway set, the boxes can be 0." },
	{ key: "vote", label: "Vote 'em out (most @'d are timed out)", needs: ["seconds", "topCount", "timeoutSeconds", "loopSound", "countSound", "endSound"], hint: "For as long as it runs, chat votes by @-ing people; the standings show on the Mystery Box source. Votes are counted by how many DIFFERENT people @'d someone, so spamming a name does nothing. A tie goes to whoever got there first. When the clock runs out, the top few are timed out. Mods, the broadcaster and the bot can't be voted for. Needs a bot account with mod powers." },
	{ key: "voteup", label: "Vote 'em up (most @'d wins boxes)", needs: ["seconds", "boxes", "boxKind", "giveaway", "loopSound", "countSound", "winSound"], hint: "Vote 'em out turned round: for as long as it runs, chat votes by @-ing who they want to WIN. Every name in a line gets that person's vote, once each — saying a name again doesn't count twice, and you can't vote for yourself. When the clock runs out, whoever got votes from the most different people wins the boxes (a tie goes to whoever got there first). Mods can win; the broadcaster and the bot can't. A test spin plays it for real but gives nobody the boxes. Set a giveaway below and the winner also wins it — logged on the Giveaways tab with the giveaway's name so you can ship it; with a giveaway set, the boxes can be 0." },
	{ key: "beatemup", label: "Beat 'em up (@ the opener to add to their timeout)", needs: ["seconds", "timeoutSeconds", "reward", "loopSound", "countSound", "endSound"], hint: "Chat beats up whoever opened the box: for as long as it runs, every chatter who @s them lands a hit — once each, however often they say it, and the opener can't hit themselves. Every hit adds the timeout set here to what the opener gets when it's over, and puts the time set here on the timer straight away. A mod or the broadcaster can't be timed out, but the hits and the time still count. A test spin picks somebody who has spoken lately and plays for real — the time included — but times nobody out. Needs a bot account with mod powers." },
	{ key: "monkeybomb", label: "Monkey bomb (type MONKEY to use later)", needs: ["charges", "seconds", "reward", "timeoutSeconds", "loopSound", "countSound", "endSound"], hint: "Credits the winner with monkey bombs they keep and throw whenever they like with \"!monkey\" (\"!monkey count\" says how many they have). A thrown bomb runs for the time set here on the Mystery Box source: every chatter who types MONKEY — once each, anywhere in a message, any case — puts the time set here on the timer straight away, and when it blows they're ALL timed out. Mods and the broadcaster can join in for the time but can't be timed out. It shares the challenge slot with the other games, so it can't be thrown while one of them or a box is on screen — the thrower is told and keeps it. The bombs don't remember which prize they came from, so whatever this prize is set to when one is THROWN is what it does; to keep the setup without it being won, set both rarities to 0. Needs a bot account with mod powers. A test spin credits nobody." },
	{ key: "bff", label: "BFFs (@ each other to pair up, time per pair)", needs: ["seconds", "reward", "loopSound", "countSound", "resultSounds"], hint: "For as long as it runs, chatters pair up: @ somebody, and if they @ you back you're BFFs. Only the first @name in a message counts, asking somebody else replaces your last ask, and once you're in a pair you can't make another. Every pair puts the time set here on the timer as it's made, and every pair shows on the Mystery Box source as it forms. The bot's own lines don't count. A test spin plays it for real, time included." },
	{ key: "weenie", label: "Weenie hunt (nobody say the phrase, for time)", needs: ["seconds", "phrases", "reward", "loopSound", "resultSounds"], hint: "One phrase from the list goes up on the Mystery Box source. If nobody in chat says it before the clock runs out, the time goes on the timer. The first person to say it — anywhere in a message — loses it for everyone, and the source names them. The bot's own lines don't count." },
	{ key: "jukebox", label: "Jukebox (a long track in the background)", needs: ["track"], hint: "Plays one clip through on the Mystery Box source — minutes long is fine — and gets out of the way: boxes keep opening over it, and it ends when the clip does. A second jukebox landing while one plays replaces it." },
	{ key: "schizo", label: "Schizo (chat read aloud)", needs: ["seconds", "tts"], hint: "For this long, every chat line is read out loud on the Mystery Box source in the browser's own built-in voice — no service, no AI, just the machine's text-to-speech. Commands and the bot's own lines are skipped, long lines are cut short, and if chat outruns the voice the oldest lines are dropped so it stays live. Boxes keep opening over it; a second one landing extends the time. In OBS the voice comes out of the system's speech engine, so it lands on the desktop audio device rather than the browser source's own audio track. Testing in an ordinary browser tab? Click the page once first — browsers refuse to speak until they've been clicked; OBS's source has no such rule." },
	{ key: "playEvent", label: "Play an event clip", needs: ["eventId"], hint: "Fires one of your configured events on its own /events source, its delayed command included." },
	{ key: "giveaway", label: "Giveaway (a real prize you ship)", needs: ["giveaway"], hint: "A real prize won on stream: whoever lands it is announced in chat and logged on the Giveaways tab under the giveaway named here (blank = this prize's name), with when they won it and where from, so you can ship it later and tick it off. Works from a mystery box, a wonder box or a drop. A test spin logs nobody." },
	{ key: "textBox", label: "Set a text box", needs: ["box", "text", "seconds"], hint: "Puts words on a /text source. Seconds = how long before whatever was there goes back; 0 keeps them up." },
	{ key: "command", label: "Run a command", needs: ["seconds", "command"], hint: "Waits the seconds set here (0 = straight away), then runs a command exactly as if you'd typed it in the Terminal tab — anything the Terminal takes, e.g. \"time 300\", \"changetext topic \"WINNER\"\", \"raffle start 60\". One per line to run several. {user} becomes whoever opened the box, e.g. \"mb give {user} 2\" or \"board add {user} 1\"; a test spin has nobody to put there, so lines with {user} are skipped on a test. What each line did shows in the Terminal." },
];

// the 4:3 stage every prize is laid out inside, scaled as one to whatever size the OBS source is — the same
// arrangement the firesale source uses, and for the same reason: the art and the type stay in proportion at
// 640x480 and at 1440x1080 alike.
export const STAGE_W = 1000;
export const STAGE_H = 750;

const HEX = /^#[0-9a-fA-F]{6}$/;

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

export function canonPrize(raw: any, i: number) {
	const r = raw && typeof raw === "object" ? raw : {};
	const d = DEFAULT_PRIZE;
	const e = r.effect && typeof r.effect === "object" ? r.effect : {};
	return {
		id: typeof r.id === "string" && r.id ? r.id : `p${i + 1}`,
		name: typeof r.name === "string" ? r.name.slice(0, 60).trim() : d.name,
		profile: typeof r.profile === "string" ? r.profile.slice(0, 60).trim() : d.profile,
		enabled: r.enabled === undefined ? d.enabled : !!r.enabled,
		weight: numIn(r.weight, 0, 1000, d.weight),
		wonderWeight: numIn(r.wonderWeight, 0, 1000, d.wonderWeight),
		gag: !!r.gag,
		image: typeof r.image === "string" ? r.image.slice(0, 300) : d.image,
		sound: typeof r.sound === "string" ? r.sound.slice(0, 300) : d.sound,
		volume: Math.min(1, Math.max(0, Number.isFinite(Number(r.volume)) ? Number(r.volume) : d.volume)),
		blurb: typeof r.blurb === "string" ? r.blurb.slice(0, 120) : d.blurb,
		effect: {
			kind: EFFECT_KINDS.some((k) => k.key === e.kind) ? e.kind : "none",
			seconds: numIn(e.seconds, 0, 24 * 3600, 0),
			factor: Math.min(10, Math.max(1, Number.isFinite(Number(e.factor)) ? Number(e.factor) : 2)),
			percent: numIn(e.percent, 1, 100, 50),
			charges: numIn(e.charges, 1, 99, 5),
			boxes: numIn(e.boxes, 0, 99, 2),
			chants: (Array.isArray(e.chants) ? e.chants : (typeof e.phrase === "string" && e.phrase ? [{ phrase: e.phrase, times: e.times, seconds: e.seconds }] : []))
				.map((c: any) => ({
					phrase: typeof (c && c.phrase) === "string" ? c.phrase.slice(0, 60).trim() : "",
					times: numIn(c && c.times, 1, 10000, 20),
					seconds: numIn(c && c.seconds, 5, 3600, 60),
				}))
				.filter((c: any) => c.phrase)
				.slice(0, 20),
			rounds: numIn(e.rounds, 1, 50, Array.isArray(e.chants) ? 3 : 1),
			rewardSeconds: numIn(e.rewardSeconds, 0, 24 * 3600, 300),
			phrases: Array.isArray(e.phrases)
				? e.phrases
					.map((v: any) => (typeof v === "string" ? v.slice(0, 60).trim() : ""))
					.filter((v: string, j: number, all: string[]) => v && all.indexOf(v) === j)
					.slice(0, 20)
				: [],
			answerSeconds: numIn(e.answerSeconds, 5, 300, 30),
			streak: !!e.streak,
			unique: e.unique === undefined ? true : !!e.unique,
			topCount: numIn(e.topCount, 1, 50, 3),
			shells: numIn(e.shells, 2, 10, 3),
			difficulty: numIn(e.difficulty, 1, 3, 2),
			shellImage: typeof e.shellImage === "string" ? e.shellImage.slice(0, 300) : "",
			bombGoalSec: numIn(e.bombGoalSec, 0, 24 * 3600, 0),
			bombReward: e.bombReward === "boxes" ? "boxes" : "time",
			bombLastBoxes: numIn(e.bombLastBoxes, 0, 99, 0),
			infectGoal: numIn(e.infectGoal, 0, 1000, 5),
			infectBoxes: numIn(e.infectBoxes, 0, 99, 0),
			shotBoxes: numIn(e.shotBoxes, 0, 99, 0),
			countSound: typeof e.countSound === "string" ? e.countSound.slice(0, 300) : "",
			countVolume: Math.min(1, Math.max(0, Number.isFinite(Number(e.countVolume)) ? Number(e.countVolume) : 1)),
			boxKind: e.boxKind === "wonder" || e.boxKind === "michelin" ? e.boxKind : "mystery",
			winSound: typeof e.winSound === "string" ? e.winSound.slice(0, 300) : "",
			winVolume: Math.min(1, Math.max(0, Number.isFinite(Number(e.winVolume)) ? Number(e.winVolume) : 1)),
			failSound: typeof e.failSound === "string" ? e.failSound.slice(0, 300) : "",
			failVolume: Math.min(1, Math.max(0, Number.isFinite(Number(e.failVolume)) ? Number(e.failVolume) : 1)),
			timeoutSeconds: numIn(e.timeoutSeconds, 1, 3600, 600),
			track: typeof e.track === "string" ? e.track.slice(0, 300) : "",
			trackVolume: Math.min(1, Math.max(0, Number.isFinite(Number(e.trackVolume)) ? Number(e.trackVolume) : 0.8)),
			ttsRate: Math.min(2, Math.max(0.5, Number.isFinite(Number(e.ttsRate)) ? Number(e.ttsRate) : 1)),
			ttsPitch: Math.min(2, Math.max(0, Number.isFinite(Number(e.ttsPitch)) ? Number(e.ttsPitch) : 1)),
			ttsVolume: Math.min(1, Math.max(0, Number.isFinite(Number(e.ttsVolume)) ? Number(e.ttsVolume) : 1)),
			sayNames: !!e.sayNames,
			loopSound: typeof e.loopSound === "string" ? e.loopSound.slice(0, 300) : "",
			loopVolume: Math.min(1, Math.max(0, Number.isFinite(Number(e.loopVolume)) ? Number(e.loopVolume) : 0.6)),
			freezeColor: HEX.test(String(e.freezeColor || "").trim()) ? String(e.freezeColor).trim() : "",
			freezePulse: !!e.freezePulse,
			eventId: typeof e.eventId === "string" ? e.eventId.slice(0, 100) : "",
			box: typeof e.box === "string" ? e.box.slice(0, 100) : "",
			text: typeof e.text === "string" ? e.text.slice(0, 500) : "",
			command: typeof e.command === "string" ? e.command.slice(0, 1000) : "",
			giveaway: typeof e.giveaway === "string" ? e.giveaway.slice(0, 80) : "",
		},
	};
}

// the wonder box: a second wheel, earned by firesales, with its own wallet. it draws from the mystery box's
// prize list, using each prize's wonderWeight as its rarity. same rules as
// back/src/mysterybox.ts's normalizeWonderBox. it spins on the /mysterybox source with the mystery box's look.
export const DEFAULT_WONDERBOX = {
	enabled: true,
	allowOpening: true,
	cooldownSec: 0,
	command: "wb",
	activeProfile: "",
	grantOnFiresale: true,
	firesaleItems: [] as string[],
	firesaleBoxes: 1,
	music: "",
	volume: 0.7,
	titleColor: "#c77dff",
	pulseColor: "#b14bff",
};

export function canonWonderBox(raw: any) {
	const r = raw && typeof raw === "object" ? raw : {};
	const d = DEFAULT_WONDERBOX;
	return {
		enabled: r.enabled === undefined ? d.enabled : !!r.enabled,
		allowOpening: r.allowOpening === undefined ? d.allowOpening : !!r.allowOpening,
		cooldownSec: numIn(r.cooldownSec, 0, 3600, d.cooldownSec),
		command: (typeof r.command === "string" ? r.command.trim().replace(/^!/, "").toLowerCase().slice(0, 30) : "") || d.command,
		activeProfile: typeof r.activeProfile === "string" ? r.activeProfile.slice(0, 60).trim() : "",
		grantOnFiresale: r.grantOnFiresale === undefined ? d.grantOnFiresale : !!r.grantOnFiresale,
		firesaleItems: Array.isArray(r.firesaleItems)
			? r.firesaleItems
				.map((v: any) => (typeof v === "string" ? v.slice(0, 200).trim() : ""))
				.filter((v: string, i: number, all: string[]) => v && all.indexOf(v) === i)
				.slice(0, 50)
			: d.firesaleItems,
		firesaleBoxes: numIn(r.firesaleBoxes, 1, 99, d.firesaleBoxes),
		music: typeof r.music === "string" ? r.music.slice(0, 300) : d.music,
		volume: Math.min(1, Math.max(0, Number.isFinite(Number(r.volume)) ? Number(r.volume) : d.volume)),
		titleColor: hexOr(r.titleColor, d.titleColor),
		pulseColor: hexOr(r.pulseColor, d.pulseColor),
	};
}

// the michelin box: hell's slophouse's kitchen events as a third box, on while the game's kitchen is open (twitch
// plays). its item list is always the game's eight events in the game's order. same rules as back/src/michelin.ts's
// normalizeMichelinBox, key for key (the tab compares the two to know its edits have landed).
export const MICHELIN_ITEMS: { id: string, name: string, weight: number, seconds: number, blurb: string, type?: string, charges?: number }[] = [
	{ id: "nyquil", name: "NYQUIL GORDON", weight: 3, seconds: 300, blurb: "Gordon is out cold. The opener runs the pass." },
	{ id: "cursed", name: "CURSED RECIPE", weight: 2, seconds: 180, blurb: "Every order comes out cursed." },
	{ id: "nice", name: "NICE GORDON", weight: 2, seconds: 300, blurb: "Gordon is nice. It's unsettling." },
	{ id: "buzz", name: "BUZZ LIGHTYEAR: SPACE COKE", weight: 2, seconds: 150, blurb: "Buzz sells space coke for $20. !buy" },
	{ id: "extra", name: "EXTRA TIME", weight: 1, seconds: 300, blurb: "The crew gets extra subathon time." },
	{ id: "laxative", name: "LAXATIVE ROUND", weight: 1, seconds: 120, blurb: "Customers bolt for the loo." },
	{ id: "birth", name: "SURPRISE DELIVERY", weight: 1, seconds: 45, blurb: "Somebody is having a baby. Push!" },
	// (HenBasket 2026-12-17) Gordon live on network TV: anything stronger than "bitch" is bleeped. Hell's Slophouse 0.8.9+;
	// an older game refunds the box ("the game has no event called broadcast")
	{ id: "broadcast", name: "LIVE ON NETWORK TV", weight: 2, seconds: 180, blurb: "Gordon is on network TV. Anything stronger than bitch gets bleeped." },
	// (2026-12-18) Head Chef Swap: the opener runs the pass and Gordon cooks for them, paying their last 15 min of tips in 5.
	// Hell's Slophouse 0.8.10+; an older game refunds the box ("the game has no event called swap")
	{ id: "swap", name: "HEAD CHEF SWAP", weight: 2, seconds: 300, blurb: "The opener runs the pass. Gordon cooks for them and pays them their last 15 minutes of tips." },
	// Hell's Slophouse 0.9.9+; an older game refunds the box
	{ id: "purge", name: "THE PURGE", weight: 2, seconds: 90, blurb: "All crime is legal. !steal <name>" },
	{ id: "poison", name: "POISONED PLATE", weight: 2, seconds: 150, blurb: "One of the next six plates is poisoned." },
	{ id: "hostage", name: "HOSTAGE", weight: 2, seconds: 120, blurb: "Cook his dinner or he shoots a customer." },
	{ id: "twogordons", name: "TWO GORDONS", weight: 2, seconds: 150, blurb: "They fight. Chat picks who stays." },
	{ id: "special", name: "SPECIAL OF THE DAY", weight: 2, seconds: 120, blurb: "A customer is missing. Who is on the menu?" },
	{ id: "nuke", name: "NUKE", weight: 1, seconds: 60, blurb: "Every other cook's order tips go to the opener." },
	{ id: "timebomb", name: "TIME BOMB", weight: 1, seconds: 25, blurb: "Every donation resets the fuse. Let it blow and the line goes up." },
	{ id: "potato", name: "HOT POTATO", weight: 1, seconds: 60, blurb: "@ a cook to pass it. Hold it at the end and your tips go to whoever started it." },
	{ id: "raygun", name: "RAY GUN SHOTS", weight: 1, seconds: 0, blurb: "!raygun <name>", type: "weapon", charges: 3 },
	{ id: "thundergun", name: "THUNDER GUN", weight: 1, seconds: 0, blurb: "!thundergun <name>", type: "weapon", charges: 1 },
	{ id: "fuckyougun", name: "FUCK YOU GUN", weight: 1, seconds: 0, blurb: "!fuckyougun <name>", type: "weapon", charges: 1 },
	{ id: "firstaid", name: "FIRST AID", weight: 1, seconds: 0, blurb: "!firstaid <name>", type: "weapon", charges: 2 },
	{ id: "icestaff", name: "ICE STAFF", weight: 1, seconds: 0, blurb: "!icestaff", type: "weapon", charges: 1 },
	{ id: "monkeybomb", name: "MONKEY BOMB", weight: 1, seconds: 0, blurb: "!monkey", type: "weapon", charges: 1 },
	{ id: "shield", name: "PHD FLOPPER", weight: 1, seconds: 0, blurb: "Blocks the next hit on you", type: "weapon", charges: 1 },
];

// same as the timer: what was changed on the other games' lists (michelinGames.ts)
export function canonMichelinBox(raw: any) {
	const r = raw && typeof raw === "object" ? raw : {};
	const list: any[] = Array.isArray(r.prizes) ? r.prizes : [];
	const intIn = (v: any, min: number, max: number, f: number) => {
		const n = Math.trunc(Number(v));
		return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : f;
	};
	const str = (v: any, max: number) => typeof v === "string" ? v.slice(0, max) : "";
	const color = (v: any, f: string) => typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v) ? v : f;
	return {
		enabled: r.enabled === undefined ? true : !!r.enabled,
		mode: ["auto", "on", "off"].includes(r.mode) ? r.mode : "auto",
		allowOpening: r.allowOpening === undefined ? true : !!r.allowOpening,
		cooldownSec: intIn(r.cooldownSec, 0, 3600, 0),
		command: (typeof r.command === "string" ? r.command.trim().replace(/^!/, "").toLowerCase().slice(0, 30) : "") || "mib",
		activeProfile: "",
		giftSubs: r.giftSubs === undefined ? true : !!r.giftSubs,
		music: str(r.music, 300),
		volume: Math.min(1, Math.max(0, Number.isFinite(Number(r.volume)) ? Number(r.volume) : 0.7)),
		titleColor: color(r.titleColor, "#ffffff"),
		pulseColor: color(r.pulseColor, "#e4002b"),
		prizes: MICHELIN_ITEMS.map((item) => {
			const p = list.find((x: any) => x && x.id === item.id) || {};
			return {
				id: item.id,
				profile: "",
				gag: false,
				effect: { kind: "michelin" },
				name: str(p.name, 60).trim() || item.name,
				enabled: p.enabled === undefined ? true : !!p.enabled,
				weight: intIn(p.weight, 0, 1000, item.weight),
				seconds: item.type === "weapon" ? 0 : intIn(p.seconds, 1, 3600, item.seconds),
				type: item.type || "event",
				charges: item.type === "weapon" ? intIn(p.charges, 1, 99, item.charges || 1) : 0,
				image: str(p.image, 300),
				sound: str(p.sound, 300),
				volume: Math.min(1, Math.max(0, Number.isFinite(Number(p.volume)) ? Number(p.volume) : 1)),
				blurb: typeof p.blurb === "string" ? p.blurb.slice(0, 120) : item.blurb,
			};
		}),
		games: normalizeGameBoxes(r.games),
	};
}

// fill in whatever the server left out, so both the source and the dashboard always render a complete config
export function canonMysteryBox(raw: any) {
	const r = raw && typeof raw === "object" ? raw : {};
	const d = DEFAULT_MYSTERYBOX;
	return {
		enabled: r.enabled === undefined ? d.enabled : !!r.enabled,
		allowOpening: r.allowOpening === undefined ? d.allowOpening : !!r.allowOpening,
		cooldownSec: numIn(r.cooldownSec, 0, 3600, d.cooldownSec),
		// trimmed, lowercased and cut to length exactly as the server does — this is the comparison the tab
		// uses to decide whether its draft has landed, so a field the server would tidy up (an uppercase
		// command, a stray space) would otherwise never compare equal and the box would snap back a few
		// seconds after you stopped typing
		command: (typeof r.command === "string" ? r.command.trim().replace(/^!/, "").toLowerCase().slice(0, 30) : "") || d.command,
		raygunCommand: (typeof r.raygunCommand === "string" ? r.raygunCommand.trim().replace(/^!/, "").toLowerCase().slice(0, 30) : "") || d.raygunCommand,
		thundergunCommand: (typeof r.thundergunCommand === "string" ? r.thundergunCommand.trim().replace(/^!/, "").toLowerCase().slice(0, 30) : "") || d.thundergunCommand,
		firstAidCommand: (typeof r.firstAidCommand === "string" ? r.firstAidCommand.trim().replace(/^!/, "").toLowerCase().slice(0, 30) : "") || d.firstAidCommand,
		fuckYouGunCommand: (typeof r.fuckYouGunCommand === "string" ? r.fuckYouGunCommand.trim().replace(/^!/, "").toLowerCase().slice(0, 30) : "") || d.fuckYouGunCommand,
		iceStaffCommand: (typeof r.iceStaffCommand === "string" ? r.iceStaffCommand.trim().replace(/^!/, "").toLowerCase().slice(0, 30) : "") || d.iceStaffCommand,
		monkeyCommand: (typeof r.monkeyCommand === "string" ? r.monkeyCommand.trim().replace(/^!/, "").toLowerCase().slice(0, 30) : "") || d.monkeyCommand,
		randomShotMin: numIn(r.randomShotMin, 1, 60, d.randomShotMin),
		activeProfile: typeof r.activeProfile === "string" ? r.activeProfile.slice(0, 60).trim() : "",
		grantOnFiresale: r.grantOnFiresale === undefined ? d.grantOnFiresale : !!r.grantOnFiresale,
		firesaleItems: Array.isArray(r.firesaleItems)
			? r.firesaleItems
				.map((v: any) => (typeof v === "string" ? v.slice(0, 200).trim() : ""))
				.filter((v: string, i: number, all: string[]) => v && all.indexOf(v) === i)
				.slice(0, 50)
			: d.firesaleItems,
		firesaleBoxes: numIn(r.firesaleBoxes, 1, 99, d.firesaleBoxes),
		giftSubsEnabled: r.giftSubsEnabled === undefined ? d.giftSubsEnabled : !!r.giftSubsEnabled,
		giftSubsPerBox: numIn(r.giftSubsPerBox, 1, 1000, d.giftSubsPerBox),
		giftSubsMode: r.giftSubsMode === "cumulative" ? "cumulative" : "batch",
		remindUnopened: r.remindUnopened === undefined ? d.remindUnopened : !!r.remindUnopened,
		remindEveryMin: numIn(r.remindEveryMin, 5, 24 * 60, d.remindEveryMin),
		pointsEnabled: r.pointsEnabled === undefined ? d.pointsEnabled : !!r.pointsEnabled,
		pointsReward: typeof r.pointsReward === "string" ? r.pointsReward.slice(0, 45).trim() : "",
		pointsBoxes: numIn(r.pointsBoxes, 1, 99, d.pointsBoxes),
		music: typeof r.music === "string" ? r.music.slice(0, 300) : d.music,
		volume: Math.min(1, Math.max(0, Number.isFinite(Number(r.volume)) ? Number(r.volume) : d.volume)),
		spinSec: numIn(r.spinSec, 1, 30, d.spinSec),
		spinTiles: numIn(r.spinTiles, MIN_SPIN_TILES, MAX_SPIN_TILES, d.spinTiles),
		revealHoldSec: numIn(r.revealHoldSec, 1, 60, d.revealHoldSec),
		bgColor: hexOr(r.bgColor, d.bgColor, "transparent"),
		titleColor: hexOr(r.titleColor, d.titleColor),
		nameColor: hexOr(r.nameColor, d.nameColor),
		prizes: (Array.isArray(r.prizes) ? r.prizes : []).map(canonPrize),
		quickRevive: canonQuickRevive(r.quickRevive),
	};
}

// where a prize's art actually lives: a full url is used as-is, a bare filename is one of ours in
// public/prizes. the same split the timer events make between a media-folder file and a link.
export function prizeImageSrc(image: string): string {
	const s = String(image || "").trim();
	if (!s)
		return "";
	return /^https?:\/\//i.test(s) || s.startsWith("/") ? s : `/prizes/${encodeURIComponent(s)}`;
}

// is this prize in the set currently in play? no profile = always; a profile = only while it's selected.
// mirrors inActiveProfile on the server.
export function inActiveProfile(activeProfile: string, prize: any): boolean {
	return !prize.profile || prize.profile === activeProfile;
}

// one prize's chance of being drawn, as a percentage of the pool that's actually in play. this is the number
// that tells the operator what "rarity 1 against three 10s" actually means, which raw weights never do —
// and it has to be against the CURRENT profile, or switching profiles would leave every figure on the tab
// quietly describing a draw that can't happen.
export function prizeOdds(prizes: any[], prize: any, activeProfile = ""): number {
	const live = (p: any) => p.enabled && p.weight > 0 && inActiveProfile(activeProfile, p);
	const total = prizes.reduce((sum, p) => sum + (live(p) ? p.weight : 0), 0);
	if (!total || !live(prize))
		return 0;
	return (prize.weight / total) * 100;
}

// every profile any prize has been put in, for the picker. derived from the prizes rather than kept as its
// own list: a profile with nothing in it does nothing, so naming one on a prize is all it should take to
// create it — and deleting the last prize in a profile should make it go away by itself.
export function prizeProfiles(prizes: any[], activeProfile = ""): string[] {
	const seen = new Set<string>();
	for (const p of prizes)
		if (p.profile)
			seen.add(p.profile);
	if (activeProfile)
		seen.add(activeProfile); // keep a selected-but-now-empty profile visible rather than silently dropping it
	return Array.from(seen).sort((a, b) => a.localeCompare(b));
}

// mm:ss, clamped at zero — shared with the pause countdown on the dashboard
export function countdown(ms: number): string {
	const s = Math.max(0, Math.ceil(ms / 1000));
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
