import React, { useCallback, useState } from "react";
import { Badge, Box, Button, Code, Flex, HStack, Input, Select, Switch, Text, VStack } from "@chakra-ui/react";
import { setMichelinBoxSettings, giveMysteryBox, testMysteryBox, stopMysteryBox } from "../../Api";
import NumberField from "../../NumberField";
import { canonMichelinBox, prizeImageSrc } from "../../mysterybox";
import { BOX_GAMES, gamePrizes } from "../../michelinGames";
import { PRIZE_IMAGES, PRIZE_IMAGE_OPTIONS, SOUND_OPTIONS } from "./EffectFields";
import { useSyncedDraft } from "./useSyncedDraft";

// The Michelin box: Hell's Slophouse's kitchen events as a third box. It spins on the same /mysterybox source and
// the same reel, with its own wallet and its own command (!mib), and what it lands on runs in the game with the
// opener. While the game's kitchen is open (the stream is in Twitch Plays) Michelin boxes are on and mystery and
// wonder boxes are off; the rest of the time it's the other way round. Everything applies immediately — no Save.
const ago = (at: number) => {
	const s = Math.max(0, Math.round((Date.now() - at) / 1000));
	return s < 60 ? `${s}s ago` : `${Math.round(s / 60)} min ago`;
};

const MichelinBox: React.FC<{ ws: any; settings: any; run: any }> = ({ ws, settings, run }) => {
	const send = useCallback((next: any) => setMichelinBoxSettings(ws, next), [ws]);
	const { draft, patch } = useSyncedDraft(settings.michelinBoxSettings, canonMichelinBox, send);
	const [giveName, setGiveName] = useState("");
	const [giveCount, setGiveCount] = useState(1);
	const [openPrize, setOpenPrize] = useState("");

	const state = settings.michelin || {};
	const live = !!state.live;
	const game = state.game || {};
	const pending: any[] = Array.isArray(state.pending) ? state.pending : [];
	const phase: string = (run && run.phase) || "idle";
	const mine = phase !== "idle" && run && run.kind === "michelin";
	const mb = settings.mysteryBoxSettings || {};
	const mbCommand = mb.command || "mb";
	const wbCommand = (settings.wonderBoxSettings && settings.wonderBoxSettings.command) || "wb";

	const boxes: { [key: string]: any } = settings.michelinBoxes || {};
	const owners = Object.keys(boxes)
		.map((k) => ({ key: k, name: boxes[k].name || k, count: boxes[k].count || 0 }))
		.filter((o) => o.count > 0)
		.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
	const outstanding = owners.reduce((sum, o) => sum + o.count, 0);
	// every game has its own list. the tab follows the game that's on until another one is picked
	const playing: string = state.playing || "kitchen";
	const [picked, setPicked] = useState("");
	const shown = picked || playing;
	const prizes: any[] = gamePrizes(draft.prizes, draft.games, shown);
	const inPlay = prizes.filter((p) => p.enabled && p.weight > 0);
	const total = inPlay.reduce((sum, p) => sum + p.weight, 0);
	const patchPrize = (id: string, fields: any, key?: string) =>
		patch((d: any) => BOX_GAMES[shown]
			? { games: { ...d.games, [shown]: { ...(d.games[shown] || {}), [id]: { ...((d.games[shown] || {})[id] || {}), ...fields } } } }
			: { prizes: d.prizes.map((p: any) => (p.id === id ? { ...p, ...fields } : p)) }, key && shown + key);
	const resetPrize = (id: string) =>
		patch((d: any) => ({ games: { ...d.games, [shown]: { ...(d.games[shown] || {}), [id]: {} } } }));
	const changed = (id: string) => !!((draft.games[shown] || {})[id]);
	// only the game that's on can be rehearsed: the reel and the event are that game's
	const testable: any[] = gamePrizes(draft.prizes, draft.games, playing);

	const gameLine = !game.at
		? "The game hasn't said yet. Hell's Slophouse 0.8.5 or newer reports it every few seconds while its timer link is live."
		: game.known
			? `The game says its kitchen is ${game.open ? "OPEN (Twitch Plays)" : "closed"} — ${ago(game.at)}${game.version ? `, version ${game.version}` : ""}.`
			: `The game last reported ${ago(game.at)}, so it counts as closed.`;

	return (
		<Box maxW="960px" mx="auto" textAlign="left">
			<Text fontSize="sm" color="muted" mb={3}>
				Hell&apos;s Slophouse&apos;s <b>events</b> as a third box, a different set for each of its games, with its own wallet. Chat opens one with{" "}
				<Code fontSize="xs">!{draft.command} open</Code> and counts with <Code fontSize="xs">!{draft.command} count</Code>. During Twitch Plays, while mystery boxes are off, chat&apos;s usual{" "}
				<Code fontSize="xs">!{mbCommand} open</Code> and <Code fontSize="xs">!{mbCommand} count</Code> work on Michelin boxes too, and the bot says{" "}
				<Code fontSize="xs">!{mbCommand}</Code>; mods
				get give / take / stop / test, and the Terminal takes <Code fontSize="xs">mib …</Code>. It spins on the same{" "}
				<b>/mysterybox</b> source with the Mystery Box tab&apos;s reel speed and hold, and the item it lands on <b>runs in
				the game</b> with whoever opened it. If the game can&apos;t run it, the box goes back to them. While the
				kitchen is open (<b>Twitch Plays</b>), Michelin boxes are on and mystery and wonder boxes are off; the rest
				of the time it&apos;s the other way round. Nobody loses any box they hold either way. Weapon items (ray gun shots,
				thunder gun, ice staff, PHD Flopper…) go into the <b>same stock</b> as the mystery box&apos;s. During Twitch Plays every
				held weapon works <b>only in the game that&apos;s on</b> (no Twitch timeouts, no timer freeze); the rest of the time, as always. The game&apos;s own box
				rewards (a perfect plate, the episode MVP, <Code fontSize="xs">!mib buy</Code> with game credit) put boxes in this
				wallet, and box games, raffles and drops can pay Michelin boxes too (pick it as their box kind).
			</Text>

			{/* ---- which boxes are on ---- */}
			<Box borderWidth="1px" borderRadius="md" p={3} mb={4}>
				<Flex align="center" gap={3} mb={2} wrap="wrap">
					<Text fontWeight="bold">Right now</Text>
					{!draft.enabled ? <Badge>MICHELIN BOXES OFF</Badge>
						: live ? <Badge colorScheme="red">MICHELIN BOXES ON · mystery &amp; wonder off</Badge>
							: <Badge colorScheme="green">MYSTERY &amp; WONDER BOXES ON · Michelin waiting</Badge>}
					<Select size="sm" maxW="290px" value={draft.mode} isDisabled={!draft.enabled} onChange={(e) => patch({ mode: e.target.value })}>
						<option value="auto">Auto: follow the game&apos;s kitchen</option>
						<option value="on">On: Michelin boxes now, whatever the game says</option>
						<option value="off">Off: never switch over</option>
					</Select>
				</Flex>
				<Text fontSize="sm" color="muted" mb={2}>{gameLine}</Text>
				{mine
					? (
						<Flex align="center" gap={2} mb={2} wrap="wrap">
							<Badge colorScheme={phase === "spinning" ? "red" : "green"}>{phase === "spinning" ? "SPINNING" : "LANDED"}</Badge>
							<Text fontSize="sm" color="muted"><b>{run.opener}</b>{phase === "reveal" && run.prize ? ` got ${run.prize.name || run.prize.id}` : ""}</Text>
							<Button size="xs" variant="ghost" onClick={() => stopMysteryBox(ws)}>Clear</Button>
						</Flex>
					)
					: null}
				{pending.map((o: any) => (
					<Text key={o.id} fontSize="sm" color="orange.300">
						{o.title} for {o.by}: {o.taken ? `the game has it, waiting for the kitchen (${ago(o.taken)})` : `on its way to the game (${ago(o.at)})`}.
					</Text>
				))}
				{draft.enabled && run && run.blockedMichelin && (
					<Text fontSize="sm" color="subtle" mb={2}>Chat can&apos;t open a Michelin box right now — {run.blockedMichelin}.</Text>
				)}
				<HStack spacing={2} wrap="wrap" mt={2}>
					<Text fontSize="sm" color="subtle">Test spin</Text>
					<Select size="sm" maxW="220px" value={openPrize} onChange={(e) => setOpenPrize(e.target.value)}>
						<option value="">(a fair draw)</option>
						{testable.map((p: any) => (<option key={p.id} value={p.id}>{p.name}</option>))}
					</Select>
					<Button size="sm" onClick={() => testMysteryBox(ws, openPrize, "michelin")}>Spin</Button>
					<Text fontSize="xs" color="subtle">Spends nobody&apos;s box and doesn&apos;t reach the game (its desk can start any event itself).</Text>
				</HStack>
			</Box>

			{/* ---- who is holding them ---- */}
			<Box borderWidth="1px" borderRadius="md" p={3} mb={4}>
				<Flex align="center" gap={3} mb={2} wrap="wrap">
					<Text fontWeight="bold">Michelin boxes owed</Text>
					<Text fontSize="sm" color="muted">{outstanding} unopened across {owners.length} {owners.length === 1 ? "person" : "people"}</Text>
				</Flex>
				<VStack align="stretch" spacing={1} mb={3} maxH="220px" overflowY="auto">
					{owners.map((o) => (
						<Flex key={o.key} align="center" gap={2} fontSize="sm">
							<Text flex="1" minW="140px">{o.name}</Text>
							<Badge colorScheme="yellow">{o.count}</Badge>
							<Button size="xs" variant="ghost" onClick={() => giveMysteryBox(ws, o.key, 1, "michelin")}>+1</Button>
							<Button size="xs" variant="ghost" onClick={() => giveMysteryBox(ws, o.key, -1, "michelin")}>−1</Button>
						</Flex>
					))}
				</VStack>
				<HStack spacing={2} wrap="wrap">
					<Input size="sm" maxW="200px" placeholder="Twitch name" value={giveName} onChange={(e) => setGiveName(e.target.value)} />
					<NumberField width="90px" min={1} max={99} value={giveCount} onCommit={setGiveCount} />
					<Button size="sm" isDisabled={!giveName.trim()} onClick={() => { giveMysteryBox(ws, giveName.trim(), giveCount, "michelin"); setGiveName(""); }}>
						Give
					</Button>
				</HStack>
			</Box>

			{/* ---- the items, per game ---- */}
			<Box borderWidth="1px" borderRadius="md" p={3} mb={4}>
				<Flex align="center" gap={3} mb={2} wrap="wrap">
					<Text fontWeight="bold">Items</Text>
					<Badge colorScheme={inPlay.length ? "green" : "red"}>{inPlay.length} of {prizes.length} in play</Badge>
					<Select size="sm" maxW="260px" value={shown} onChange={(e) => setPicked(e.target.value)}>
						<option value="kitchen">Hell&apos;s Slophouse (the kitchen){playing === "kitchen" ? " · on now" : ""}</option>
						{Object.keys(BOX_GAMES).map((g) => (<option key={g} value={g}>{BOX_GAMES[g].title}{playing === g ? " · on now" : ""}</option>))}
					</Select>
					<Text fontSize="xs" color="subtle">
						Each game has its own list, and boxes use the one that&apos;s on. Another game&apos;s shared items start from the kitchen&apos;s
						rarity, picture and sound until you change them there. Rarity works like the mystery box&apos;s: an item&apos;s odds are its rarity over the total. 0 or off keeps it out.
					</Text>
				</Flex>
				<VStack align="stretch" spacing={3}>
					{prizes.map((p: any) => {
						const img = prizeImageSrc(p.image);
						return (
							<Box key={p.id} borderWidth="1px" borderRadius="md" p={2} opacity={p.enabled ? 1 : 0.55}>
								<Flex align="center" gap={2} wrap="wrap" mb={1}>
									<Switch isChecked={p.enabled} onChange={(e) => patchPrize(p.id, { enabled: e.target.checked })} />
									{img ? <img src={img} alt="" style={{ width: 32, height: 32, objectFit: "contain" }} /> : null}
									<Input size="sm" maxW="230px" value={p.name} onChange={(e) => patchPrize(p.id, { name: e.target.value }, `n${p.id}`)} />
									<Code fontSize="xs">{p.id}</Code>
									<Text fontSize="sm" color="muted">rarity</Text>
									<NumberField width="80px" min={0} max={1000} value={p.weight} onCommit={(n) => patchPrize(p.id, { weight: n }, `w${p.id}`)} />
									<Badge colorScheme="blue">{total && p.enabled && p.weight > 0 ? ((p.weight / total) * 100).toFixed(1) : "0"}%</Badge>
									{p.type === "weapon" ? (<>
										<Text fontSize="sm" color="muted">gives</Text>
										<NumberField width="70px" min={1} max={99} value={p.charges} onCommit={(n) => patchPrize(p.id, { charges: n }, `c${p.id}`)} />
										<Text fontSize="sm" color="muted">{p.id === "shield" ? "(same stock as the mystery box's)" : "charges (same stock as the mystery box's)"}</Text>
									</>) : p.id === "nuke" && shown === "kitchen" ? null : (<>
										<Text fontSize="sm" color="muted">{p.id === "extra" ? "adds" : p.id === "timebomb" && shown === "kitchen" ? "fuse" : "lasts"}</Text>
										<NumberField width="80px" min={1} max={3600} value={p.seconds} onCommit={(n) => patchPrize(p.id, { seconds: n }, `s${p.id}`)} />
										<Text fontSize="sm" color="muted">{p.id === "extra" ? "sec of subathon time" : "sec"}</Text>
									</>)}
									{p.own && <Badge colorScheme="purple">only here</Badge>}
									<Button size="xs" variant="ghost" isDisabled={shown !== playing} onClick={() => testMysteryBox(ws, p.id, "michelin")}>Test</Button>
									{changed(p.id) && <Button size="xs" variant="ghost" onClick={() => resetPrize(p.id)}>Reset</Button>}
								</Flex>
								<Flex align="center" gap={2} wrap="wrap">
									<Input size="sm" maxW="320px" placeholder="line under the name on stream" value={p.blurb} onChange={(e) => patchPrize(p.id, { blurb: e.target.value }, `b${p.id}`)} />
									<Select size="sm" maxW="180px" value={PRIZE_IMAGES.includes(p.image) ? p.image : ""} onChange={(e) => patchPrize(p.id, { image: e.target.value })}>
										<option value="">(image: none)</option>
										{PRIZE_IMAGE_OPTIONS}
									</Select>
									<Input size="sm" maxW="200px" placeholder="…or an image URL" value={PRIZE_IMAGES.includes(p.image) ? "" : p.image} onChange={(e) => patchPrize(p.id, { image: e.target.value }, `i${p.id}`)} />
									<Select size="sm" maxW="180px" value={p.sound} onChange={(e) => patchPrize(p.id, { sound: e.target.value })}>
										<option value="">(sound: none)</option>
										{SOUND_OPTIONS}
									</Select>
								</Flex>
								{p.id === "birth" && shown === "kitchen" && (
									<Text fontSize="xs" color="subtle" mt={1}>Needs a cook who can give birth in the game; with nobody, the game gives the box back.</Text>
								)}
							</Box>
						);
					})}
				</VStack>
			</Box>

			{/* ---- how it behaves ---- */}
			<Text fontWeight="bold" mb={2}>Behaviour</Text>
			<VStack align="stretch" spacing={3} mb={5}>
				<HStack spacing={3} wrap="wrap">
					<HStack spacing={2}>
						<Switch isChecked={draft.enabled} onChange={(e) => patch({ enabled: e.target.checked })} />
						<Text fontSize="sm">Michelin boxes on</Text>
					</HStack>
					<HStack spacing={2}>
						<Switch isChecked={draft.allowOpening} isDisabled={!draft.enabled} onChange={(e) => patch({ allowOpening: e.target.checked })} />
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
						<Input size="sm" maxW="110px" value={draft.command} onChange={(e) => patch({ command: e.target.value.replace(/^!/, "") }, "cmd")} />
					</HStack>
				</HStack>
				{(draft.command === mbCommand || draft.command === wbCommand) && (
					<Text fontSize="xs" color="red.300">That&apos;s another box&apos;s command too. Pick another.</Text>
				)}
				{draft.command !== "mib" && (
					<Text fontSize="xs" color="orange.300">The game still answers !mib buy, and tells players to use !mib — keep it at mib unless you change the game too.</Text>
				)}
				<HStack spacing={2}>
					<Switch isChecked={draft.giftSubs} isDisabled={!draft.enabled} onChange={(e) => patch({ giftSubs: e.target.checked })} />
					<Text fontSize="sm">
						Gifted subs earn Michelin boxes during Twitch Plays, and mystery boxes the rest of the time
						(every {mb.giftSubsPerBox || 25} gifted subs, {mb.giftSubsMode === "cumulative" ? "added up per gifter" : "in one gift"}
						{" "}— set on the Mystery Box tab). Off: they earn mystery boxes during Twitch Plays too.
					</Text>
				</HStack>
				<HStack spacing={2} wrap="wrap">
					<Text fontSize="sm" color="muted">Spin music</Text>
					<Select size="sm" maxW="260px" value={draft.music} onChange={(e) => patch({ music: e.target.value })}>
						<option value="">(same as the mystery box)</option>
						{SOUND_OPTIONS}
					</Select>
					{draft.music && (<>
						<Text fontSize="sm" color="muted">Vol</Text>
						<input type="range" min={0} max={1} step={0.05} value={draft.volume} onChange={(e) => patch({ volume: Number(e.target.value) }, "vol")} />
					</>)}
				</HStack>
				<HStack spacing={4} wrap="wrap">
					<HStack spacing={2}>
						<Text fontSize="sm" color="muted">Title colour</Text>
						<input type="color" value={draft.titleColor} onChange={(e) => patch({ titleColor: e.target.value }, "mititle")} />
					</HStack>
					<HStack spacing={2}>
						<Text fontSize="sm" color="muted">Pulse colour</Text>
						<input type="color" value={draft.pulseColor} onChange={(e) => patch({ pulseColor: e.target.value }, "mipulse")} />
					</HStack>
					<Text fontSize="xs" color="subtle">the reel gets a kitchen look (stars, a checked rail) in these colours</Text>
				</HStack>
			</VStack>
		</Box>
	);
};

export default MichelinBox;
