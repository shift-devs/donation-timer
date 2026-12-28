// all outbound messages go through here; never send on a closed/reconnecting socket (would throw in the caller)
function send(ws: WebSocket, payload: any) {
	if (!ws || ws.readyState !== WebSocket.OPEN) return;
	ws.send(JSON.stringify(payload));
}

export function sync(ws: WebSocket) {
	send(ws, { event: "getTime" });
	return 1;
}

export function setSetting(ws: WebSocket, setting: string, value: number) {
	send(ws, { event: "setSetting", setting: setting, value: value });
	sync(ws);
	return 1;
}

export function connectSl(ws: WebSocket, socketToken: string) {
	send(ws, { event: "connectStreamlabs", slToken: socketToken });
	sync(ws);
	return 1;
}

export function addTime(
	ws: WebSocket,
	currentEndTime: number,
	seconds: number
) {
	if (!Number.isFinite(seconds)) return 1; // empty/NaN input from a number field — ignore
	const now = Date.now();
	if (currentEndTime < now) currentEndTime = now;
	console.log(
		`Trying to add ${seconds} seconds with endTime: ${currentEndTime}`
	);
	setEndTime(ws, currentEndTime + Math.round(seconds * 1000));
	return 1;
}

export function setEndTime(ws: WebSocket, endTime: number) {
	if (!Number.isFinite(endTime)) return 1; // never push a NaN deadline
	console.log("Trying to set endTime to: ", endTime);
	send(ws, { event: "setEndTime", value: endTime });
	sync(ws);
	return 1;
}

export function setCapSeconds(ws: WebSocket, value: number) {
	console.log(`Setting capSeconds to: ${value}`);
	send(ws, { event: "setCapSeconds", value: value });
	return 1;
}


export function setStopAtZero(ws: WebSocket, value: boolean) {
	console.log(`Setting stopAtZero to: ${value}`);
	send(ws, { event: "setStopAtZero", value: value });
	return 1;
}

export function setAnon(ws: WebSocket, value: boolean) {
	console.log(`Setting ignoreAnon to: ${value}`);
	send(ws, { event: "setAnon", value: value });
	return 1;
}

export function setSubCount(ws: WebSocket, platform: "twitch" | "youtube" | "kick", value: number) {
	if (!Number.isFinite(value)) return 1; // empty/NaN field — ignore
	send(ws, { event: "setSubCount", platform: platform, value: Math.max(0, Math.trunc(value)) });
	return 1;
}

export function setRates(ws: WebSocket, rates: any) {
	send(ws, { event: "setRates", rates: rates });
	return 1;
}

export function setTimerEvents(ws: WebSocket, timerEvents: any) {
	send(ws, { event: "setTimerEvents", timerEvents: timerEvents });
	return 1;
}

export function setEventLayers(ws: WebSocket, layers: any) {
	send(ws, { event: "setEventLayers", layers: layers });
	return 1;
}

// the box list and how each one looks. the server keeps the words that are on stream — see setTextBoxText.
export function setTextBoxes(ws: WebSocket, boxes: any) {
	send(ws, { event: "setTextBoxes", boxes: boxes });
	return 1;
}

// what one box says. the same path a mod's !changetext takes, so the dashboard and chat can't disagree.
export function setTextBoxText(ws: WebSocket, box: string, text: string) {
	send(ws, { event: "setTextBoxText", box: box, text: text });
	return 1;
}

// how the /firesale source looks and behaves. merged server-side, so one field can be pushed on its own.
export function setFiresaleSettings(ws: WebSocket, settings: any) {
	send(ws, { event: "setFiresaleSettings", settings: settings });
	return 1;
}

// start a giveaway by hand — a rehearsal, or one whose Fourthwall announcement never arrived
export function startFiresale(ws: WebSocket, seconds: number, prize: string, gifter: string) {
	send(ws, { event: "startFiresale", seconds: seconds, prize: prize, gifter: gifter });
	return 1;
}

