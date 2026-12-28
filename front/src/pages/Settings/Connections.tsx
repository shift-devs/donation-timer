import React, { useState } from "react";
import {
	Accordion,
	AccordionItem,
	AccordionButton,
	AccordionPanel,
	AccordionIcon,
	Badge,
	Box,
	Button,
	HStack,
	Code,
	Input,
	Switch,
	Text,
	Tooltip,
	VStack,
	useToast,
} from "@chakra-ui/react";
import { setConnection, startTwitchSubsDeviceAuth, setTwitchBot, startTwitchBotDeviceAuth, testTwitchBot } from "../../Api";
import KickPoints from "./KickPoints";
import { copyText } from "../../copy";
import { BASE_URL } from "../../Consts";

// green only when the server reports the connection is actually live; the only meaningful signal.
// tips spells out what each state actually proves so a hover explains the colour.
type Tips = { ok: string; notConnecting: string; notSetup: string };
function statusBadge(ok: boolean, configured: boolean, tips: Tips) {
	if (ok)
		return (
			<Tooltip label={tips.ok} hasArrow>
				<Badge colorScheme="green">working</Badge>
			</Tooltip>
		);
	if (configured)
		return (
			<Tooltip label={tips.notConnecting} hasArrow>
				<Badge colorScheme="yellow">not connecting</Badge>
			</Tooltip>
		);
	return (
		<Tooltip label={tips.notSetup} hasArrow>
			<Badge>not set up</Badge>
		</Tooltip>
	);
}

// human-readable age of a ms timestamp, recomputed each time the server pushes a sync (~5s)
function ago(ts?: number): string {
	if (!ts) return "";
	const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
	if (s < 60) return `${s}s ago`;
	const m = Math.floor(s / 60);
	if (m < 60) return `${m}m ago`;
	const h = Math.floor(m / 60);
	if (h < 24) return `${h}h ago`;
	return `${Math.floor(h / 24)}d ago`;
}

// small grey "<label> <age>" line; renders nothing until we've actually seen the signal
const Fresh: React.FC<{ ts?: number; label: string }> = ({ ts, label }) =>
	ts ? (
		<Text fontSize="xs" color="subtle">
			{label} {ago(ts)}
		</Text>
	) : null;

// red reason box, matching the fourthwall treatment — only shown when configured-but-not-working with a reason
const ErrorBox: React.FC<{ show: boolean; text: string }> = ({ show, text }) =>
	show && text ? (
		<Box bg="dangerBg" borderWidth="1px" borderColor="dangerLine" borderRadius="md" px={3} py={2}>
			<Text fontSize="sm" color="danger">
				{text}
			</Text>
		</Box>
	) : null;

// youtube + kick only relay through streamlabs, so we can never prove them directly. the honest signal is "have we
// actually seen a real event from this platform yet": green + age once we have, otherwise "waiting" rather than a lie.
function relayBadge(slOk: boolean, name: string, ts?: number) {
	if (!slOk)
		return (
			<Tooltip label={`${name} events relay through Streamlabs, which isn't connected. Connect Streamlabs to enable them.`} hasArrow>
				<Badge>needs Streamlabs</Badge>
			</Tooltip>
		);
	if (ts)
		return (
			<Tooltip label={`Streamlabs is connected and ${name} events are arriving — last one ${ago(ts)}.`} hasArrow>
				<Badge colorScheme="green">via Streamlabs · {ago(ts)}</Badge>
			</Tooltip>
		);
	return (
		<Tooltip label={`Streamlabs is connected, but no ${name} event has arrived yet — so we can't confirm ${name} is linked in your Streamlabs account.`} hasArrow>
			<Badge colorScheme="yellow">relayed · no events yet</Badge>
		</Tooltip>
	);
}

