// hell's slophouse's other games and the michelin boxes each of them has. the kitchen's own list is MICHELIN_ITEMS; here is
// what the same prizes are called and do in the other games, and the ones only that game has (own). the list is the game's
// (BOX_GAMES in its src/box-list.mjs): copy it over when a box is added there. an id is used by one game only, unless
// it's one of the kitchen's.
//
// THE SAME FILE is in back/src and front/src (the tab has to show what the timer does); a test keeps them equal.

export type GameBox = { id: string, name: string, seconds: number, blurb: string, own?: boolean };
export const BOX_GAMES: { [game: string]: { title: string, boxes: GameBox[] } } = {
    gta: { title: "Grand Theft Slop", boxes: [
        { id: "nyquil", name: "NYQUIL IN THE COFFEE", seconds: 90, blurb: "Nobody can aim at you. Every person down +$3" },
        { id: "cursed", name: "CURSED ROAD", seconds: 60, blurb: "Something is in the way on every road. Right answer +$5" },
        { id: "nice", name: "GORDON BRIBED THE COPS", seconds: 90, blurb: "No police at all. Everything you steal +$2" },
        { id: "buzz", name: "BUZZ PAYS DOUBLE", seconds: 90, blurb: "Everything you steal +$3, and Buzz is always on the map" },
        { id: "laxative", name: "LAXATIVE ROUND", seconds: 90, blurb: "They all have to go, right now. Every person down +$3" },
        { id: "birth", name: "SURPRISE DELIVERY", seconds: 90, blurb: "Gas bottles keep turning up. Blow one up for $4" },
        { id: "broadcast", name: "LIVE ON THE NEWS", seconds: 90, blurb: "The police saw it on TV. Every cop down +$5" },
        { id: "swap", name: "THE OPENER DRIVES", seconds: 90, blurb: "The opener takes the wheel and gets $1 for everything the others steal" },
        { id: "purge", name: "THE PURGE", seconds: 90, blurb: "No police, and they keep coming out. Every person down +$2" },
        { id: "poison", name: "POISONED STASH", seconds: 90, blurb: "Break a door or window and they all drop. Go in and grab for $3" },
        { id: "hostage", name: "HOSTAGE", seconds: 90, blurb: "Two of them hold somebody from the crew. Shoot both and everybody who helped gets $6" },
        { id: "twogordons", name: "TWO GASSYS", seconds: 90, blurb: "Two of him, and they can take a lot. Drop one for $6" },
        { id: "special", name: "SPECIAL OF THE DAY", seconds: 90, blurb: "Buzz wants one certain thing: +$8. Everything else +$1" },
        { id: "nuke", name: "NUKE", seconds: 90, blurb: "Everybody outside goes up, twice. +$3 each for the whole car" },
        { id: "timebomb", name: "TIME BOMB", seconds: 90, blurb: "Keep hitting things or it goes off. Still ticking at the end: +$8" },
        { id: "potato", name: "HOT POTATO", seconds: 90, blurb: "Whoever has the grenade: shoot something! +$5" },
        { id: "chopper", name: "NEWS CHOPPER DROP", seconds: 90, blurb: "A rocket for everybody in the car. Hit something with it for $4", own: true },
        { id: "jackpot", name: "ARMOURED DOOR", seconds: 90, blurb: "One door takes a lot of shots. $6 for everybody who hit it", own: true },
        { id: "hydraulics", name: "LOWRIDER", seconds: 90, blurb: "Nothing can hurt the car. Duck a shot for $4", own: true },
    ] },
    slopmon: { title: "Slopmon", boxes: [
        { id: "nyquil", name: "NYQUIL GORDON", seconds: 90, blurb: "Rivals have a 40% chance to sleep through each turn; every vote +$1" },
        { id: "cursed", name: "CURSED MOVES", seconds: 90, blurb: "Every fighter gets a random move; every vote +$3" },
        { id: "nice", name: "NICE GORDON", seconds: 90, blurb: "Your side heals a little each turn; every vote +$1" },
        { id: "buzz", name: "SPACE COKE", seconds: 90, blurb: "Your next hit is charged; every vote +$2" },
        { id: "laxative", name: "LAXATIVE ROUND", seconds: 90, blurb: "Gas moves hit harder; every vote +$1" },
        { id: "birth", name: "SURPRISE DELIVERY", seconds: 90, blurb: "Somebody new fights on your side; every vote +$2" },
        { id: "broadcast", name: "LIVE ON NETWORK TV", seconds: 90, blurb: "Everyone who votes in time earns +$3" },
        { id: "swap", name: "BODY SWAP", seconds: 90, blurb: "All your fighters turn into somebody else; every vote +$2" },
        { id: "purge", name: "THE PURGE", seconds: 90, blurb: "Both sides hit twice as hard; every vote +$3" },
        { id: "poison", name: "POISONED RIVALS", seconds: 90, blurb: "Every rival loses health each turn; every vote +$1" },
        { id: "hostage", name: "HOSTAGE", seconds: 90, blurb: "One rival hides behind a hostage: only hurt when half of you aim at them. Aiming there +$4" },
        { id: "twogordons", name: "TWO GORDONS", seconds: 90, blurb: "One more tough rival. Win this fight for +$8 each" },
        { id: "special", name: "SPECIAL OF THE DAY", seconds: 90, blurb: "Moves of one type earn +$6 each" },
        { id: "nuke", name: "NUKE", seconds: 90, blurb: "Every rival takes a big hit now and again halfway; every vote +$1" },
        { id: "timebomb", name: "TIME BOMB", seconds: 90, blurb: "There is a bomb on one rival. Every hit on them makes the blast bigger, +$2 a vote" },
        { id: "potato", name: "HOT POTATO", seconds: 90, blurb: "Whoever is hit last each turn gets burnt by the potato; every vote +$2" },
        { id: "evolve", name: "EVOLUTION", seconds: 90, blurb: "The opener fights stronger until this fight ends; every vote +$1", own: true },
        { id: "legendary", name: "LEGENDARY", seconds: 90, blurb: "Your side gets a full heal; every vote +$4", own: true },
        { id: "rematch", name: "REMATCH CASE", seconds: 90, blurb: "Lose this fight and you get to do it again, with +$5 each", own: true },
    ] },
    fnag: { title: "Five Nights at Gordon's", boxes: [
        { id: "nyquil", name: "NYQUIL GORDON", seconds: 90, blurb: "Threats move slowly. Save them for +$2." },
        { id: "cursed", name: "CURSED CAMERAS", seconds: 90, blurb: "The cameras go where they want. Type !cam: every one you find pays +$3." },
        { id: "nice", name: "NICE GORDON", seconds: 90, blurb: "Wrong words are free. Every save pays +$2." },
        { id: "buzz", name: "SPACE COKE", seconds: 90, blurb: "Batteries refill fast. Every save pays +$2." },
        { id: "laxative", name: "LAXATIVE ROUND", seconds: 90, blurb: "Gassy keeps coming. Stop him for +$4." },
        { id: "birth", name: "SURPRISE DELIVERY", seconds: 90, blurb: "A pair of threats sets out. Every save pays +$4." },
        { id: "broadcast", name: "LIVE ON NETWORK TV", seconds: 90, blurb: "Threats reveal themselves. Every save pays +$2." },
        { id: "swap", name: "HEAD GUARD", seconds: 90, blurb: "The opener earns +$1 from every other save." },
        { id: "purge", name: "THE PURGE", seconds: 90, blurb: "More threats walk at once. Every save pays +$4." },
        { id: "poison", name: "POISONED BAIT", seconds: 90, blurb: "They ate the bait. Stop one before the last camera on its way for +$4, after that +$1." },
        { id: "hostage", name: "HOSTAGE", seconds: 90, blurb: "A camera is held hostage: type !fix. Everybody who helps gets +$6." },
        { id: "twogordons", name: "TWO GORDONS", seconds: 90, blurb: "One of them is not Gordon. Stop him for +$6." },
        { id: "special", name: "SPECIAL OF THE DAY", seconds: 90, blurb: "One of them is wanted tonight. Stop that one for +$8." },
        { id: "nuke", name: "NUKE", seconds: 90, blurb: "Everybody in the building is gone. The whole crew gets +$3." },
        { id: "timebomb", name: "TIME BOMB", seconds: 90, blurb: "A few saves before the time is up. Everybody who helped gets +$6." },
        { id: "potato", name: "HOT POTATO", seconds: 90, blurb: "Nobody may save twice in a row. When it is your turn, a save pays +$4." },
        { id: "generator", name: "BACKUP GENERATOR", seconds: 90, blurb: "All cameras work and none can break. Every save pays +$2.", own: true },
        { id: "sixam", name: "EARLY SHIFT", seconds: 90, blurb: "Every save pays the whole crew +$2.", own: true },
        { id: "jumpscare", name: "JUMPSCARE INSURANCE", seconds: 90, blurb: "Missing one costs nothing and pays the crew +$3. A save pays +$2.", own: true },
    ] },
    crack: { title: "Hell's Crackhouse", boxes: [
        { id: "nyquil", name: "NYQUIL GORDON", seconds: 90, blurb: "Gordon can barely stand. No police, every order +$2" },
        { id: "cursed", name: "CURSED BATCH", seconds: 90, blurb: "Something is wrong with this batch. Every order +$3" },
        { id: "nice", name: "NICE GORDON", seconds: 90, blurb: "Gordon loves everything. No police, every order +$2" },
        { id: "buzz", name: "BUZZ'S COKE DEAL", seconds: 90, blurb: "Buzz is dropping in. Every order +$4" },
        { id: "laxative", name: "LAXATIVE ROUND", seconds: 90, blurb: "Nobody is safe. Every order +$2" },
        { id: "birth", name: "SURPRISE DELIVERY", seconds: 90, blurb: "Look up! Every order +$3" },
        { id: "broadcast", name: "LIVE ON NETWORK TV", seconds: 90, blurb: "Somebody wears a wire: !frisk # for $6" },
        { id: "swap", name: "HEAD DEALER SWAP", seconds: 90, blurb: "The opener runs the house: +$1 from every order" },
        { id: "purge", name: "THE PURGE", seconds: 90, blurb: "No police. !shoot for $5, every order +$2" },
        { id: "poison", name: "POISONED BATCH", seconds: 90, blurb: "The whole batch is poisoned. Sell it! +$3" },
        { id: "hostage", name: "HOSTAGE", seconds: 90, blurb: "The police are outside! !flush for $6" },
        { id: "twogordons", name: "TWO GORDONS", seconds: 90, blurb: "A second one is coming. Every order +$2" },
        { id: "special", name: "SPECIAL OF THE DAY", seconds: 90, blurb: "One drug pays +$8 an order, the rest +$1" },
        { id: "nuke", name: "NUKE", seconds: 90, blurb: "Take cover! Every order +$3" },
        { id: "timebomb", name: "TIME BOMB", seconds: 90, blurb: "Whoever has it: !throw for $5" },
        { id: "potato", name: "HOT POTATO", seconds: 90, blurb: "Whoever has it: !throw for $5" },
        { id: "abduction", name: "ALIEN ABDUCTION", seconds: 90, blurb: "Something is over the roof. Every order +$3", own: true },
        { id: "zoo", name: "ZOO ESCAPE", seconds: 90, blurb: "Everything got out. !stomp the rats for $5, every order +$2", own: true },
        { id: "fightnight", name: "FIGHT NIGHT", seconds: 90, blurb: "Everybody is swinging. Every order +$3", own: true },
    ] },
    gassysim: { title: "Gassy Sim", boxes: [
        { id: "nyquil", name: "NYQUIL GASSY", seconds: 90, blurb: "Gassy can barely stand. Every answer +$2" },
        { id: "cursed", name: "CURSED BATCH", seconds: 90, blurb: "The freezer is breathing. Every answer +$3" },
        { id: "nice", name: "NICE GASSY", seconds: 90, blurb: "Gassy brought Carl a present. Every answer +$2" },
        { id: "buzz", name: "BUZZ'S COKE DEAL", seconds: 90, blurb: "Frylock has a deal on beans. Every answer +$4" },
        { id: "laxative", name: "LAXATIVE ROUND", seconds: 90, blurb: "Gassy cannot shut it off. Every answer +$2" },
        { id: "birth", name: "SURPRISE DELIVERY", seconds: 90, blurb: "Something heavy is coming down. Every answer +$3" },
        { id: "broadcast", name: "LIVE ON NETWORK TV", seconds: 90, blurb: "Carl is hiding the live feed. Every answer +$2" },
        { id: "swap", name: "HEAD DEALER SWAP", seconds: 90, blurb: "The opener runs the bar. Every answer +$2" },
        { id: "purge", name: "THE PURGE", seconds: 90, blurb: "Krabs has lined up a chair shot. Every answer +$2" },
        { id: "poison", name: "POISONED BATCH", seconds: 90, blurb: "That pint is turning green. Every answer +$3" },
        { id: "hostage", name: "HOSTAGE", seconds: 90, blurb: "Carl has Gassy cornered by the toilet. Every answer +$2" },
        { id: "twogordons", name: "TWO GASSYS", seconds: 90, blurb: "Two Gassys. One freezer. Every answer +$2" },
        { id: "special", name: "SPECIAL OF THE DAY", seconds: 90, blurb: "Today’s special is beans. Every answer +$1" },
        { id: "nuke", name: "NUKE", seconds: 90, blurb: "Pressure is building in the freezer. Every answer +$3" },
        { id: "timebomb", name: "TIME BOMB", seconds: 90, blurb: "The case is ticking. Every answer +$2" },
        { id: "potato", name: "HOT POTATO", seconds: 90, blurb: "Hank tossed you a hot jar. Every answer +$2" },
        { id: "beanfeast", name: "BEAN FEAST", seconds: 90, blurb: "All the beans must go. Every answer +$3", own: true },
        { id: "lastorders", name: "LAST ORDERS", seconds: 90, blurb: "Krabs is closing the bar. Every answer +$2", own: true },
        { id: "bathday", name: "BATH DAY", seconds: 90, blurb: "Roz brought a towel. Gassy is not keen. Every answer +$3", own: true },
    ] },
};