export function stopFiresale(ws: WebSocket) {
	send(ws, { event: "stopFiresale" });
	return 1;
}

// close entries early; the winner is still whoever Fourthwall announces
export function endFiresaleEntries(ws: WebSocket) {
	send(ws, { event: "endFiresaleEntries" });
	return 1;
}

// runId names which giveaway, for when several are on screen at once; omit it and the server picks the one
// closest to needing a winner
export function setFiresaleWinner(ws: WebSocket, name: string, runId?: string) {
	send(ws, { event: "setFiresaleWinner", name: name, runId: runId || "" });
	return 1;
}

// take one giveaway off the overlay, leaving any others running
export function endFiresaleRun(ws: WebSocket, runId: string) {
	send(ws, { event: "endFiresaleRun", runId: runId });
	return 1;
}

// put a box profile in play by hand ("" = none). its own message rather than part of the settings, so a tab saving
// something else can't undo a switch the twitch category made meanwhile.
export function setBoxProfile(ws: WebSocket, box: "mystery" | "wonder", profile: string) {
	send(ws, { event: "setBoxProfile", box: box, profile: profile });
	return 1;
}

// the twitch categories that switch the box profile. merged server-side.
export function setBoxCategories(ws: WebSocket, settings: any) {
	send(ws, { event: "setBoxCategories", settings: settings });
	return 1;
}

// answered with { twitchCategories: { query, categories, error } } to this client only
export function searchTwitchCategories(ws: WebSocket, query: string) {
	send(ws, { event: "searchTwitchCategories", query: query });
	return 1;
}

// how the /mysterybox source looks and behaves, plus the prize list. merged server-side, so one field (or
// just the prizes) can be pushed on its own.
export function setMysteryBoxSettings(ws: WebSocket, settings: any) {
	send(ws, { event: "setMysteryBoxSettings", settings: settings });
	return 1;
}

// the raffle tab's settings. merged server-side, so one field can be pushed on its own.
export function setRaffleSettings(ws: WebSocket, settings: any) {
	send(ws, { event: "setRaffleSettings", settings: settings });
	return 1;
}

// start a raffle with what's on the tab (replaces one already on screen)
export function startRaffle(ws: WebSocket) {
	send(ws, { event: "startRaffle" });
	return 1;
}

// close entries and draw the winners
export function drawRaffle(ws: WebSocket, runId?: string) {
	send(ws, { event: "drawRaffle", runId });
	return 1;
}

export function stopRaffle(ws: WebSocket, runId?: string) {
	send(ws, { event: "stopRaffle", runId });
	return 1;
}

// the permissions tab: which ! commands mods may run in chat, merged server-side
export function setChatPermissions(ws: WebSocket, settings: any) {
	send(ws, { event: "setChatPermissions", settings: settings });
	return 1;
}

// the box leaderboard tab's settings, merged server-side
export function setBoxBoardSettings(ws: WebSocket, settings: any) {
	send(ws, { event: "setBoxBoardSettings", settings: settings });
	return 1;
}

// wipe the box leaderboard back to nobody
export function resetBoxBoard(ws: WebSocket) {
	send(ws, { event: "resetBoxBoard" });
	return 1;
}

// fix someone's count on the box leaderboard: add / take n, or set it outright (0 = off the board)
export function boxBoardCommand(ws: WebSocket, action: "add" | "take" | "set", name: string, count: number) {
	send(ws, { event: "boxBoardCommand", action: action, name: name, count: count });
	return 1;
}

// hand someone boxes by hand, or take them back with a negative count
// the wonder box tab's settings, same arrangement as the mystery box's
export function setWonderBoxSettings(ws: WebSocket, settings: any) {
	send(ws, { event: "setWonderBoxSettings", settings: settings });
	return 1;
}

// the michelin box tab's, likewise
export function setMichelinBoxSettings(ws: WebSocket, settings: any) {
	send(ws, { event: "setMichelinBoxSettings", settings: settings });
	return 1;
}

