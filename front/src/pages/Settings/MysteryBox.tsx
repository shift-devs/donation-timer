import React, { useCallback, useMemo, useState } from "react";
import {
	Badge,
	Box,
	Button,
	Code,
	Divider,
	Flex,
	HStack,
	Input,
	Select,
	Switch,
	Text,
	VStack,
	useToast,
} from "@chakra-ui/react";
import {
	setMysteryBoxSettings,
	setBoxProfile,
	giveMysteryBox,
	giveRaygun,
	giveThundergun,
	giveFirstAid,
	giveFuckYouGun,
	giveIceStaff,
	giveMonkeyBomb,
	giveDoubleTime,
	giveShield,
	renameMysteryBoxOwner,
	clearGiftSubProgress,
	testMysteryBox,
	stopMysteryBox,
	stopJukebox,
	stopSchizo,
	startQuickRevive,
	stopQuickRevive,
	resumeTimer,
	endTimeBoost,
} from "../../Api";
import { copyText } from "../../copy";
import MaskedUrl from "../../MaskedUrl";
import NumberField from "../../NumberField";
import { BASE_URL } from "../../Consts";
import { canonMysteryBox, canonMichelinBox, countdown, MIN_SPIN_TILES, MAX_SPIN_TILES } from "../../mysterybox";
import { SOUND_OPTIONS } from "./EffectFields";
import PrizeList from "./PrizeList";
import BoxCategories, { ProfileSetBy } from "./BoxCategories";
import { useSyncedDraft } from "./useSyncedDraft";
import Tick from "./Tick";
import WalletList, { useWalletRows } from "./WalletList";

// the profile in play isn't part of the draft: the twitch category can change it too, so it's read off the
// server's copy and set with its own message
const canonDraft = (raw: any) => {
	const { activeProfile, ...rest } = canonMysteryBox(raw);
	return rest;
};

