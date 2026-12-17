import { TimerEvent } from "./types";

// the command taxonomy mirrors the Time Per Action rate keys, one entry per triggerable unit.
// grammar: "<platform> <action> [qty]"  |  "time <seconds>"  |  "help"
type Kind = "sub" | "bits" | "money" | "member";
const SPEC: { [platform: string]: { [action: string]: Kind } } = {
    twitch: { sub_t1: "sub", sub_t2: "sub", sub_t3: "sub", bits: "bits" },
    streamlabs: { donation: "money", merch: "money" },
    youtube: {
        superchat: "money", supersticker: "money",
        membership_enjoyer: "member", membership_full: "member", membership_quickster: "member",
        membership_gift_enjoyer: "member", membership_gift_full: "member", membership_gift_quickster: "member",
    },
    fourthwall: { order: "money", donation: "money", membership: "member" },
    kick: { subscription: "member", gift: "member" },
};

// text-box commands don't grant time at all — they set the words on a /text browser source — but they ride this
// same parser so chat and the terminal keep one grammar and one place that decides what a command means.
const TEXT_VERBS = ["changetext", "settext"];

// the firesale giveaway overlay. normally fourthwall's chat announcement drives it start to finish; this is the
// manual handle for a rehearsal, a missed announcement, or killing a run that's still on screen.
const FIRESALE_ACTIONS = ["start", "stop", "draw", "winner"];

// the raffle the streamer runs themselves: start it with the tab's settings (optionally a different length),
// close entries and draw, or clear it
const RAFFLE_ACTIONS = ["start", "draw", "stop"];

// the mystery box. "open" and "count" are what chat uses on itself; the rest are the operator's handles —
// handing out a box the firesale hook missed, taking back one given by mistake, or rehearsing a prize.
// "revive" starts the quick revive challenge with the settings on the tab; "revive stop" calls it off.
const MB_ACTIONS = ["open", "count", "give", "take", "stop", "test", "revive"];

// drops: put one up by hand (a fair draw, a named reward, or a draw from a named pool), rehearse one without chat, call one off, clear
// the ones waiting for the overlay, or see where the hour stands. "drop" on its own is "drop now".
const DROP_ACTIONS = ["now", "test", "stop", "clear", "status"];

// the box leaderboard: wipe it, or fix someone's count by hand
const BOARD_ACTIONS = ["reset", "add", "take", "set"];

// twitch chat lowercases and strips non-ascii before parsing, which is right for "<platform> <action> <qty>" and
// wrong for prose a mod typed — the adapter asks this first so it knows to take a text command off the raw line.
export function isTextCommand(text: string): boolean {
    return TEXT_VERBS.includes((text || "").trim().split(/\s+/)[0].toLowerCase());
}

// pull one argument off the front: a "quoted phrase" if it opens with a quote, else the next word.
function takeArg(s: string): { arg: string, rest: string } {
    const t = s.trimStart();
    if (t.startsWith('"')){
        const end = t.indexOf('"', 1);
        if (end !== -1)
            return { arg: t.slice(1, end).trim(), rest: t.slice(end + 1).trimStart() };
    }
    const sp = t.search(/\s/);
    if (sp === -1)
        return { arg: t, rest: "" };
    return { arg: t.slice(0, sp), rest: t.slice(sp + 1).trimStart() };
}

// the text itself is the whole rest of the line, so quotes around it are optional — they only matter when it
// has leading/trailing spaces worth keeping
function unquote(s: string): string {
    const t = s.trim();
    return t.length >= 2 && t.startsWith('"') && t.endsWith('"') ? t.slice(1, -1) : t;
}

export function commandHelp(): string {
    const lines = ["Commands:  <platform> <action> [qty]   |   time <seconds>   |   changetext <box> \"text\"   |   firesale <action>   |   raffle <action>   |   mb <action>   |   drop <action>   |   board <action>   |   help"];
    for (const p of Object.keys(SPEC))
        lines.push(`  ${p}: ${Object.keys(SPEC[p]).join(", ")}`);
    lines.push("  qty = dollars for money, count for subs/bits/members (subs & members default to 1)");
    lines.push("  changetext puts words on a /text browser source, e.g. changetext topic \"speedruns all night\" — type \\n for a line break");
    lines.push("  firesale: start [seconds], stop, draw, winner <name> — the giveaway overlay, normally started by Fourthwall");
    lines.push("  raffle: start [seconds], draw, stop — the raffle on the Raffle tab (0 seconds = open until drawn)");
    lines.push("    start also takes overrides for that one raffle: winners=3 boxes=2 (0 = none) kind=wonder (or mystery) title=\"BIG RAFFLE\" prize=\"Signed poster\"");
    lines.push("  mb: open <name>, count <name>, give <name> [n], take <name> [n], stop, test [prize] — mystery boxes");
    lines.push("  mb revive [stop] — start (or call off) the quick revive: chat races the clock for sub points");
    lines.push("  wb: open <name>, count <name>, give <name> [n], take <name> [n], stop, test [prize] — wonder boxes");
    lines.push("  mib: the same again for Michelin boxes (Hell's Slophouse's kitchen events)");
    lines.push("  drop [now] [reward|pool], test [reward|pool], stop, clear, status — drops (now = for real, test = no chat, a pool's name draws from that pool, clear = empty the queue)");
    lines.push("  board: reset, add <name> [n], take <name> [n], set <name> <n> — the box leaderboard (quote a name with spaces)");
    return lines.join("\n");
}