export const GAME_BOX_IDS = Object.keys(BOX_GAMES).flatMap((g) => BOX_GAMES[g].boxes.filter((b) => b.own).map((b) => b.id));

const FIELDS: { [key: string]: (v: any) => any } = {
    name: (v) => typeof v === "string" ? v.slice(0, 60) : undefined,
    blurb: (v) => typeof v === "string" ? v.slice(0, 120) : undefined,
    image: (v) => typeof v === "string" ? v.slice(0, 300) : undefined,
    sound: (v) => typeof v === "string" ? v.slice(0, 300) : undefined,
    enabled: (v) => typeof v === "boolean" ? v : undefined,
    weight: (v) => whole(v, 0, 1000),
    seconds: (v) => whole(v, 1, 3600),
    charges: (v) => whole(v, 1, 99),
    volume: (v) => typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : undefined,
};

function whole(v: any, min: number, max: number): number | undefined {
    const n = v === null || v === "" ? NaN : Math.trunc(Number(v));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : undefined;
}

// only what was changed is kept, per game and item, so everything else follows the kitchen's setup and this file
export function normalizeGameBoxes(raw: any): any {
    const out: any = {};
    for (const game of Object.keys(BOX_GAMES)){
        const from = raw && typeof raw === "object" ? raw[game] : null;
        if (!from || typeof from !== "object")
            continue;
        const items: any = {};
        for (const id of Object.keys(from).sort()){
            const e = from[id];
            if (!/^[a-z0-9]{1,30}$/.test(id) || !e || typeof e !== "object")
                continue;
            const kept: any = {};
            for (const f of Object.keys(FIELDS)){
                const v = FIELDS[f](e[f]);
                if (v !== undefined)
                    kept[f] = v;
            }
            if (Object.keys(kept).length)
                items[id] = kept;
        }
        if (Object.keys(items).length)
            out[game] = items;
    }
    return out;
}

// one game's whole list. `kitchen` is the kitchen's prizes as they're set up: the shared items take their odds, art and
// sound from there, and their name, line and length from the game. extra time and the weapons are the same everywhere.
export function gamePrizes(kitchen: any[], games: any, game: string): any[] {
    const def = BOX_GAMES[game];
    if (!def)
        return kitchen;
    const mine = (games && games[game]) || {};
    const shared = kitchen.map((p) => {
        const b = def.boxes.find((x) => !x.own && x.id === p.id);
        return { ...p, ...(b && p.id !== "extra" ? { name: b.name, blurb: b.blurb, seconds: b.seconds } : {}), ...(mine[p.id] || {}) };
    });
    const own = def.boxes.filter((b) => b.own).map((b) => ({
        id: b.id, profile: "", gag: false, effect: { kind: "michelin" }, name: b.name, enabled: true, weight: 2, seconds: b.seconds,
        type: "event", charges: 0, image: "", sound: "", volume: 1, blurb: b.blurb, ...(mine[b.id] || {}), own: true,
    }));
    const events = shared.filter((p) => p.type !== "weapon");
    return events.concat(own, shared.filter((p) => p.type === "weapon")).map((p) => p.name && p.name.trim() ? p : { ...p, name: p.id });
}
