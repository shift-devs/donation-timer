import fs from "fs";
import { TimerUserSession } from "../types";

// a record of every kick redemption the timer dealt with and everything that could explain a wrong one: when it was
// redeemed, who by, how it was found, what it did to the clock, whether kick accepted it, settings changes, outages.
// one json object per line. on the host it's back/kick-redemptions.log, and the Connections tab can download it.
// no keys, tokens or sign-in addresses go in here: it's made to be handed to somebody.
export const KICK_LOG = { file: "kick-redemptions.log", max: 5 * 1024 * 1024 }; // then it moves to .1; tests repoint it
const SEND_MAX = 1024 * 1024;

// written straight away rather than queued, so lines stay in order and a crash right after can't lose one
export function kickLog(session: TimerUserSession, event: string, details: any = {}){
    const line = JSON.stringify({ t: new Date().toISOString(), user: session.name, event, ...details }) + "\n";
    try {
        let size = 0;
        try { size = fs.statSync(KICK_LOG.file).size; } catch {}
        if (size + line.length > KICK_LOG.max)
            fs.renameSync(KICK_LOG.file, KICK_LOG.file + ".1");
        fs.appendFileSync(KICK_LOG.file, line);
    } catch (err: any) {
        console.log("Failed to write the Kick log:", err && err.message);
    }
}

// this streamer's lines, oldest first; the newest megabyte if there's more than that
export function readKickLog(session: TimerUserSession): string {
    let text = "";
    for (const f of [KICK_LOG.file + ".1", KICK_LOG.file])
        try { text += fs.readFileSync(f, "utf8"); } catch {}
    const mine = text.split("\n").filter((l) => {
        try { return JSON.parse(l).user === session.name; } catch { return false; }
    });
    let size = 0;
    let from = mine.length;
    while (from > 0 && size + mine[from - 1].length + 1 <= SEND_MAX)
        size += mine[--from].length + 1;
    return mine.slice(from).map((l) => l + "\n").join("");
}