// parse a command line into a manual TimerEvent (so it shares rates + the cap with chat), a text-box change, or
// an error/help.
export function parseCommand(text: string): { event?: TimerEvent; text?: { box: string, text: string }; firesale?: { action: string, seconds: number, name: string }; raffle?: { action: string, overrides?: any }; mb?: { action: string, name: string, count: number, kind?: "mystery" | "wonder" | "michelin" }; drop?: { action: string, name: string }; board?: { action: string, name: string, count: number }; error?: string; help?: string } {
    const raw = (text || "").trim();
    if (!raw)
        return { error: "Empty command. Type 'help'." };
    const parts = raw.split(/\s+/);
    const head = parts[0].toLowerCase();
    const label = `Command: ${raw}`;

    if (head === "help")
        return { help: commandHelp() };

    if (TEXT_VERBS.includes(head)){
        // phone keyboards autocorrect quotes into curly ones — take those for the quotes the mod meant, rather
        // than leaving a stray “ on stream
        const { arg: box, rest } = takeArg(raw.slice(parts[0].length).replace(/[“”]/g, '"'));
        if (!box)
            return { error: `Usage: ${head} <box name> "text here"` };
        return { text: { box, text: unquote(rest) } };
    }

    if (head === "firesale") {
        const action = (parts[1] || "").toLowerCase();
        if (!FIRESALE_ACTIONS.includes(action))
            return { error: `Usage: firesale ${FIRESALE_ACTIONS.join(" | ")} — e.g. "firesale start 180".` };
        if (action === "winner" && !parts[2])
            return { error: `Usage: firesale winner <name>` };
        // start takes an optional length; anything else is ignored so "firesale stop" can't be tripped up by
        // a stray word after it
        const seconds = action === "start" && parts[2] !== undefined ? Number(parts[2]) : 0;
        if (action === "start" && parts[2] !== undefined && !Number.isFinite(seconds))
            return { error: `Usage: firesale start [seconds]` };
        return { firesale: { action, seconds: Number.isFinite(seconds) ? seconds : 0, name: (parts[2] || "").replace(/^@/, "") } };
    }

    if (head === "raffle") {
        const action = (parts[1] || "").toLowerCase();
        if (!RAFFLE_ACTIONS.includes(action))
            return { error: `Usage: raffle ${RAFFLE_ACTIONS.join(" | ")} — e.g. "raffle start 120".` };
        if (action !== "start")
            return { raffle: { action } };
        // everything after "start": an optional bare number of seconds, then key=value overrides, a value in
        // "quotes" when it has spaces. taken off the raw text so a prize keeps its capitals from the terminal.
        const rest = raw.replace(/^\s*\S+\s+\S+\s*/, "").replace(/[“”]/g, '"');
        const overrides: any = {};
        const bad: string[] = [];
        const re = /(\w+)=(?:"([^"]*)"|(\S+))|(\S+)/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(rest))){
            if (m[4] !== undefined){
                const n = Number(m[4]);
                if (Number.isFinite(n) && overrides.seconds === undefined)
                    overrides.seconds = n;
                else
                    bad.push(m[4]);
                continue;
            }
            const key = m[1].toLowerCase();
            const val = m[2] !== undefined ? m[2] : m[3];
            if (key === "seconds" || key === "secs" || key === "time")
                overrides.seconds = Number(val);
            else if (key === "winners")
                overrides.winners = Number(val);
            else if (key === "boxes"){
                // boxes=0 turns them off for this raffle; any other number turns them on at that many each
                const n = Number(val);
                if (Number.isFinite(n)){
                    overrides.giveBoxes = n > 0;
                    if (n > 0)
                        overrides.boxesPerWinner = n;
                }
            }
            else if (key === "kind" || key === "boxkind"){
                // which kind of box the winners get: mystery or wonder
                const k = String(val).toLowerCase();
                if (k === "mystery" || k === "wonder" || k === "michelin")
                    overrides.boxKind = k;
                else
                    bad.push(m[0]);
            }
            else if (key === "title")
                overrides.title = val;
            else if (key === "prize")
                overrides.prize = val;
            else
                bad.push(m[0]);
        }
        if (bad.length)
            return { error: `raffle start: didn't understand ${bad.join(", ")}. Try: raffle start 120 winners=3 boxes=1 kind=wonder prize="Signed poster"` };
        return { raffle: { action, overrides } };
    }

    // "wb" is the wonder box: the same actions, on its own prizes and wallet. "mib" the michelin box.
    if (head === "mb" || head === "wb" || head === "mib") {
        const action = (parts[1] || "").toLowerCase();
        if (!MB_ACTIONS.includes(action))
            return { error: `Usage: ${head} ${MB_ACTIONS.join(" | ")} — e.g. "${head} give someone 2".` };
        // every action but stop/test names somebody (or, from chat, defaults to whoever typed it)
        if (["give", "take"].includes(action) && !parts[2])
            return { error: `Usage: ${head} ${action} <name> [count]` };
        const count = parts[3] !== undefined ? Number(parts[3]) : 1;
        if (!Number.isFinite(count))
            return { error: `Usage: ${head} ${action} <name> [count]` };
        return { mb: { action, name: (parts[2] || "").replace(/^@/, ""), count, kind: head === "wb" ? "wonder" : head === "mib" ? "michelin" : "mystery" } };
    }

    if (head === "drop") {
        const first = (parts[1] || "").toLowerCase();
        const action = DROP_ACTIONS.includes(first) ? first : "now";
        // the reward is the rest of the line, so a name with spaces needs no quotes
        const rest = DROP_ACTIONS.includes(first) ? raw.replace(/^\s*\S+\s+\S+\s*/, "") : raw.replace(/^\s*\S+\s*/, "");
        const name = unquote(rest.replace(/[“”]/g, '"'));
        if (name && !["now", "test"].includes(action))
            return { error: `Usage: drop ${action}` };
        return { drop: { action, name } };
    }

    if (head === "board") {
        const action = (parts[1] || "").toLowerCase();
        if (!BOARD_ACTIONS.includes(action))
            return { error: `Usage: board ${BOARD_ACTIONS.join(" | ")} — e.g. "board add someone 2".` };
        if (action === "reset")
            return { board: { action, name: "", count: 0 } };
        // fourthwall checkout names can have spaces, so the name may be "quoted"
        const rest = raw.replace(/^\s*\S+\s+\S+\s*/, "").replace(/[“”]/g, '"');
        const { arg, rest: after } = takeArg(rest);
        const name = arg.replace(/^@/, "");
        const usage = action === "set" ? `Usage: board set <name> <count>` : `Usage: board ${action} <name> [count]`;
        if (!name || (action === "set" && !after.trim()))
            return { error: usage };
        const count = after.trim() ? Number(after.trim()) : 1;
        if (!Number.isFinite(count))
            return { error: usage };
        return { board: { action, name, count } };
    }

    if (head === "time") {
        const seconds = Number(parts[1]);
        if (!Number.isFinite(seconds))
            return { error: "Usage: time <seconds>" };
        return { event: { platform: "twitch", kind: "time", seconds, manual: true, label } };
    }

    const platform = head;
    const action = (parts[1] || "").toLowerCase();
    const spec = SPEC[platform];
    if (!spec)
        return { error: `Unknown platform "${platform}". Try: ${Object.keys(SPEC).join(", ")}, or time / help.` };
    const kind = spec[action];
    if (!kind)
        return { error: `Unknown ${platform} action "${action}". Try: ${Object.keys(spec).join(", ")}.` };

    const qtyGiven = parts[2] !== undefined;
    const qty = Number(parts[2]);

    if (kind === "sub") {
        const tier = parseInt(action.slice("sub_t".length), 10);
        const count = qtyGiven ? qty : 1;
        if (!Number.isFinite(count))
            return { error: `Usage: ${platform} ${action} [count]` };
        return { event: { platform: platform as any, kind: "sub", tier, count, manual: true, label } };
    }
    if (kind === "member") {
        const count = qtyGiven ? qty : 1;
        if (!Number.isFinite(count))
            return { error: `Usage: ${platform} ${action} [count]` };
        return { event: { platform: platform as any, kind: "member", unit: action, count, manual: true, label } };
    }
    if (kind === "bits") {
        if (!qtyGiven || !Number.isFinite(qty))
            return { error: `Usage: ${platform} bits <amount>` };
        return { event: { platform: platform as any, kind: "bits", bits: qty, manual: true, label } };
    }
    // money
    if (!qtyGiven || !Number.isFinite(qty))
        return { error: `Usage: ${platform} ${action} <dollars>` };
    return { event: { platform: platform as any, kind: "money", unit: action, usd: qty, manual: true, label } };
}
