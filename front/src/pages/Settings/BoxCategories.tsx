import React, { useEffect, useRef, useState } from "react";
import { Badge, Box, Button, Checkbox, Flex, HStack, Input, Select, Switch, Text, VStack } from "@chakra-ui/react";
import { setBoxCategories, searchTwitchCategories } from "../../Api";
import { canonMysteryBox, prizeProfiles } from "../../mysterybox";

const NO_PROFILE = "(no profile — just the always-on prizes)";

// who put a box's profile in play: the twitch category, or a person at the picker
export const ProfileSetBy: React.FC<{ settings: any; box: "mystery" | "wonder" }> = ({ settings, box }) => {
	const by = settings.boxCategories && settings.boxCategories.setBy && settings.boxCategories.setBy[box];
	if (!by)
		return null;
	return by.by === "category"
		? <Badge colorScheme="purple" textTransform="none">set by category: {by.category}</Badge>
		: <Badge textTransform="none">picked by hand</Badge>;
};

// Twitch categories that switch the box profile by themselves (back/src/boxCategories.ts). It sits next to the
// profile picker on the Mystery Box tab and covers the wonder box too, since both draw on the same profiles.
const BoxCategories: React.FC<{ ws: any; settings: any }> = ({ ws, settings }) => {
	const c = settings.boxCategories || {};
	const links: any[] = Array.isArray(c.links) ? c.links : [];
	const current = c.current || {};
	const boxes = c.boxes || {};
	const [query, setQuery] = useState("");
	const [found, setFound] = useState<any[] | null>(null);
	const [searching, setSearching] = useState(false);
	const [error, setError] = useState("");
	const asked = useRef("");
	const giveUp = useRef<any>(0);

	useEffect(() => {
		if (!ws)
			return;
		const onMessage = (e: MessageEvent) => {
			let r: any;
			try {
				r = JSON.parse(e.data).twitchCategories;
			} catch {
				return;
			}
			if (!r || r.query !== asked.current)
				return;
			clearTimeout(giveUp.current);
			setSearching(false);
			setError(r.error || "");
			setFound(r.error ? null : r.categories);
		};
		ws.addEventListener("message", onMessage);
		return () => {
			clearTimeout(giveUp.current);
			ws.removeEventListener("message", onMessage);
		};
	}, [ws]);

	const search = () => {
		const q = query.trim();
		if (!q)
			return;
		asked.current = q;
		setSearching(true);
		setError("");
		setFound(null);
		clearTimeout(giveUp.current);
		giveUp.current = setTimeout(() => {
			setSearching(false);
			setError("No answer from the timer. Try again.");
		}, 40000);
		searchTwitchCategories(ws, q);
	};

	const save = (p: any) => setBoxCategories(ws, p);
	const mystery = (settings.mysteryBoxSettings && settings.mysteryBoxSettings.activeProfile) || "";
	const linked = (id: string) => links.some((l) => l.id === id);
	// starts on what's playing now, so adding a category never switches anything by itself
	const add = (cat: any) => {
		if (!linked(cat.id))
			save({ links: [...links, { id: cat.id, name: cat.name, profile: mystery }] });
	};

	// every edit sends the whole list of links, so there must be one to start from
	if (!settings.boxCategories)
		return null;

	const profiles = prizeProfiles(canonMysteryBox(settings.mysteryBoxSettings).prizes);
	const picker = (value: string, onChange: (v: string) => void, label: string) => (
		<Select size="sm" maxW="260px" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
			<option value="">{NO_PROFILE}</option>
			{/* a linked profile whose last prize was moved out stays visible, or the row would show the wrong thing */}
			{(value && !profiles.includes(value) ? [...profiles, value] : profiles).map((n) => (
				<option key={n} value={n}>{n}{profiles.includes(n) ? "" : " (no prizes in it)"}</option>
			))}
		</Select>
	);

	return (
		<Box borderWidth="1px" borderRadius="md" p={3} mb={3}>
			<HStack spacing={2} mb={2} wrap="wrap">
				<Switch isChecked={!!c.enabled} onChange={(e) => save({ enabled: e.target.checked })} aria-label="Switch profile with the Twitch category" />
				<Text fontSize="sm" fontWeight="bold">Switch profile with the Twitch category</Text>
				{current.id
					? <Badge colorScheme="purple" textTransform="none">now: {current.name}</Badge>
					: <Badge>category not read yet</Badge>}
			</HStack>
			{!c.ready && (
				<Text fontSize="sm" color="orange.300" mb={2}>
					Needs <b>Twitch — active subs</b> authorized on the Connections tab. That&apos;s what tells the timer
					your category.
				</Text>
			)}
			{c.ready && c.error && (
				<Text fontSize="sm" color="red.300" mb={2}>Couldn&apos;t read the category: {c.error}</Text>
			)}
			<Text fontSize="xs" color="subtle" mb={3}>
				Changing your category on Twitch to one of these puts its profile in play. A profile you pick by hand
				stays until the category next changes. Boxes people hold aren&apos;t touched, and a box that&apos;s already
				spinning finishes with the prizes it started with.
			</Text>

			<VStack align="stretch" spacing={2} mb={3}>
				{links.map((l) => (
					<Flex key={l.id} align="center" gap={2} wrap="wrap">
						<Text fontSize="sm" flex="1" minW="160px">
							{l.name} {l.id === current.id && <Badge colorScheme="green">now</Badge>}
						</Text>
						{picker(l.profile, (v) => save({ links: links.map((x) => (x.id === l.id ? { ...x, profile: v } : x)) }), `Profile for ${l.name}`)}
						<Button size="xs" variant="ghost" onClick={() => save({ links: links.filter((x) => x.id !== l.id) })}>remove</Button>
					</Flex>
				))}
				{links.length === 0 && <Text fontSize="sm" color="subtle">No categories linked yet.</Text>}
			</VStack>

			<HStack spacing={2} mb={2} wrap="wrap">
				<Input
					size="sm"
					maxW="240px"
					placeholder="Search Twitch categories"
					value={query}
					isDisabled={!c.ready}
					onChange={(e) => setQuery(e.target.value)}
					onKeyDown={(e) => { if (e.key === "Enter") search(); }}
				/>
				<Button size="sm" onClick={search} isLoading={searching} isDisabled={!c.ready || !query.trim()}>Search</Button>
				{current.id && (
					<Button size="sm" variant="outline" isDisabled={linked(current.id)} onClick={() => add(current)}>
						{linked(current.id) ? "Current category is linked" : `Add current category (${current.name})`}
					</Button>
				)}
			</HStack>
			{error && <Text fontSize="sm" color="red.300" mb={2}>{error}</Text>}
			{found && found.length === 0 && <Text fontSize="sm" color="subtle" mb={2}>No category found.</Text>}
			{found && found.length > 0 && (
				<VStack align="stretch" spacing={1} mb={2} maxH="200px" overflowY="auto">
					{found.map((f) => (
						<Flex key={f.id} align="center" gap={2}>
							<Text fontSize="sm" flex="1">{f.name}</Text>
							<Button size="xs" isDisabled={linked(f.id)} onClick={() => add(f)}>{linked(f.id) ? "linked" : "Add"}</Button>
						</Flex>
					))}
				</VStack>
			)}

			<HStack spacing={2} mb={2} wrap="wrap">
				<Text fontSize="sm" color="muted">Any other category</Text>
				<Select size="sm" maxW="200px" aria-label="Any other category" value={c.useDefault ? "default" : "keep"} onChange={(e) => save({ useDefault: e.target.value === "default" })}>
					<option value="keep">keeps what&apos;s playing</option>
					<option value="default">switches to…</option>
				</Select>
				{c.useDefault && picker(c.defaultProfile || "", (v) => save({ defaultProfile: v }), "Profile for any other category")}
			</HStack>
			<HStack spacing={4} wrap="wrap">
				<Text fontSize="sm" color="muted">Switches</Text>
				<Checkbox size="sm" isChecked={boxes.mystery !== false} onChange={(e) => save({ boxes: { mystery: e.target.checked } })}>mystery box</Checkbox>
				<Checkbox size="sm" isChecked={boxes.wonder !== false} onChange={(e) => save({ boxes: { wonder: e.target.checked } })}>wonder box</Checkbox>
			</HStack>
		</Box>
	);
};

export default BoxCategories;