// The mystery box is earned from bingo, gifted subs, channel points and raffles (firesales earn the wonder box
// now — see WonderBox.tsx). The holder spends it with "!mb open" in chat, which takes over the /mysterybox
// browser source and lands on a prize whose effect then fires for real. Everything here applies immediately —
// no Save.
const MysteryBox: React.FC<{ ws: any; token: string | null; settings: any; run: any; revive: any }> = ({ ws, token, settings, run, revive }) => {
	const toast = useToast();

	const send = useCallback((next: any) => setMysteryBoxSettings(ws, next), [ws]);
	const { draft, patch } = useSyncedDraft(settings.mysteryBoxSettings, canonDraft, send);
	const activeProfile: string = (settings.mysteryBoxSettings && settings.mysteryBoxSettings.activeProfile) || "";
	const onProfile = useCallback((profile: string) => setBoxProfile(ws, "mystery", profile), [ws]);
	const onTest = useCallback((id: string) => testMysteryBox(ws, id, "mystery"), [ws]);
	// the michelin box's gift switch takes gifted subs over while twitch plays is on
	const miGifts = (() => { const m = canonMichelinBox(settings.michelinBoxSettings); return m.enabled && m.giftSubs; })();
	const [giveName, setGiveName] = useState("");
	const [giveCount, setGiveCount] = useState(1);
	const [mergeFrom, setMergeFrom] = useState("");
	const [mergeTo, setMergeTo] = useState("");
	const [openPrize, setOpenPrize] = useState<string>("");

	const phase: string = (run && run.phase) || "idle";
	const pause = settings.timerPause || null;
	const boost = settings.timeBoost || null;
	// the quick revive challenge: running, decided (won/lost, result still up), or idle
	const revivePhase: string = (revive && revive.phase) || "idle";
	// the jukebox prize's background track, while the source is playing one
	const juke = (run && run.jukebox) || null;
	// the schizo prize, while the source is reading chat aloud
	const schizo = (run && run.schizo) || null;

	// the quick revive's settings ride inside the same blob, so they go up the same way
	const patchRevive = (p: any, key?: string) => patch((d: any) => ({ quickRevive: { ...d.quickRevive, ...p } }), key);

	const url = `${BASE_URL}/mysterybox?token=${encodeURIComponent(token || "")}`;

	const copyUrl = () => {
		copyText(url).then((ok) =>
			toast(ok
				? { title: "Source URL copied", status: "success", duration: 1500 }
				: { title: "Couldn't copy — reveal the URL and copy it manually", status: "error", duration: 3000 }));
	};

	// the ledger, biggest holdings first — that's who is about to spend one. the other wallets (ray guns, kits,
	// …) are WalletLists further down, which sort their own.
	const owners = useWalletRows(settings.mysteryBoxes);
	const outstanding = owners.reduce((sum, o) => sum + o.count, 0);
	const shPrize = useMemo(() => draft.prizes.find((p: any) => p.effect.kind === "shield" && p.name), [draft.prizes]);
	const shName = shPrize ? shPrize.name : "Timeout shields";
	// cumulative gift sub tallies, closest to their next box first
	const gifters = useWalletRows(settings.giftSubProgress);

	// what the /events and /text effects can point at
	const events: any[] = Array.isArray(settings.timerEvents) ? settings.timerEvents : [];
	// the broadcaster authorization the channel points listener rides on
	const pts: any = (settings.connections && settings.connections.twitchSubs) || {};
	// what chat calls the double time prize ("Pack-a-Punch"), for the reminder's label
	const dtPrize = draft.prizes.find((p: any) => p.effect.kind === "doubleTime" && p.name);
	const dtName = dtPrize ? dtPrize.name : "double time";
	const textBoxes: any[] = Array.isArray(settings.textBoxes) ? settings.textBoxes : [];

	// both kinds of box spin on the one source; say which one this is
	const runKind = run && run.kind === "wonder" ? "wonder box" : "mystery box";
	const badge = phase === "spinning"
		? <Badge colorScheme="purple">SPINNING</Badge>
		: phase === "reveal"
			? <Badge colorScheme="green">PRIZE UP</Badge>
			: <Badge>IDLE</Badge>;

	const qr = draft.quickRevive;
	const reviveBadge = revivePhase === "running"
		? <Badge colorScheme="purple">RUNNING</Badge>
		: revivePhase === "won"
			? <Badge colorScheme="green">REVIVED</Badge>
			: revivePhase === "lost"
				? <Badge colorScheme="red">FAILED</Badge>
				: <Badge>IDLE</Badge>;

	return (
		<Box maxW="960px" mx="auto" textAlign="left">
			<Text fontSize="sm" color="muted" mb={2}>
				One OBS <b>Browser</b> source for mystery boxes (and wonder boxes — see the Wonder Box tab). Boxes are
				earned from bingo, gifted subs, channel points and raffles; firesales earn wonder boxes instead. A
				holder spends one by typing <Code fontSize="xs">!{draft.command} open</Code> in chat, and the source
				spins through the prize art and stops on what they won. The prize's effect then fires for real —
				time, a pause, a clip, whatever it's set to.
			</Text>
			<Text fontSize="sm" color="muted" mb={3}>
				Size the source <b>4:3</b> (800×600 or 1024×768), same as the Firesale source. It draws nothing
				between opens, so it can stay in the scene permanently. <b>Only one box opens at a time</b> — anyone
				else who types while a box is open is ignored and keeps theirs. Everything here applies immediately —
				no Save.
			</Text>

			<Flex align="center" gap={2} mb={4} wrap="wrap">
				<MaskedUrl url={url} p={2} fontSize="xs" flex="1" minW="140px" overflowX="auto" whiteSpace="nowrap" />
				<Button size="sm" onClick={copyUrl}>Copy</Button>
			</Flex>

			{/* ---- what's happening right now ---- */}
			<Box borderWidth="1px" borderRadius="md" p={3} mb={4}>
				<Flex align="center" gap={3} mb={2} wrap="wrap">
					<Text fontWeight="bold">Live</Text>
					{badge}
					{phase !== "idle" && (
						<Text fontSize="sm" color="muted">
							<b>{run.opener}</b> ({runKind})
							{phase === "spinning" && run.endsAt ? <Tick>{() => ` — landing in ${Math.max(0, Math.ceil((run.endsAt - Date.now()) / 1000))}s`}</Tick> : ""}
							{phase === "reveal" && run.prize ? ` won ${run.prize.name || run.prize.id}` : ""}
						</Text>
					)}
					{phase !== "idle" && <Button size="xs" variant="ghost" onClick={() => stopMysteryBox(ws)}>Clear</Button>}
				</Flex>

				{/* one thing at a time: while anything is playing out, "!mb open" is answered with a reason
				    rather than queued, so it's worth showing the operator what chat is being told */}
				{!draft.allowOpening && draft.enabled && (
					<Text fontSize="sm" color="orange.300" mb={2}>
						Chat can&apos;t open boxes at the moment — they&apos;re still earning them, and you can still
						open one from here.
					</Text>
				)}
				{run && run.blocked && (
					<Text fontSize="sm" color="orange.300" mb={2}>
						Chat can&apos;t open a box right now — {run.blocked}.
					</Text>
				)}

				{/* a prize that pauses the timer outlives the reveal by minutes, so it gets its own line — and its
				    own way out, for when it has to end early */}
				{pause && (
					<Flex align="center" gap={3} mb={2} wrap="wrap">
						<Badge colorScheme="orange">{pause.rollMs ? "TIMEBOMB" : "TIMER PAUSED"}</Badge>
						<Text fontSize="sm" color="muted">
							<Tick>{() => countdown(pause.until - Date.now())}</Tick> left — {pause.reason}
							{pause.rollMs ? ` (each contribution resets it to ${Math.round(pause.rollMs / 1000)}s)` : ""}
						</Text>
						<Button size="xs" onClick={() => resumeTimer(ws)}>Resume now</Button>
					</Flex>
				)}

				{juke && (
					<Flex align="center" gap={3} mb={2} wrap="wrap">
						<Badge colorScheme="blue">JUKEBOX</Badge>
						<Text fontSize="sm" color="muted">
							{juke.track} — <Tick>{() => countdown(Date.now() - juke.startedAt)}</Tick> in ({juke.name}); boxes still open over it
						</Text>
						<Button size="xs" onClick={() => stopJukebox(ws)}>Stop</Button>
					</Flex>
				)}

				{schizo && (
					<Flex align="center" gap={3} mb={2} wrap="wrap">
						<Badge colorScheme="pink">SCHIZO</Badge>
						<Text fontSize="sm" color="muted">
							<Tick>{() => countdown(schizo.until - Date.now())}</Tick> left — the source is reading chat aloud ({schizo.name}); boxes still open over it
						</Text>
						<Button size="xs" onClick={() => stopSchizo(ws)}>Stop</Button>
					</Flex>
				)}

				{boost && (
					<Flex align="center" gap={3} mb={2} wrap="wrap">
						<Badge colorScheme="red">x{boost.factor} ON EVERYTHING</Badge>
						<Text fontSize="sm" color="muted">
							<Tick>{() => countdown(boost.until - Date.now())}</Tick> left — {boost.reason}
						</Text>
						<Button size="xs" onClick={() => endTimeBoost(ws)}>End now</Button>
					</Flex>
				)}

				<HStack spacing={2} wrap="wrap">
					<Text fontSize="sm" color="subtle">Test spin</Text>
					<Select size="sm" maxW="220px" value={openPrize} onChange={(e) => setOpenPrize(e.target.value)}>
						<option value="">(a fair draw)</option>
						{draft.prizes.map((p: any) => (
							<option key={p.id} value={p.id}>{p.name || p.id}</option>
						))}
					</Select>
					<Button size="sm" onClick={() => testMysteryBox(ws, openPrize)} isDisabled={!draft.prizes.length}>
						Spin
					</Button>
					<Text fontSize="xs" color="subtle">
						Spends nobody's box — but the prize's effect fires for real, exactly as it would in front of chat.
					</Text>
				</HStack>
			</Box>

			{/* ---- quick revive: the hand-started challenge that runs on the same source ---- */}
			<Box borderWidth="1px" borderRadius="md" p={3} mb={4}>
				<Flex align="center" gap={3} mb={2} wrap="wrap">
					<Text fontWeight="bold">Quick revive</Text>
					{reviveBadge}
					{revivePhase === "running" && (
						<Text fontSize="sm" color="muted">
							{revive.kind !== "subpoints" ? <><b>{revive.title}</b> — </> : null}
							{revive.kind === "beatemup" ? <><b>@{revive.holder}</b> has taken <b>{revive.points}</b> hit{revive.points === 1 ? "" : "s"} ({countdown(revive.points * (revive.timeoutSeconds || 0) * 1000)} timeout)</> : revive.kind === "weenie" ? <>nobody may say <b>&ldquo;{revive.phrase}&rdquo;</b></> : <><b>{revive.points}{["infection", "rollcall", "potato", "cup", "vote", "voteup", "shell", "algebra", "bff", "monkey"].includes(revive.kind) ? "" : ` / ${revive.goal}`}</b> {String(revive.unit || "sub points").toLowerCase()}</>}{revive.kind === "rollcall" && revive.called ? <> — calling <b>@{revive.called}</b></> : null}{(revive.kind === "potato" || revive.kind === "cup") && revive.holder ? <> — <b>@{revive.holder}</b> {revive.kind === "potato" ? "has it" : "is it"}</> : null}{revive.kind === "algebra" ? <> — <b>{revive.equation}</b> ({revive.wrongAnswers || 0} wrong so far)</> : null}{revive.kind === "shell" ? <> — <b>{revive.shellPlayer ? `@${revive.shellPlayer}` : "anybody (test)"}</b> picks 1 to {revive.shells}</> : null}{(revive.kind === "vote" || revive.kind === "voteup") && Array.isArray(revive.board) && revive.board.length ? <> — leading: <b>{revive.board.slice(0, revive.topCount || 1).map((v: any) => `@${v.name} (${v.votes})`).join(", ")}</b></> : null} — <Tick>{() => countdown(revive.endsAt - Date.now())}</Tick> left
						</Text>
					)}
					{(revivePhase === "won" || revivePhase === "lost") && (
						<Text fontSize="sm" color="muted">
							{revivePhase === "won" ? revive.winText : revive.failText} — {revive.kind === "beatemup" ? <><b>@{revive.holder}</b> took <b>{revive.points}</b> hit{revive.points === 1 ? "" : "s"}</> : revive.kind === "bff" ? <><b>{revive.points}</b> pair{revive.points === 1 ? "" : "s"}</> : revive.kind === "monkey" ? <><b>{revive.points}</b> monkey{revive.points === 1 ? "" : "s"} timed out</> : revive.kind === "infection" ? <><b>{revive.points}</b> infected</> : revive.kind === "rollcall" ? <><b>{revive.points}</b> answered</>
								: revive.kind === "potato" ? <><b>@{revive.holder}</b> was holding it after <b>{revive.points}</b> passes</>
								: revive.kind === "cup" ? <><b>@{revive.holder}</b> wins</>
								: revive.kind === "algebra" ? (revive.winner ? <><b>@{revive.winner}</b> solved it — x = {revive.xAnswer}</> : <>nobody solved it — x = {revive.xAnswer}</>)
								: revive.kind === "shell" ? (revive.shellPick ? <><b>@{revive.shellPickedBy}</b> picked #{revive.shellPick}; it was under #{revive.shellAnswer}</> : <>no pick; it was under #{revive.shellAnswer}</>)
								: revive.kind === "voteup" ? <>winner: <b>{(revive.board || []).slice(0, 1).map((v: any) => `@${v.name}`).join("") || "nobody"}</b></>
								: revive.kind === "vote" ? <>voted out: <b>{(revive.board || []).slice(0, revive.topCount || 1).map((v: any) => `@${v.name}`).join(", ") || "nobody"}</b></>
								: revive.kind === "weenie" ? (revive.saidBy ? <><b>@{revive.saidBy}</b> said it</> : <>nobody said it</>) : <>chat got <b>{revive.points} / {revive.goal}</b> {String(revive.unit || "sub points").toLowerCase()}</>}
						</Text>
					)}
					<Box flex="1" />
					<Button
						size="sm"
						colorScheme="green"
						isDisabled={revivePhase !== "idle" || phase !== "idle"}
						title={phase !== "idle" ? "Wait for the box on screen to finish" : ""}
						onClick={() => startQuickRevive(ws)}
					>
						Start quick revive
					</Button>
					{revivePhase !== "idle" && (
						<Button size="xs" variant="ghost" onClick={() => stopQuickRevive(ws)}>
							{revivePhase === "running" ? "Call off" : "Clear"}
						</Button>
					)}
				</Flex>
				<Text fontSize="xs" color="subtle" mb={3}>
					Chat gets <b>{qr.seconds}s</b> to put up <b>{qr.points}</b> sub points, on the Mystery Box source. Points
					are weighted the way Twitch weights them: Tier 1 and Prime count 1, Tier 2 counts 2, Tier 3 counts 6,
					and a gift bomb counts every sub in it. A YouTube or Kick membership counts 1. Subs a mod adds by hand
					count too, so <Code fontSize="xs">twitch sub_t3</Code> in the Terminal is how you rehearse it — or
					start and stop it from there with <Code fontSize="xs">mb revive</Code> and <Code fontSize="xs">mb revive stop</Code>.
					Boxes can&apos;t be opened while it runs.
				</Text>

				<VStack align="stretch" spacing={2}>
					<HStack spacing={2} wrap="wrap">
						<Text fontSize="sm" color="muted">Chat gets</Text>
						<NumberField width="90px" min={5} max={3600} value={qr.seconds} onCommit={(n) => patchRevive({ seconds: n }, "qrsec")} />
						<Text fontSize="sm" color="muted">seconds to reach</Text>
						<NumberField width="90px" min={1} max={100000} value={qr.points} onCommit={(n) => patchRevive({ points: n }, "qrpts")} />
						<Text fontSize="sm" color="muted">sub points. Result stays up</Text>
						<NumberField width="80px" min={1} max={60} value={qr.holdSec} onCommit={(n) => patchRevive({ holdSec: n }, "qrhold")} />
						<Text fontSize="sm" color="muted">s</Text>
						<HStack spacing={1} ml={2}>
							<Switch size="sm" isChecked={qr.announce} onChange={(e) => patchRevive({ announce: e.target.checked })} />
							<Text fontSize="sm" color="muted">Announce in chat</Text>
						</HStack>
					</HStack>

					<HStack spacing={2} wrap="wrap">
						<Text fontSize="sm" color="muted">Title</Text>
						<Input
							size="sm"
							maxW="220px"
							value={qr.title}
							onChange={(e) => patchRevive({ title: e.target.value }, "qrtitle")}
						/>
						<Text fontSize="sm" color="muted" ml={2}>Music loop</Text>
						<Select
							size="sm"
							maxW="240px"
							value={qr.music}
							onChange={(e) => patchRevive({ music: e.target.value })}
						>
							<option value="">(no music)</option>
							{SOUND_OPTIONS}
						</Select>
						<Text fontSize="sm" color="muted">Vol</Text>
						<input
							type="range"
							min={0}
							max={1}
							step={0.05}
							value={qr.musicVolume}
							onChange={(e) => patchRevive({ musicVolume: Number(e.target.value) }, "qrmv")}
						/>
						<Text fontSize="xs" color="subtle">loops while the clock runs, stops the moment it&apos;s decided</Text>
					</HStack>

					<HStack spacing={2} wrap="wrap">
						<Badge colorScheme="green">WIN</Badge>
						<Select
							size="sm"
							maxW="240px"
							value={qr.winSound}
							onChange={(e) => patchRevive({ winSound: e.target.value })}
						>
							<option value="">(sound: none)</option>
							{SOUND_OPTIONS}
						</Select>
						<Text fontSize="sm" color="muted">Vol</Text>
						<input
							type="range"
							min={0}
							max={1}
							step={0.05}
							value={qr.winVolume}
							onChange={(e) => patchRevive({ winVolume: Number(e.target.value) }, "qrwv")}
						/>
						<Input
							size="sm"
							maxW="260px"
							placeholder="What goes up on stream"
							value={qr.winText}
							onChange={(e) => patchRevive({ winText: e.target.value }, "qrwt")}
						/>
					</HStack>

					<HStack spacing={2} wrap="wrap">
						<Badge colorScheme="red">FAIL</Badge>
						<Select
							size="sm"
							maxW="240px"
							value={qr.failSound}
							onChange={(e) => patchRevive({ failSound: e.target.value })}
						>
							<option value="">(sound: none)</option>
							{SOUND_OPTIONS}
						</Select>
						<Text fontSize="sm" color="muted">Vol</Text>
						<input
							type="range"
							min={0}
							max={1}
							step={0.05}
							value={qr.failVolume}
							onChange={(e) => patchRevive({ failVolume: Number(e.target.value) }, "qrfv")}
						/>
						<Input
							size="sm"
							maxW="260px"
							placeholder="What goes up on stream"
							value={qr.failText}
							onChange={(e) => patchRevive({ failText: e.target.value }, "qrft")}
						/>
					</HStack>
				</VStack>
			</Box>

			{/* ---- who is holding boxes ---- */}
			<Box borderWidth="1px" borderRadius="md" p={3} mb={4}>
				<Flex align="center" gap={3} mb={2} wrap="wrap">
					<Text fontWeight="bold">Boxes owed</Text>
					<Text fontSize="sm" color="muted">
						{outstanding} unopened across {owners.length} {owners.length === 1 ? "person" : "people"}
					</Text>
				</Flex>

				{owners.length === 0 && (
					<Text fontSize="sm" color="subtle" mb={2}>
						Nobody is holding a box yet. They come from bingo, gifted subs, channel points and raffles —
						or hand one out below.
					</Text>
				)}

				<VStack align="stretch" spacing={1} mb={3} maxH="220px" overflowY="auto">
					{owners.map((o) => (
						<Flex key={o.key} align="center" gap={2} fontSize="sm">
							<Text flex="1" minW="140px">{o.name}</Text>
							<Badge colorScheme={o.count > 0 ? "yellow" : "gray"}>{o.count}</Badge>
							<Button size="xs" variant="ghost" onClick={() => giveMysteryBox(ws, o.key, 1)}>+1</Button>
							<Button size="xs" variant="ghost" onClick={() => giveMysteryBox(ws, o.key, -1)}>−1</Button>
						</Flex>
					))}
				</VStack>

				<HStack spacing={2} mb={2} wrap="wrap">
					<Input
						size="sm"
						maxW="200px"
						placeholder="Twitch name"
						value={giveName}
						onChange={(e) => setGiveName(e.target.value)}
					/>
					<NumberField width="90px" min={1} max={99} value={giveCount} onCommit={setGiveCount} />
					<Button
						size="sm"
						isDisabled={!giveName.trim()}
						onClick={() => { giveMysteryBox(ws, giveName.trim(), giveCount); setGiveName(""); }}
					>
						Give
					</Button>
				</HStack>

				<Divider my={2} />
				<Text fontSize="xs" color="subtle" mb={2}>
					A box can be credited to a display name (a bingo winner, a gifter) that isn't the Twitch login
					that types <Code fontSize="xs">!{draft.command} open</Code>. When they differ, move the boxes
					across — mystery boxes, wonder boxes and everything else they hold go together:
				</Text>
				<HStack spacing={2} wrap="wrap">
					<Input size="sm" maxW="180px" placeholder="From (the name above)" value={mergeFrom} onChange={(e) => setMergeFrom(e.target.value)} />
					<Text fontSize="sm" color="subtle">→</Text>
					<Input size="sm" maxW="180px" placeholder="To (their Twitch login)" value={mergeTo} onChange={(e) => setMergeTo(e.target.value)} />
					<Button
						size="sm"
						isDisabled={!mergeFrom.trim() || !mergeTo.trim()}
						onClick={() => { renameMysteryBoxOwner(ws, mergeFrom.trim(), mergeTo.trim()); setMergeFrom(""); setMergeTo(""); }}
					>
						Move
					</Button>
				</HStack>
			</Box>

			<WalletList ws={ws} ledger={settings.rayguns} give={giveRaygun} color="red" title="Ray gun shots"
				blurb="unfired — each one times somebody out" command={draft.raygunCommand} />
			<WalletList ws={ws} ledger={settings.thunderguns} give={giveThundergun} color="purple" title="Thunder gun shots"
				blurb="unfired — each one times somebody out for 20 minutes" command={draft.thundergunCommand} />
			<WalletList ws={ws} ledger={settings.fuckYouGuns} give={giveFuckYouGun} color="orange" title="Fuck you gun shots"
				blurb="unfired — each one times somebody out for 24 hours" command={draft.fuckYouGunCommand} />
			<WalletList ws={ws} ledger={settings.firstAid} give={giveFirstAid} color="green" title="First aid kits"
				blurb="unused — each one ends somebody's timeout" command={draft.firstAidCommand} />
			<WalletList ws={ws} ledger={settings.iceStaffs} give={giveIceStaff} color="cyan" title="Ice staffs"
				blurb="unused — each one freezes the timer like the timebomb" command={draft.iceStaffCommand} untargeted />
			<WalletList ws={ws} ledger={settings.monkeyBombs} give={giveMonkeyBomb} color="orange" title="Monkey bombs"
				blurb="unthrown — each one starts a monkey bomb" command={draft.monkeyCommand} untargeted />
			<WalletList ws={ws} ledger={settings.doubleTime} give={giveDoubleTime} color="green" title={dtPrize ? dtPrize.name : "Double time"}
				blurb="banked — each one doubles that person's next contribution" />
			<WalletList ws={ws} ledger={settings.shields} give={giveShield} color="blue" title={shName}
				blurb="banked — each one blocks that person's next timeout from the bot" />

			{/* ---- the prizes ---- */}
			<HStack spacing={2} mb={2} wrap="wrap">
				<Text fontWeight="bold">Profile</Text>
				<Badge colorScheme="blue" textTransform="none">{activeProfile || "no profile"}</Badge>
				<ProfileSetBy settings={settings} box="mystery" />
			</HStack>
			<BoxCategories ws={ws} settings={settings} />
			<PrizeList
				prizes={draft.prizes}
				activeProfile={activeProfile}
				onProfile={onProfile}
				patch={patch}
				onTest={onTest}
				events={events}
				textBoxes={textBoxes}
				listId="mb-profiles"
				what="box"
				wonderProfile={(settings.wonderBoxSettings && settings.wonderBoxSettings.activeProfile) || ""}
			/>

			{/* ---- how it behaves ---- */}
			<Text fontWeight="bold" mb={2}>Behaviour</Text>
			<VStack align="stretch" spacing={3} mb={5}>
				<HStack spacing={3} wrap="wrap">
					<HStack spacing={2}>
						<Switch isChecked={draft.enabled} onChange={(e) => patch({ enabled: e.target.checked })} />
						<Text fontSize="sm">Mystery boxes on</Text>
					</HStack>
					<HStack spacing={2}>
						<Switch
							isChecked={draft.allowOpening}
							isDisabled={!draft.enabled}
							onChange={(e) => patch({ allowOpening: e.target.checked })}
						/>
						<Text fontSize="sm">Chat can open them</Text>
					</HStack>
					<HStack spacing={1}>
						<Text fontSize="sm" color="muted">Cooldown</Text>
						<NumberField width="80px" min={0} max={3600} value={draft.cooldownSec} onCommit={(n) => patch({ cooldownSec: n }, "cooldown")} />
						<Text fontSize="sm" color="muted">sec after a box finishes</Text>
					</HStack>
					<HStack spacing={1}>
						<Text fontSize="sm" color="muted">Command</Text>
						<Text fontSize="sm" color="subtle">!</Text>
						<Input
							size="sm"
							maxW="110px"
							value={draft.command}
							onChange={(e) => patch({ command: e.target.value.replace(/^!/, "") }, "cmd")}
						/>
					</HStack>
					<HStack spacing={1}>
						<Text fontSize="sm" color="muted">Ray gun</Text>
						<Text fontSize="sm" color="subtle">!</Text>
						<Input
							size="sm"
							maxW="110px"
							value={draft.raygunCommand}
							onChange={(e) => patch({ raygunCommand: e.target.value.replace(/^!/, "") }, "rcmd")}
						/>
					</HStack>
					<HStack spacing={1}>
						<Text fontSize="sm" color="muted">Thunder gun</Text>
						<Text fontSize="sm" color="subtle">!</Text>
						<Input
							size="sm"
							maxW="110px"
							value={draft.thundergunCommand}
							onChange={(e) => patch({ thundergunCommand: e.target.value.replace(/^!/, "") }, "tcmd")}
						/>
					</HStack>
					<HStack spacing={1}>
						<Text fontSize="sm" color="muted">Fuck you gun</Text>
						<Text fontSize="sm" color="subtle">!</Text>
						<Input
							size="sm"
							maxW="110px"
							value={draft.fuckYouGunCommand}
							onChange={(e) => patch({ fuckYouGunCommand: e.target.value.replace(/^!/, "") }, "fycmd")}
						/>
					</HStack>
					<HStack spacing={1}>
						<Text fontSize="sm" color="muted">Ice staff</Text>
						<Text fontSize="sm" color="subtle">!</Text>
						<Input
							size="sm"
							maxW="110px"
							value={draft.iceStaffCommand}
							onChange={(e) => patch({ iceStaffCommand: e.target.value.replace(/^!/, "") }, "iccmd")}
						/>
					</HStack>
					<HStack spacing={1}>
						<Text fontSize="sm" color="muted">Monkey bomb</Text>
						<Text fontSize="sm" color="subtle">!</Text>
						<Input
							size="sm"
							maxW="110px"
							value={draft.monkeyCommand}
							onChange={(e) => patch({ monkeyCommand: e.target.value.replace(/^!/, "") }, "mkcmd")}
						/>
					</HStack>
					<HStack spacing={1}>
						<Text fontSize="sm" color="muted">First aid</Text>
						<Text fontSize="sm" color="subtle">!</Text>
						<Input
							size="sm"
							maxW="110px"
							value={draft.firstAidCommand}
							onChange={(e) => patch({ firstAidCommand: e.target.value.replace(/^!/, "") }, "facmd")}
						/>
					</HStack>
					<HStack spacing={1}>
						<Text fontSize="sm" color="muted"><Code fontSize="xs">!{draft.raygunCommand} random</Code> hits anyone who typed in the last</Text>
						<NumberField width="80px" min={1} max={60} value={draft.randomShotMin} onCommit={(n) => patch({ randomShotMin: n }, "rsmin")} />
						<Text fontSize="sm" color="subtle">min (also the thunder gun and fuck you gun)</Text>
					</HStack>
				</HStack>
				<Text fontSize="xs" color="subtle">
					Chat types <Code fontSize="xs">!{draft.command} open</Code> to open one and{" "}
					<Code fontSize="xs">!{draft.command} count</Code> to ask how many they have.
					{" "}Turning <b>Chat can open them</b> off holds the spins back without stopping anyone earning —
					boxes still bank up and you can still open and test them from here. Turning <b>Mystery boxes</b>{" "}
					off stops the earning too. <b>Cooldown</b> makes chat wait that long after any box (mystery or
					wonder) finishes before opening the next mystery box; 0 means no wait.
				</Text>
				<HStack spacing={3} wrap="wrap">
					<HStack spacing={2}>
						<Switch
							isChecked={draft.remindUnopened}
							isDisabled={!draft.enabled}
							onChange={(e) => patch({ remindUnopened: e.target.checked })}
						/>
						<Text fontSize="sm">Remind people with unopened boxes or an unspent {dtName} when they chat</Text>
					</HStack>
					<HStack spacing={1}>
						<Text fontSize="sm" color="muted">at most once every</Text>
						<NumberField width="80px" min={5} max={1440} value={draft.remindEveryMin} onCommit={(n) => patch({ remindEveryMin: n }, "remind")} />
						<Text fontSize="sm" color="muted">min per person</Text>
					</HStack>
				</HStack>

				{/* channel points: a redemption banks boxes, it never opens one — only one box runs at a time */}
				<HStack spacing={3} wrap="wrap">
					<HStack spacing={2}>
						<Switch
							isChecked={draft.pointsEnabled}
							isDisabled={!draft.enabled}
							onChange={(e) => patch({ pointsEnabled: e.target.checked })}
						/>
						<Text fontSize="sm">Channel points reward</Text>
					</HStack>
					<Input
						size="sm"
						maxW="240px"
						placeholder="Reward title, exactly as on Twitch"
						value={draft.pointsReward}
						onChange={(e) => patch({ pointsReward: e.target.value }, "ptsr")}
					/>
					<HStack spacing={1}>
						<Text fontSize="sm" color="muted">gives</Text>
						<NumberField width="70px" min={1} max={99} value={draft.pointsBoxes} onCommit={(n) => patch({ pointsBoxes: n }, "ptsb")} />
						<Text fontSize="sm" color="muted">box{draft.pointsBoxes === 1 ? "" : "es"}</Text>
					</HStack>
					{draft.pointsEnabled && (
						!pts.authorized
							? <Badge colorScheme="red">authorize Twitch active subs first</Badge>
							: pts.pointsOk
								? <Badge colorScheme="green">listening</Badge>
								: <Badge colorScheme="red">not listening</Badge>
					)}
				</HStack>
				{draft.pointsEnabled && pts.authorized && !pts.pointsOk && pts.pointsError && (
					<Text fontSize="xs" color="red.300">{pts.pointsError}</Text>
				)}
				<Text fontSize="xs" color="subtle">
					Make the reward on Twitch (Creator Dashboard → Viewer Rewards → Channel Points) and type its title here.
					Redeeming it puts boxes in the viewer&apos;s wallet. It doesn&apos;t open one, so it never clashes with a box
					that&apos;s already running; they open it with <Code fontSize="xs">!{draft.command} open</Code> when they like.
					This uses the broadcaster authorization from <b>Twitch active subs</b> on the Connections tab. If you
					authorized that before channel points were added, authorize it again.
				</Text>


				<HStack spacing={3} wrap="wrap">
					<HStack spacing={1}>
						<Text fontSize="sm" color="muted">Spin for</Text>
						<NumberField width="90px" min={1} max={30} value={draft.spinSec} onCommit={(n) => patch({ spinSec: n }, "spin")} />
						<Text fontSize="sm" color="subtle">sec</Text>
					</HStack>
					<HStack spacing={1}>
						<Text fontSize="sm" color="muted">flying past</Text>
						<NumberField
							width="100px"
							min={MIN_SPIN_TILES}
							max={MAX_SPIN_TILES}
							value={draft.spinTiles}
							onCommit={(n) => patch({ spinTiles: n }, "tiles")}
						/>
						<Text fontSize="sm" color="subtle">prizes</Text>
					</HStack>
					<HStack spacing={1}>
						<Text fontSize="sm" color="muted">Hold the prize</Text>
						<NumberField width="90px" min={1} max={60} value={draft.revealHoldSec} onCommit={(n) => patch({ revealHoldSec: n }, "hold")} />
						<Text fontSize="sm" color="subtle">sec</Text>
					</HStack>
				</HStack>

				<Text fontSize="xs" color="subtle">
					That averages <b>{(draft.spinTiles / draft.spinSec).toFixed(1)} prizes a second</b> — nearer{" "}
					{((draft.spinTiles / draft.spinSec) * 3).toFixed(0)} off the line, easing down to a stop on the
					one that won. The spin always takes the seconds you set, so sending more past it makes the reel
					faster rather than the spin longer.
				</Text>

				<HStack spacing={2} wrap="wrap">
					<Text fontSize="sm" color="muted">Spin music</Text>
					<Select size="sm" maxW="260px" value={draft.music} onChange={(e) => patch({ music: e.target.value })}>
						<option value="">(none)</option>
						{SOUND_OPTIONS}
					</Select>
					<Text fontSize="sm" color="muted">Vol</Text>
					<input
						type="range"
						min={0}
						max={1}
						step={0.05}
						value={draft.volume}
						onChange={(e) => patch({ volume: Number(e.target.value) }, "vol")}
					/>
				</HStack>

				<HStack spacing={4} wrap="wrap">
					<HStack spacing={2}>
						<Text fontSize="sm" color="muted">Fill</Text>
						<Select
							size="sm"
							maxW="150px"
							value={draft.bgColor === "transparent" ? "transparent" : "color"}
							onChange={(e) => patch({ bgColor: e.target.value === "transparent" ? "transparent" : "#000000" })}
						>
							<option value="transparent">Transparent</option>
							<option value="color">Solid colour</option>
						</Select>
						{draft.bgColor !== "transparent" && (
							<input type="color" value={draft.bgColor} onChange={(e) => patch({ bgColor: e.target.value }, "bg")} />
						)}
					</HStack>
					<HStack spacing={2}>
						<Text fontSize="sm" color="muted">Title</Text>
						<input type="color" value={draft.titleColor} onChange={(e) => patch({ titleColor: e.target.value }, "title")} />
					</HStack>
					<HStack spacing={2}>
						<Text fontSize="sm" color="muted">Names</Text>
						<input type="color" value={draft.nameColor} onChange={(e) => patch({ nameColor: e.target.value }, "name")} />
					</HStack>
				</HStack>
			</VStack>

			{/* ---- what earns a box ---- */}
			<Text fontWeight="bold" mb={2}>What earns a box</Text>
			<VStack align="stretch" spacing={3} mb={5} opacity={draft.enabled ? 1 : 0.6}>
				<Text fontSize="xs" color="subtle">
					Firesales earn <b>wonder boxes</b> now — their settings are on the Wonder Box tab. Bingo winners
					earn mystery boxes (3 / 2 / 1 for the first three), and so do raffles and the channel points
					reward above.
				</Text>
				<Box borderWidth="1px" borderRadius="md" p={3}>
					{miGifts && (
						<Text fontSize="sm" color="orange.300" mb={2}>
							During Twitch Plays, gifted subs earn <b>Michelin boxes</b> instead (Michelin Box tab). The switch below is
							for the rest of the time. The count per box and the mode apply to both.
						</Text>
					)}
					<HStack spacing={2} mb={draft.giftSubsEnabled || miGifts ? 2 : 0}>
						<Switch isChecked={draft.giftSubsEnabled} onChange={(e) => patch({ giftSubsEnabled: e.target.checked })} />
						<Text fontSize="sm" fontWeight="bold">Gifted subs</Text>
						{!draft.giftSubsEnabled && <Badge>OFF</Badge>}
					</HStack>
					{(draft.giftSubsEnabled || miGifts) && (<>
						<HStack spacing={2} wrap="wrap" mb={2}>
							<Text fontSize="sm" color="muted">One box per</Text>
							<NumberField width="80px" min={1} max={1000} value={draft.giftSubsPerBox} onCommit={(n) => patch({ giftSubsPerBox: n }, "gift")} />
							<Text fontSize="sm" color="muted">gifted subs,</Text>
							<Select size="sm" maxW="160px" value={draft.giftSubsMode} onChange={(e) => patch({ giftSubsMode: e.target.value })}>
								<option value="batch">All at once</option>
								<option value="cumulative">Cumulative</option>
							</Select>
						</HStack>
						<Text fontSize="xs" color="subtle">
							{draft.giftSubsMode === "cumulative"
								? <>Every <b>{draft.giftSubsPerBox}</b> subs someone gifts earns them a box, however many gifts it takes — the leftover carries over to their next gift.</>
								: <>Someone has to gift <b>{draft.giftSubsPerBox}</b> subs in one go to earn a box (twice that in one go earns two). Smaller gifts don&apos;t add up.</>}
							{" "}Counts subs on Twitch, YouTube and Kick, whatever the tier. Anonymous gifts earn nothing.
						</Text>
						{draft.giftSubsMode === "cumulative" && (
							<Box mt={2}>
								<Flex align="center" gap={2} mb={1}>
									<Text fontSize="sm" fontWeight="bold" flex="1">Toward their next box</Text>
									<Button size="xs" variant="ghost" isDisabled={gifters.length === 0} onClick={() => clearGiftSubProgress(ws)}>
										reset all
									</Button>
								</Flex>
								{gifters.length === 0 && (
									<Text fontSize="xs" color="subtle">Nobody is part of the way there yet.</Text>
								)}
								<VStack align="stretch" spacing={0} maxH="160px" overflowY="auto">
									{gifters.map((g) => (
										<Flex key={g.key} align="center" gap={2}>
											<Text fontSize="sm" flex="1">{g.name}</Text>
											<Text fontSize="sm" color="muted">{g.count} / {draft.giftSubsPerBox}</Text>
										</Flex>
									))}
								</VStack>
							</Box>
						)}
					</>)}
				</Box>
			</VStack>

			<Text fontSize="xs" color="subtle">
				Prize art lives in <Code fontSize="xs">front/public/prizes</Code> and sounds in{" "}
				<Code fontSize="xs">front/public/media</Code>. Both lists are read when the site starts, so a file
				dropped in while it's running needs a restart before it shows up here.
			</Text>
		</Box>
	);
};

export default MysteryBox;
