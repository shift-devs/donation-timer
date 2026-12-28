import { TimerUserSession } from "./types";
import { emitSync, emitTerminal, reportError } from "./bus";
import { logTimerEvent } from "./log";
import { mbSettings, wbSettings, pushMysteryBox } from "./mysterybox";

// box profiles that follow the twitch category: each linked category names the profile to play, and when the
// streamer changes category the mystery and/or wonder box switches to it, exactly as the "Playing" picker would.
//
// the rule that keeps it out of a person's way: a category switches the profile ONCE, when it becomes the
// current one. twitch repeating itself, a reconnect or a restart on the same category does nothing, so a profile
// picked by hand stays until the category next changes. that's why the last category seen is persisted.
//
// michelin boxes have no profiles and aren't touched: whose turn it is stays openBlockedBy's business.
// platforms/twitchCategory.ts is what hears about the category.

export type ProfileBox = "mystery" | "wonder";
const BOXES: ProfileBox[] = ["mystery", "wonder"];
const MAX_LINKS = 100;

const text = (v: any, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const catId = (v: any) => (/^\d{1,20}$/.test(String(v ?? "")) ? String(v) : "");

export function normalizeBoxCategories(raw: any): any {
    const r = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const boxes = r.boxes && typeof r.boxes === "object" ? r.boxes : {};
    const setBy = r.setBy && typeof r.setBy === "object" ? r.setBy : {};
    const links: { id: string, name: string, profile: string }[] = [];
    for (const l of Array.isArray(r.links) ? r.links : []){
        const id = catId(l && l.id);
        // one profile per category: the first link wins
        if (!id || links.some((x) => x.id === id) || links.length >= MAX_LINKS)
            continue;
        links.push({ id, name: text(l.name, 200) || id, profile: text(l.profile, 60) });
    }
    const by = (v: any) => (v && (v.by === "person" || v.by === "category")
        ? { by: v.by, category: text(v.category, 200), at: Number(v.at) || 0 }
        : null);
    return {
        enabled: !!r.enabled,
        // which boxes follow the category
        boxes: { mystery: boxes.mystery === undefined ? true : !!boxes.mystery, wonder: boxes.wonder === undefined ? true : !!boxes.wonder },
        links,
        // a category with no link: keep whatever is playing, or go to this profile
        useDefault: !!r.useDefault,
        defaultProfile: text(r.defaultProfile, 60),
        // the category the streamer is in, as last heard from twitch
        current: { id: catId(r.current && r.current.id), name: text(r.current && r.current.name, 200) },
        // who put each box's profile in play, for the dashboard. null = nobody since this was added
        setBy: { mystery: by(setBy.mystery), wonder: by(setBy.wonder) },
    };
}

function state(session: TimerUserSession): any {
    return session.boxCategories || (session.boxCategories = normalizeBoxCategories(null));
}

// the profile the current category asks this box for. null = it has no say
function wanted(c: any, box: ProfileBox): string | null {
    if (!c.enabled || !c.boxes[box] || !c.current.id)
        return null;
    const link = c.links.find((l: any) => l.id === c.current.id);
    return link ? link.profile : c.useDefault ? c.defaultProfile : null;
}

// put a profile in play on one box. the only place activeProfile is written, by hand or by category.
// a box already spinning has its prize drawn and its reel built, so it finishes on the profile it opened with.
function play(session: TimerUserSession, box: ProfileBox, rawProfile: any, by: "person" | "category"){
    const c = state(session);
    const cfg = box === "wonder" ? wbSettings(session) : mbSettings(session);
    const profile = text(rawProfile, 60);
    const category = by === "category" ? c.current.name || c.current.id : "";
    c.setBy = { ...c.setBy, [box]: { by, category, at: Date.now() } };
    if (cfg.activeProfile === profile)
        return;
    const next = { ...cfg, activeProfile: profile };
    if (box === "wonder")
        session.wonderBoxSettings = next;
    else
        session.mysteryBoxSettings = next;
    const line = `${box === "wonder" ? "Wonder" : "Mystery"} box profile: ${profile || "no profile"} (${by === "category" ? `Twitch category ${category}` : "picked by hand"})`;
    console.log(`${session.name}: ${line}`);
    emitTerminal(session.userId, line, true);
    try {
        logTimerEvent(session, line, session.endTime, session.endTime); // a line in the log; the clock isn't touched
    } catch (err) {
        reportError(session.userId, "logging a box profile switch", err);
    }
    pushMysteryBox(session);
}

// the "Playing" picker on the Mystery Box and Wonder Box tabs
export function pickBoxProfile(session: TimerUserSession, box: any, profile: any){
    if (BOXES.includes(box))
        play(session, box, profile, "person");
}

// twitch says this is the category now
export function noteCategory(session: TimerUserSession, rawId: any, rawName: any){
    const id = catId(rawId);
    // no category at all (cleared, or never set) isn't a category to act on: whatever is playing stays
    if (!id || session.loggedOut)
        return;
    const c = state(session);
    const name = text(rawName, 200) || id;
    if (c.current.id === id){
        if (c.current.name !== name){
            c.current = { id, name };
            emitSync(session.userId);
        }
        return;
    }
    c.current = { id, name };
    for (const box of BOXES){
        const profile = wanted(c, box);
        if (profile !== null)
            play(session, box, profile, "category");
    }
    emitSync(session.userId);
}

// the dashboard changing the links or the switches. merged, so one field can be sent alone. where the change
// alters what the category we're in right now asks for (switching it on, linking this category), it applies now
// rather than at the next change; any other edit leaves a hand-picked profile alone.
export function setBoxCategories(session: TimerUserSession, raw: any){
    const patch = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const old = state(session);
    const next = normalizeBoxCategories({
        ...old, ...patch,
        boxes: { ...old.boxes, ...(patch.boxes || {}) },
        // what twitch said and who switched last are the server's to know
        current: old.current, setBy: old.setBy,
    });
    session.boxCategories = next;
    for (const box of BOXES){
        const profile = wanted(next, box);
        if (profile !== null && profile !== wanted(old, box))
            play(session, box, profile, "category");
    }
}