const Connections: React.FC<{ ws: any; settings: any }> = ({ ws, settings }) => {
	const conns = settings.connections || {};
	const curChannel = (conns.twitch && conns.twitch.channel) || "";
	const twitchError = (conns.twitch && conns.twitch.error) || "";
	const slHasToken = !!(conns.streamlabs && conns.streamlabs.hasToken);
	const slError = (conns.streamlabs && conns.streamlabs.error) || "";
	const fwConfigured = !!(conns.fourthwall && conns.fourthwall.configured);
	const fwError = (conns.fourthwall && conns.fourthwall.error) || "";
	const fwLastOkAt = (conns.fourthwall && conns.fourthwall.lastOkAt) || 0;
	// active-sub reads are a separate twitch credential from chat: chat is anonymous, but helix/subscriptions
	// only answers the broadcaster's own authorized token
	const ts = conns.twitchSubs || {};
	const tsHasApp = !!ts.hasApp;
	const tsAuthorized = !!ts.authorized;
	const tsError = ts.error || "";
	const tsLastOkAt = ts.lastOkAt || 0;
	const [tsId, setTsId] = useState("");
	const [tsSecret, setTsSecret] = useState("");
	const tsPending = ts.pending || null; // a code the streamer still has to type in on twitch
	const tsLogin = ts.login || "";
	const lastEventAt = settings.lastEventAt || {};
	// the account the app speaks and moderates as. separate from everything above: chat is read anonymously,
	// but saying anything (or timing anyone out) needs an account, and timing out needs it to be a mod.
	const tb = conns.twitchBot || {};
	const tbHasApp = !!tb.hasApp;
	const tbSharedApp = !!tb.sharedApp;
	const tbAuthorized = !!tb.authorized;
	const tbPending = tb.pending || null;
	const tbLogin = tb.login || "";
	const tbError = tb.error || "";
	const [tbId, setTbId] = useState("");
	const [tbSecret, setTbSecret] = useState("");
	const [twitchChannel, setTwitchChannel] = useState("");
	const [slToken, setSlToken] = useState("");
	const [fwUser, setFwUser] = useState("");
	const [fwPass, setFwPass] = useState("");
	// hell's slophouse pushes the time its chat earns. the key is masked like the source urls: this page is
	// often on stream, and the key is all it takes to add time.
	const sh = conns.slophouse || {};
	const shEnabled = !!sh.enabled;
	const shHasKey = !!sh.hasKey;
	const shKey = sh.key || "";
	const shLast = sh.last || null;
	// the address this dashboard was opened at: it's the one the PC showing it can reach (the timer's front end,
	// which forwards /api/slophouse to the backend). the game PC is usually the same PC, or on the same network.
	const shBase = typeof window !== "undefined" ? window.location.origin : BASE_URL;
	const shUrl = `${shBase}/api/slophouse/time`;
	const shUrlKey = `${shUrl}?key=${encodeURIComponent(shKey)}`;
	const [shShowKey, setShShowKey] = useState(false);
	// local voices, for reading the schizo prize: where it is (never the key) and whether it's in use
	const lv = conns.localvoices || {};
	const kp = conns.kickPoints || {};
	const lvSet = !!lv.url;
	const [lvLink, setLvLink] = useState("");
	// reading out the message a fourthwall buyer leaves at checkout, through that same local voices
	const fm = conns.fwMessages || {};
	const [lvCode, setLvCode] = useState("");
	const pairLv = () => { setConnection(ws, "localvoices", { pair: lvCode }); setLvCode(""); };
	// shown until it's connected, and again if it stops working (pairing again fixes a changed key)
	const lvPair = (
		<>
			<Text fontSize="sm">
				On the Local Voices dashboard, press <b>Pair a game</b> (in the "Slopscape 2 game link" box) and type the 6-digit code here.
			</Text>
			<HStack>
				<Input size="sm" maxW="140px" inputMode="numeric" autoComplete="off" maxLength={7} placeholder="123456" aria-label="6-digit code from Local Voices" value={lvCode}
					onChange={(e) => setLvCode(e.target.value.replace(/[^\d ]/g, ""))}
					onKeyDown={(e) => { if (e.key === "Enter" && lvCode.replace(/\D/g, "").length === 6 && !lv.pairing) pairLv(); }} />
				<Button size="sm" colorScheme="purple" isLoading={!!lv.pairing} loadingText="Pairing" isDisabled={lvCode.replace(/\D/g, "").length !== 6} onClick={pairLv}>
					Pair
				</Button>
			</HStack>
			<ErrorBox show={!!lv.pairError} text={lv.pairError || ""} />
		</>
	);
	const toast = useToast();
	const copy = (text: string, what: string) => {
		copyText(text).then((ok) =>
			toast(ok
				? { title: `${what} copied`, status: "success", duration: 1500 }
				: { title: "Couldn't copy — select it manually", status: "error", duration: 3000 }));
	};

	return (
		<Box textAlign="left">
			<Text color="subtle" fontSize="sm" mb={3}>
				Set up which channels the timer watches. Changes apply immediately on the server.
			</Text>
			<Accordion allowMultiple defaultIndex={[0]}>
				<AccordionItem>
					<AccordionButton>
						<HStack flex="1" textAlign="left">
							<Text fontWeight={600}>Twitch</Text>
							{statusBadge(!!settings.twitchStatus, !!curChannel, {
								ok: "Connected to Twitch chat — chat commands, subs, and cheers are coming through live.",
								notConnecting: "A channel is set but the chat connection isn't live. See the reason below.",
								notSetup: "No Twitch channel set. Add one to watch its chat.",
							})}
							{settings.twitchStatus && <Fresh ts={lastEventAt.twitch} label="last event" />}
						</HStack>
						<AccordionIcon />
					</AccordionButton>
					<AccordionPanel pb={4}>
						<VStack align="stretch" spacing={3}>
							<Text fontSize="sm" color="muted">
								Twitch channel whose chat to watch.
							</Text>
							<ErrorBox show={!!curChannel && !settings.twitchStatus} text={twitchError} />
							<HStack>
								<Input
									placeholder={curChannel || "channel name"}
									value={twitchChannel}
									onChange={(e) => setTwitchChannel(e.currentTarget.value)}
									width="320px"
								/>
								<Button
									colorScheme="purple"
									isDisabled={!twitchChannel.trim()}
									onClick={() => {
										setConnection(ws, "twitch", { channel: twitchChannel.trim() });
										setTwitchChannel("");
									}}
								>
									{curChannel ? "Update" : "Connect"}
								</Button>
							</HStack>
							{curChannel && (
								<Text fontSize="xs" color="subtle">
									Currently watching: {curChannel}
								</Text>
							)}
						</VStack>
					</AccordionPanel>
				</AccordionItem>

				<AccordionItem>
					<AccordionButton>
						<HStack flex="1" textAlign="left">
							<Text fontWeight={600}>Streamlabs</Text>
							{statusBadge(!!settings.slStatus, slHasToken, {
								ok: "Streamlabs socket is live — donations and merch (and relayed YouTube/Kick events) come through here.",
								notConnecting: "A token is set but the socket isn't live — usually a bad/expired token or a dropped connection. See the reason below.",
								notSetup: "No Streamlabs socket token set.",
							})}
							{settings.slStatus && <Fresh ts={lastEventAt.streamlabs} label="last donation/merch" />}
						</HStack>
						<AccordionIcon />
					</AccordionButton>
					<AccordionPanel pb={4}>
						<VStack align="stretch" spacing={3}>
							<Text fontSize="sm" color="muted">
								Streamlabs socket API token (donations + merch).
							</Text>
							<ErrorBox show={slHasToken && !settings.slStatus} text={slError} />
							<HStack>
								<Input
									type="password"
									placeholder={slHasToken ? "token set — paste to replace" : "paste socket token"}
									value={slToken}
									onChange={(e) => setSlToken(e.currentTarget.value)}
									width="320px"
								/>
								<Button
									colorScheme="purple"
									isDisabled={!slToken}
									onClick={() => {
										setConnection(ws, "streamlabs", { token: slToken });
										setSlToken("");
									}}
								>
									{slHasToken ? "Update" : "Connect"}
								</Button>
							</HStack>
							{slHasToken && (
								<Button
									size="xs"
									variant="link"
									colorScheme="purple"
									onClick={() => setConnection(ws, "streamlabs", { token: "" })}
								>
									disconnect
								</Button>
							)}
						</VStack>
					</AccordionPanel>
				</AccordionItem>

				<AccordionItem>
					<AccordionButton>
						<HStack flex="1" textAlign="left">
							<Text fontWeight={600}>YouTube</Text>
							{relayBadge(!!settings.slStatus, "YouTube", lastEventAt.youtube)}
						</HStack>
						<AccordionIcon />
					</AccordionButton>
					<AccordionPanel pb={4}>
						<Text fontSize="sm" color="muted">
							YouTube Super Chats, Super Stickers, and memberships are relayed through your Streamlabs
							connection. Connect Streamlabs above (with your YouTube channel linked in Streamlabs) to
							enable them, then set their rates under Time Per Action.
						</Text>
					</AccordionPanel>
				</AccordionItem>
				<AccordionItem>
					<AccordionButton>
						<HStack flex="1" textAlign="left">
							<Text fontWeight={600}>Fourthwall</Text>
							{statusBadge(!!settings.fourthwallStatus, fwConfigured, {
								ok: "The last store poll succeeded with these credentials — orders, donations, and memberships are being watched.",
								notConnecting: "Credentials are set but the last poll failed (bad key or unreachable). See the reason below.",
								notSetup: "No Fourthwall API key set.",
							})}
							{settings.fourthwallStatus && <Fresh ts={fwLastOkAt} label="verified" />}
						</HStack>
						<AccordionIcon />
					</AccordionButton>
					<AccordionPanel pb={4}>
						<VStack align="stretch" spacing={3}>
							<Text fontSize="sm" color="muted">
								Adds time for store purchases, donations, and memberships. Paste a Fourthwall API key
								(username + password from your Fourthwall dashboard); the server polls your store for new
								activity. The credentials are stored so polling can continue.
							</Text>
							<ErrorBox show={fwConfigured && !settings.fourthwallStatus} text={fwError} />
							<HStack>
								<Input
									placeholder="API username"
									value={fwUser}
									onChange={(e) => setFwUser(e.currentTarget.value)}
									width="200px"
								/>
								<Input
									type="password"
									placeholder="API password"
									value={fwPass}
									onChange={(e) => setFwPass(e.currentTarget.value)}
									width="200px"
								/>
								<Button
									colorScheme="purple"
									isDisabled={!fwUser.trim() || !fwPass}
									onClick={() => {
										setConnection(ws, "fourthwall", { username: fwUser.trim(), password: fwPass });
										setFwUser("");
										setFwPass("");
									}}
								>
									{fwConfigured ? "Reconnect" : "Connect"}
								</Button>
							</HStack>
							{fwConfigured && (
								<>
									<HStack justify="space-between">
										<Text>Read out checkout messages</Text>
										<Switch isChecked={!!fm.on} onChange={(e) => setConnection(ws, "fwmessages", { on: e.target.checked })} />
									</HStack>
									<Text fontSize="xs" color="subtle">
										When a buyer leaves a message at checkout, Local Voices reads it with the nickname they
										typed ("someone" if it's blank), after the purchase alert and any paid TTS. It goes
										through Local Voices' word filter. Links, emails and long numbers aren't read, and long
										messages are cut to about 200 characters. Only orders that come in while it's on are read.
									</Text>
									<ErrorBox
										show={!!fm.on && !lvSet}
										text="Local Voices isn't connected yet. Pair it under Local Voices below, or nothing will be read."
									/>
									<ErrorBox
										show={lvSet && !!(fm.error || (fm.on && lv.error))}
										text={`${fm.error || lv.error || ""}${fm.waiting ? ` (${fm.waiting} waiting, still trying)` : ""}`}
									/>
									{fm.last && (
										<Text fontSize="xs" color="subtle">
											Last message: {fm.last.by}, {ago(fm.last.at)}
											{fm.last.result ? `. Not read: ${fm.last.result}` : ", sent to Local Voices"}
										</Text>
									)}
									<Button
										size="xs"
										variant="link"
										colorScheme="purple"
										alignSelf="flex-start"
										isDisabled={!lvSet}
										onClick={() => setConnection(ws, "fwmessages", { test: true })}
									>
										read a test message (plays on stream)
									</Button>
								</>
							)}
							{fwConfigured && (
								<Button
									size="xs"
									variant="link"
									colorScheme="purple"
									onClick={() => setConnection(ws, "fourthwall", { disconnect: true })}
								>
									disconnect
								</Button>
							)}
						</VStack>
					</AccordionPanel>
				</AccordionItem>
				<AccordionItem>
					<AccordionButton>
						<HStack flex="1" textAlign="left">
							<Text fontWeight={600}>Hell's Slophouse</Text>
							{statusBadge(shEnabled && !!sh.lastOkAt && !sh.lastError, shHasKey, {
								ok: "The game's last request got through with this key — its time is landing here.",
								notConnecting: shEnabled
									? "Switched on, but nothing has arrived from the game yet (or the last request was refused — see below)."
									: "Switched off. The game keeps the time it has earned and sends it once this is back on.",
								notSetup: "Not set up — the game's earned time is still added by hand.",
							})}
							{shEnabled && <Fresh ts={sh.lastOkAt} label="last heard" />}
						</HStack>
						<AccordionIcon />
					</AccordionButton>
					<AccordionPanel pb={4}>
						<VStack align="stretch" spacing={3}>
							<Text fontSize="sm" color="muted">
								Adds the subathon time chat earns in Hell's Slophouse (tips, mystery boxes) as it's earned,
								with who earned it. The game sends each bit of time once; a repeat of something already
								added is ignored. The cap and stop at zero apply like they do to a donation; it never sets off a
								prize (bonfire sale, double time, drops).
							</Text>
							{!shHasKey ? (
								<Button colorScheme="purple" alignSelf="flex-start" onClick={() => setConnection(ws, "slophouse", { enabled: true })}>
									Set up
								</Button>
							) : (
								<>
									<HStack justify="space-between">
										<Text>Add the game's time</Text>
										<Switch isChecked={shEnabled} onChange={(e) => setConnection(ws, "slophouse", { enabled: e.target.checked })} />
									</HStack>
									<Text fontSize="sm" fontWeight={600}>
										In the game: desk → Time to settle → Live timer link
									</Text>
									<Text fontSize="xs" color="subtle">
										Timer: Live · How it gets there: the game sends it · Method: POST · Body: blank. Paste this
										as the Address (it carries the key, so it works on every game version), then press Send a
										test there: "Last test from the desk" below proves it got through.
									</Text>
									<HStack>
										<Text fontSize="sm" w="80px">Address</Text>
										<Code
											p={2}
											fontSize="xs"
											flex="1"
											overflowX="auto"
											whiteSpace="nowrap"
											cursor="pointer"
											title={shShowKey ? "Click to hide the key" : "Click to reveal the key"}
											onClick={() => setShShowKey((v) => !v)}
										>
											{shShowKey ? shUrlKey : `${shUrl}?key=${"•".repeat(16)}`}
										</Code>
										<Button size="sm" isDisabled={!shKey} onClick={() => copy(shUrlKey, "Address")}>Copy</Button>
									</HStack>
									<Text fontSize="xs" color="faint">
										Game 0.8.2 or newer can instead take the address without the key ({shUrl}) and the key in its
										Timer key box; either way it also shows this timer live on its desk and moderator link. If the
										test doesn't arrive, the game PC can't reach this address: use the timer machine's own
										address on port 3080 (or 3003, the backend directly), same path.
									</Text>
									<HStack>
										<Text fontSize="sm" w="80px">Key only</Text>
										<Code
											p={2}
											fontSize="xs"
											flex="1"
											overflowX="auto"
											whiteSpace="nowrap"
											cursor="pointer"
											title={shShowKey ? "Click to hide" : "Click to reveal"}
											onClick={() => setShShowKey((v) => !v)}
										>
											{shShowKey ? shKey : "•".repeat(16)}
										</Code>
										<Button size="sm" isDisabled={!shKey} onClick={() => copy(shKey, "Key")}>Copy</Button>
									</HStack>
									<ErrorBox show={!!sh.lastError} text={sh.lastError || ""} />
									{shLast && (
										<Text fontSize="xs" color="subtle">
											Last added: {shLast.seconds}s{shLast.by ? ` from ${shLast.by}` : ""} (game #{shLast.id}) {ago(shLast.at)}
										</Text>
									)}
									{!!sh.lastTestAt && (
										<Text fontSize="xs" color="subtle">
											Last test from the desk: {ago(sh.lastTestAt)} (tests never touch the clock)
										</Text>
									)}
									{(!!sh.received || !!sh.duplicates) && (
										<Text fontSize="xs" color="faint">
											Since the server started: {sh.received || 0} received, {sh.duplicates || 0} repeats ignored
										</Text>
									)}
									<HStack spacing={4}>
										<Button
											size="xs"
											variant="link"
											colorScheme="purple"
											onClick={() => {
												if (window.confirm("Make a new key? The game stops getting through until the new key is pasted into its desk."))
													setConnection(ws, "slophouse", { newKey: true });
											}}
										>
											new key
										</Button>
										<Button
											size="xs"
											variant="link"
											colorScheme="purple"
											onClick={() => setConnection(ws, "slophouse", { disconnect: true })}
										>
											disconnect
										</Button>
									</HStack>
								</>
							)}
						</VStack>
					</AccordionPanel>
				</AccordionItem>
				<AccordionItem>
					<AccordionButton>
						<HStack flex="1" textAlign="left">
							<Text fontWeight={600}>Local Voices (schizo prize)</Text>
							{statusBadge(lvSet && lv.schizo && !!lv.ok, lvSet, {
								ok: "The schizo prize's chat is read in Local Voices' Chatterbox voices.",
								notConnecting: !lv.schizo
									? "Switched off: the schizo prize uses the mystery box source's browser voice."
									: "Switched on, but Local Voices isn't working right now, so the browser voice is reading it (see below).",
								notSetup: "Not set up: the schizo prize uses the mystery box source's browser voice.",
							})}
						</HStack>
						<AccordionIcon />
					</AccordionButton>
					<AccordionPanel pb={4}>
						<VStack align="stretch" spacing={3}>
							<Text fontSize="sm" color="muted">
								When a schizo prize runs, the chat it reads goes to Local Voices on the voice PC and plays
								through the normal TTS overlay in a random Chatterbox voice, instead of the browser voice in
								the mystery box source. It plays after any paid TTS and goes through Local Voices' word
								filter. If Local Voices can't be reached, the browser voice reads the lines until it's back,
								so the prize is never silent. The prize itself (when, how long, which lines) is unchanged.
							</Text>
							{!lvSet ? (
								<>
									{lvPair}
									<Text fontSize="xs" color="subtle">
										Or paste the link: on the voice PC, copy it from the same box (it looks like
										http://&lt;pc&gt;:7861/#k=...).
									</Text>
									<HStack>
										<Input size="sm" type="password" placeholder="http://<pc>:7861/#k=..." value={lvLink} onChange={(e) => setLvLink(e.target.value)} />
										<Button size="sm" colorScheme="purple" isDisabled={!lvLink.trim()} onClick={() => { setConnection(ws, "localvoices", { link: lvLink.trim() }); setLvLink(""); }}>
											Connect
										</Button>
									</HStack>
									<ErrorBox show={!!lv.error} text={lv.error || ""} />
								</>
							) : (
								<>
									<HStack justify="space-between">
										<Text>Read the schizo prize in Local Voices</Text>
										<Switch isChecked={!!lv.schizo} onChange={(e) => setConnection(ws, "localvoices", { schizo: e.target.checked })} />
									</HStack>
									<Text fontSize="xs" color="subtle">
										{!lv.schizo
											? "Off: the mystery box source reads it in the browser's own voice."
											: lv.active
												? `On: read in Local Voices (${(lv.voices || []).length} Chatterbox voices). The browser voice stays quiet.`
												: "On, but Local Voices isn't working right now, so the browser voice is reading it for now."}
										{" "}Takes effect from the next line.
									</Text>
									<Text fontSize="xs" color="faint">
										Local Voices at {lv.url}{lv.version ? ` (version ${lv.version})` : ""}
										{lv.checkedAt ? `, checked ${ago(lv.checkedAt)}` : ""}
									</Text>
									<ErrorBox show={!!lv.error} text={lv.error || ""} />
									{!!lv.error && lvPair}
									{lv.last && (
										<Text fontSize="xs" color="subtle">
											Last line: {lv.last.by || "chat"} in {lv.last.voice}, {ago(lv.last.at)}
										</Text>
									)}
									{(!!lv.sent || !!lv.failed) && (
										<Text fontSize="xs" color="faint">
											Since the server started: {lv.sent || 0} read there, {lv.failed || 0} handed back to the browser voice
										</Text>
									)}
									<HStack spacing={4}>
										<Button size="xs" variant="link" colorScheme="purple" onClick={() => setConnection(ws, "localvoices", { check: true })}>
											check again
										</Button>
										<Button size="xs" variant="link" colorScheme="purple" onClick={() => setConnection(ws, "localvoices", { disconnect: true })}>
											disconnect
										</Button>
									</HStack>
								</>
							)}
						</VStack>
					</AccordionPanel>
				</AccordionItem>
				<AccordionItem>
					<AccordionButton>
						<HStack flex="1" textAlign="left">
							<Text fontWeight={600}>Twitch — active subs</Text>
							{statusBadge(!!settings.twitchSubsStatus, tsAuthorized, {
								ok: "The last read succeeded — the live active-sub count and sub points are current.",
								notConnecting: "Authorized, but the last read failed. See the reason below.",
								notSetup: "Not set up — the active-sub browser sources have no number to show.",
							})}
							{settings.twitchSubsStatus && <Fresh ts={tsLastOkAt} label="read" />}
						</HStack>
						<AccordionIcon />
					</AccordionButton>
					<AccordionPanel pb={4}>
						<VStack align="stretch" spacing={3}>
							<Text fontSize="sm" color="muted">
								Powers the live <b>active subs</b> and <b>sub points</b> browser sources on the Subcounts
								tab. These rise and fall with real subscriber numbers, unlike the all-time tallies which
								only count up. Twitch only reports this to the broadcaster&apos;s own authorized token —
								there&apos;s no API key for it — so this needs a one-time approval on your channel.
								Nothing here adds time to the timer.
							</Text>
							<Text fontSize="sm" color="muted">
								The same approval also lets the Mystery Box tab hear <b>channel point redemptions</b>.
								If you approved this before that was added, authorize again to turn it on.
								It also tells the timer your category, for box profiles that switch with it; that part
								needs no new approval.
								{tsAuthorized && (ts.pointsOk ? " Channel points: listening." : ts.pointsError ? ` Channel points: ${ts.pointsError}` : "")}
							</Text>
							<ErrorBox show={tsAuthorized && !settings.twitchSubsStatus} text={tsError} />
							<Box fontSize="sm" color="muted">
								<Text>
									<b>1.</b> At <Text as="code">dev.twitch.tv/console/apps</Text> register an application. Client
									type <b>must be Confidential</b> — a Public app&apos;s access expires after 30 days and
									the counts would stop mid-marathon. Twitch demands a redirect URL in the form; put
									anything valid there, e.g. <Text as="code">https://localhost</Text>, as this never uses it.
								</Text>
								<Text><b>2.</b> Paste its Client ID and a New Secret below and save.</Text>
								<Text><b>3.</b> Hit Authorize and type the code it shows into Twitch on any device.</Text>
							</Box>
							<HStack>
								<Input
									placeholder="Client ID"
									value={tsId}
									onChange={(e) => setTsId(e.currentTarget.value)}
									width="200px"
								/>
								<Input
									type="password"
									placeholder="Client Secret"
									value={tsSecret}
									onChange={(e) => setTsSecret(e.currentTarget.value)}
									width="200px"
								/>
								<Button
									colorScheme="purple"
									isDisabled={!tsId.trim() || !tsSecret}
									onClick={() => {
										setConnection(ws, "twitchsubs", { clientId: tsId.trim(), clientSecret: tsSecret });
										setTsId("");
										setTsSecret("");
									}}
								>
									Save app
								</Button>
							</HStack>
							{tsHasApp && !tsPending && (
								<HStack>
									<Button
										colorScheme="purple"
										variant="outline"
										size="sm"
										onClick={() => startTwitchSubsDeviceAuth(ws)}
									>
										{tsAuthorized ? "Re-authorize" : "Authorize"}
									</Button>
									<Text fontSize="xs" color="subtle">
										{tsAuthorized && tsLogin ? `currently reading ${tsLogin}` : "gives you a code to enter on Twitch"}
									</Text>
								</HStack>
							)}
							{tsPending && (
								<Box borderWidth="1px" borderRadius="md" borderColor="purple.300" p={3}>
									<Text fontSize="sm" mb={2}>
										Go to{" "}
										<Text as="a" href={tsPending.verificationUri} target="_blank" rel="noreferrer"
											color="purple.300" textDecoration="underline">
											{tsPending.verificationUri.replace(/\?.*$/, "")}
										</Text>{" "}
										while signed in as the broadcaster, and enter this code:
									</Text>
									<Text fontSize="3xl" fontWeight={700} letterSpacing="0.2em" fontFamily="mono">
										{tsPending.userCode}
									</Text>
									<Text fontSize="xs" color="subtle" mt={2}>
										Waiting for Twitch — this page picks it up on its own, no need to come back and click
										anything. The code stops working in about 30 minutes.
									</Text>
								</Box>
							)}
							{tsAuthorized && (
								<Button
									size="xs"
									variant="link"
									colorScheme="purple"
									onClick={() => setConnection(ws, "twitchsubs", { disconnect: true })}
								>
									disconnect
								</Button>
							)}
						</VStack>
					</AccordionPanel>
				</AccordionItem>
				<AccordionItem>
					<AccordionButton>
						<HStack flex="1" textAlign="left">
							<Text fontWeight={600}>Twitch — chat bot</Text>
							{statusBadge(tbAuthorized, tbHasApp, {
								ok: `Authorized as ${tbLogin || "the bot"} — it can talk in chat and run timeouts.`,
								notConnecting: "An app is set up, but the bot hasn't been authorized yet.",
								notSetup: "Not set up — prizes that talk or time people out will only report what they would have done.",
							})}
						</HStack>
						<AccordionIcon />
					</AccordionButton>
					<AccordionPanel pb={4}>
						<VStack align="stretch" spacing={3}>
							<Text fontSize="sm" color="muted">
								The account this app <b>speaks and moderates as</b>. Reading chat needs nobody, but saying
								anything — or the Mystery Box&apos;s <b>Nuke</b> prize timing people out — needs an account,
								and timeouts need that account to be a <b>moderator</b> in the channel. Without this, those
								prizes report what they would have done and change nothing. A prize landing is called out
								as a highlighted Twitch <b>announcement</b>, which also needs the bot to be a mod; a bot
								authorized before this was added needs a <b>Re-authorize</b> to pick up that permission,
								and says it as a plain message until then.
							</Text>
							<ErrorBox show={!!tbError} text={tbError} />
							<Box fontSize="sm" color="muted">
								<Text>
									<b>1.</b> In the channel&apos;s chat, the broadcaster types{" "}
									<Text as="code">/mod yourbotname</Text>.
								</Text>
								<Text>
									<b>2.</b> {tbSharedApp
										? "The Twitch app from the active-subs connection above will be used — leave the boxes below blank. (An app identifies this software, not an account, so sharing one is fine.)"
										: "Paste a Twitch app's Client ID and Secret below, or set up the active-subs connection above and this will share its app."}
								</Text>
								<Text><b>3.</b> Hit Authorize and enter the code it gives you.</Text>
								<Text color="orange.300" mt={1}>
									<b>Enter that code while logged into Twitch AS THE BOT</b> — use a private window. Twitch
									gives the access to whoever is signed in, so doing it on the broadcaster&apos;s login
									quietly authorizes the wrong account.
								</Text>
							</Box>
							<HStack>
								<Input
									placeholder={tbSharedApp ? "Client ID (optional — sharing the app above)" : "Client ID"}
									value={tbId}
									onChange={(e) => setTbId(e.currentTarget.value)}
									width="240px"
								/>
								<Input
									type="password"
									placeholder="Client Secret"
									value={tbSecret}
									onChange={(e) => setTbSecret(e.currentTarget.value)}
									width="200px"
								/>
								<Button
									colorScheme="purple"
									isDisabled={!tbId.trim() || !tbSecret}
									onClick={() => {
										setTwitchBot(ws, { clientId: tbId.trim(), clientSecret: tbSecret });
										setTbId("");
										setTbSecret("");
									}}
								>
									Save app
								</Button>
							</HStack>
							{tbHasApp && !tbPending && (
								<HStack>
									<Button
										colorScheme="purple"
										variant="outline"
										size="sm"
										onClick={() => startTwitchBotDeviceAuth(ws)}
									>
										{tbAuthorized ? "Re-authorize" : "Authorize"}
									</Button>
									{tbAuthorized && (
										<Button size="sm" variant="outline" onClick={() => testTwitchBot(ws)}>
											Test
										</Button>
									)}
									<Text fontSize="xs" color="subtle">
										{tbAuthorized && tbLogin
											? `talking as ${tbLogin} — Test checks it's still a mod (result on the Terminal tab)`
											: "gives you a code to enter on Twitch, signed in as the bot"}
									</Text>
								</HStack>
							)}
							{tbPending && (
								<Box borderWidth="1px" borderRadius="md" borderColor="purple.300" p={3}>
									<Text fontSize="sm" mb={2}>
										Go to{" "}
										<Text as="a" href={tbPending.verificationUri} target="_blank" rel="noreferrer"
											color="purple.300" textDecoration="underline">
											{tbPending.verificationUri.replace(/\?.*$/, "")}
										</Text>{" "}
										<b>signed in as the bot account</b>, and enter this code:
									</Text>
									<Text fontSize="3xl" fontWeight={700} letterSpacing="0.2em" fontFamily="mono">
										{tbPending.userCode}
									</Text>
									<Text fontSize="xs" color="subtle" mt={2}>
										Waiting for Twitch — this page picks it up on its own. The code stops working in about
										30 minutes.
									</Text>
								</Box>
							)}
							{tbAuthorized && (
								<Button
									size="xs"
									variant="link"
									colorScheme="purple"
									onClick={() => setTwitchBot(ws, { disconnect: true })}
								>
									disconnect
								</Button>
							)}
						</VStack>
					</AccordionPanel>
				</AccordionItem>
				<AccordionItem>
					<AccordionButton>
						<HStack flex="1" textAlign="left">
							<Text fontWeight={600}>Kick</Text>
							{relayBadge(!!settings.slStatus, "Kick", lastEventAt.kick)}
							{!!kp.authorized && (
								<Badge colorScheme={kp.ok && kp.enabled ? "green" : "yellow"}>
									channel points {!kp.enabled ? "off" : kp.ok ? "on" : "not connecting"}
								</Badge>
							)}
						</HStack>
						<AccordionIcon />
					</AccordionButton>
					<AccordionPanel pb={4}>
						<Text fontSize="sm" color="muted">
							Kick subscriptions and gifted subs are relayed through your Streamlabs connection (with your
							Kick channel linked in Streamlabs). Connect Streamlabs above to enable them, then set their
							rates under Time Per Action. Kick tips arrive via the Streamlabs donation rate.
						</Text>
						<KickPoints ws={ws} kp={kp} ago={ago} />
					</AccordionPanel>
				</AccordionItem>
			</Accordion>
		</Box>
	);
};

export default Connections;