export function giveMysteryBox(ws: WebSocket, name: string, count: number, kind: "mystery" | "wonder" | "michelin" = "mystery") {
	send(ws, { event: "giveMysteryBox", name: name, count: count, kind: kind });
	return 1;
}

// hand out (or take back) fuck you gun shots by hand
export function giveMonkeyBomb(ws: WebSocket, name: string, count: number) {
	send(ws, { event: "giveMonkeyBomb", name: name, count: count });
}

export function giveIceStaff(ws: WebSocket, name: string, count: number) {
	send(ws, { event: "giveIceStaff", name: name, count: count });
}

export function giveFuckYouGun(ws: WebSocket, name: string, count: number) {
	send(ws, { event: "giveFuckYouGun", name: name, count: count });
	return 1;
}

// hand out (or take back) first aid kits by hand
export function giveFirstAid(ws: WebSocket, name: string, count: number) {
	send(ws, { event: "giveFirstAid", name: name, count: count });
	return 1;
}

// hand out (or take back) thunder gun shots by hand
export function giveThundergun(ws: WebSocket, name: string, count: number) {
	send(ws, { event: "giveThundergun", name: name, count: count });
	return 1;
}

// hand out (or take back) ray gun shots by hand
export function giveRaygun(ws: WebSocket, name: string, count: number) {
	send(ws, { event: "giveRaygun", name: name, count: count });
	return 1;
}

export function giveShield(ws: WebSocket, name: string, count: number) {
	send(ws, { event: "giveShield", name: name, count: count });
}

export function giveDoubleTime(ws: WebSocket, name: string, count: number) {
	send(ws, { event: "giveDoubleTime", name: name, count: count });
	return 1;
}

// move one ledger row onto another name — for when Fourthwall's gifter name isn't the Twitch login that
// later types !mb open
export function renameMysteryBoxOwner(ws: WebSocket, from: string, to: string) {
	send(ws, { event: "renameMysteryBoxOwner", from: from, to: to });
	return 1;
}

// wipe every cumulative gift sub tally toward a mystery box
export function clearGiftSubProgress(ws: WebSocket) {
	send(ws, { event: "clearGiftSubProgress" });
	return 1;
}

// spin the reel onto a prize for real, without spending anybody's box. the effect fires.
export function testMysteryBox(ws: WebSocket, prizeId: string, kind: "mystery" | "wonder" | "michelin" = "mystery") {
	send(ws, { event: "testMysteryBox", prizeId: prizeId, kind: kind });
	return 1;
}

export function stopMysteryBox(ws: WebSocket) {
	send(ws, { event: "stopMysteryBox" });
	return 1;
}

// cut the jukebox prize's background track off early
export function stopJukebox(ws: WebSocket) {
	send(ws, { event: "stopJukebox" });
	return 1;
}

// shut the schizo prize's voice up early
export function stopSchizo(ws: WebSocket) {
	send(ws, { event: "stopSchizo" });
	return 1;
}

// start the quick revive challenge on the /mysterybox source: chat races the clock for sub points, with the
// length, goal and sounds taken from the mystery box settings
export function startQuickRevive(ws: WebSocket) {
	send(ws, { event: "startQuickRevive" });
	return 1;
}

// call a running quick revive off (or clear its result off the source early)
export function stopQuickRevive(ws: WebSocket) {
	send(ws, { event: "stopQuickRevive" });
	return 1;
}

// the drops tab's settings. merged server-side, so one field can be pushed on its own.
export function setDropSettings(ws: WebSocket, settings: any) {
	send(ws, { event: "setDropSettings", settings: settings });
	return 1;
}

// rehearse a drop on the /mysterybox source: plays for real, says nothing in chat, credits nobody.
// blank ids = a fair draw.
export function testDrop(ws: WebSocket, rewardId = "", gameId = "") {
	send(ws, { event: "testDrop", rewardId, gameId });
	return 1;
}

// put a real drop up now (waits its turn if the source is busy). blank = a fair draw of the rewards.
export function forceDrop(ws: WebSocket, rewardId = "") {
	send(ws, { event: "forceDrop", rewardId });
	return 1;
}

// call the drop on screen off
export function stopDrop(ws: WebSocket) {
	send(ws, { event: "stopDrop" });
	return 1;
}

// throw away the drops waiting for the source
export function clearDropQueue(ws: WebSocket) {
	send(ws, { event: "clearDropQueue" });
	return 1;
}

// cut a prize's timer pause short
export function resumeTimer(ws: WebSocket) {
	send(ws, { event: "resumeTimer" });
	return 1;
}

// call a bonfire sale off early
export function endTimeBoost(ws: WebSocket) {
	send(ws, { event: "endTimeBoost" });
	return 1;
}

export function testTimerEvent(ws: WebSocket, id: string) {
	send(ws, { event: "testTimerEvent", id: id });
	return 1;
}

export function setFwProductBonuses(ws: WebSocket, bonuses: any) {
	send(ws, { event: "setFwProductBonuses", bonuses: bonuses });
	return 1;
}

export function setWidgetSettings(ws: WebSocket, settings: any) {
	send(ws, { event: "setWidgetSettings", settings: settings });
	return 1;
}

export function setFwProductSounds(ws: WebSocket, sounds: any) {
	send(ws, { event: "setFwProductSounds", sounds: sounds });
	return 1;
}

export function setFwProductAlerts(ws: WebSocket, alerts: any) {
	send(ws, { event: "setFwProductAlerts", alerts: alerts });
	return 1;
}

export function setFwProductBanners(ws: WebSocket, banners: any) {
	send(ws, { event: "setFwProductBanners", banners: banners });
	return 1;
}

export function setFwProductShadows(ws: WebSocket, shadows: any) {
	send(ws, { event: "setFwProductShadows", shadows: shadows });
	return 1;
}

export function setFwProductNames(ws: WebSocket, names: any) {
	send(ws, { event: "setFwProductNames", names: names });
	return 1;
}

export function getFwProducts(ws: WebSocket) {
	send(ws, { event: "getFwProducts" });
	return 1;
}

export function testFwPurchase(ws: WebSocket, product: { id: string; name: string; usd: number; image?: string }) {
	send(ws, { event: "testFwPurchase", id: product.id, name: product.name, usd: product.usd, image: product.image || "" });
	return 1;
}

export function setConnection(ws: WebSocket, platform: string, config: any) {
	send(ws, { event: "setConnection", platform: platform, config: config });
	return 1;
}

// the kick redemption log, sent back as { kickLog } to this client only
export function getKickLog(ws: WebSocket) {
	send(ws, { event: "getKickLog" });
	return 1;
}

export function startTwitchSubsDeviceAuth(ws: WebSocket) {
	send(ws, { event: "startTwitchSubsDeviceAuth" });
	return 1;
}

// the bot account the app speaks and moderates as. its Twitch app may be left blank, in which case the
// Sub Count connection's is shared.
export function setTwitchBot(ws: WebSocket, config: any) {
	send(ws, { event: "setTwitchBot", config: config });
	return 1;
}

export function startTwitchBotDeviceAuth(ws: WebSocket) {
	send(ws, { event: "startTwitchBotDeviceAuth" });
	return 1;
}

// proves the authorization works and says whether the bot is actually a mod — says nothing in chat
export function testTwitchBot(ws: WebSocket) {
	send(ws, { event: "testTwitchBot" });
	return 1;
}

export function runCommand(ws: WebSocket, command: string) {
	send(ws, { event: "runCommand", command: command });
	return 1;
}

// the Giveaways tab: tick a giveaway win shipped / write a note on it, or delete it
export function setGiveawayWin(ws: WebSocket, id: string, patch: { shipped?: boolean; note?: string }) {
	send(ws, { event: "setGiveawayWin", id: id, ...patch });
}

export function deleteGiveawayWin(ws: WebSocket, id: string) {
	send(ws, { event: "deleteGiveawayWin", id: id });
}
