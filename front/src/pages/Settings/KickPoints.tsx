import React, { useEffect, useState } from "react";
import { Box, Button, Code, HStack, Input, Switch, Text, VStack, useToast } from "@chakra-ui/react";
import { getKickLog, setConnection } from "../../Api";

// kick channel point rewards that add time: sign in to kick once, then pick the rewards and what each is worth.
// lives inside the Kick section of the Connections tab. the work is in back/src/platforms/kickPoints.ts.

const minutes = (seconds: number) => String(Math.round((seconds / 60) * 100) / 100);

const RewardRow: React.FC<{ title: string; note: string; seconds: number; onSet: (seconds: number) => void }> = ({ title, note, seconds, onSet }) => {
	const [draft, setDraft] = useState(minutes(seconds || 60));
	useEffect(() => {
		if (seconds) setDraft(minutes(seconds));
	}, [seconds]);
	const wanted = Math.round(Number(draft) * 60);
	const valid = Number.isFinite(wanted) && wanted >= 1;
	const save = () => {
		if (valid && seconds && wanted !== seconds) onSet(wanted);
	};
	return (
		<HStack>
			<Switch isChecked={!!seconds} isDisabled={!seconds && !valid} onChange={(e) => onSet(e.target.checked ? wanted : 0)} aria-label={`${title} adds time`} />
			<Box flex="1" minW={0}>
				<Text fontSize="sm" noOfLines={1}>{title}</Text>
				{note && <Text fontSize="xs" color="subtle">{note}</Text>}
			</Box>
			<Input
				size="sm"
				width="80px"
				type="number"
				min={0}
				step={0.5}
				value={draft}
				isInvalid={!valid}
				aria-label={`Minutes added by ${title}`}
				onChange={(e) => setDraft(e.currentTarget.value)}
				onBlur={save}
				onKeyDown={(e) => { if (e.key === "Enter") save(); }}
			/>
			<Text fontSize="sm" color="subtle">min</Text>
		</HStack>
	);
};

const KickPoints: React.FC<{ ws: any; kp: any; ago: (ts?: number) => string }> = ({ ws, kp, ago }) => {
	const [id, setId] = useState("");
	const [secret, setSecret] = useState("");
	const [pasted, setPasted] = useState("");
	const [showApp, setShowApp] = useState(false);
	const toast = useToast();
	// asked for on the click, so the answer that comes back is the file to save
	const saveLog = () => {
		const onMessage = (e: MessageEvent) => {
			let text: any;
			try {
				text = JSON.parse(e.data).kickLog;
			} catch {
				return;
			}
			if (typeof text !== "string") return;
			stop();
			if (!text) {
				toast({ title: "Nothing in the Kick log yet", status: "info", duration: 3000 });
				return;
			}
			const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
			const a = document.createElement("a");
			a.href = url;
			a.download = `kick-redemptions-${new Date().toISOString().slice(0, 10)}.txt`;
			a.click();
			setTimeout(() => URL.revokeObjectURL(url), 10000);
		};
		const timer = setTimeout(() => {
			stop();
			toast({ title: "The timer didn't send the log. Try again.", status: "error", duration: 3000 });
		}, 10000);
		const stop = () => {
			clearTimeout(timer);
			ws.removeEventListener("message", onMessage);
		};
		ws.addEventListener("message", onMessage);
		getKickLog(ws);
	};
	const set = (config: any) => setConnection(ws, "kickpoints", config);
	const picked: any[] = kp.rewards || [];
	const list: any[] = kp.list || [];
	// a reward that counts but isn't on kick's list any more (deleted, or the list hasn't loaded) still shows
	const rows = list.concat(picked.filter((p) => !list.some((r) => r.id === p.id)).map((p) => ({ ...p, missing: true })));
	const noAccept = list.some((r) => picked.some((p) => p.id === r.id) && !r.canAccept && !r.skipsQueue);
	const appForm = !kp.hasApp || showApp;

	return (
		<VStack align="stretch" spacing={3} mt={4} pt={4} borderTopWidth="1px">
			<HStack justify="space-between">
				<Text fontWeight={600}>Channel point rewards</Text>
				{kp.authorized && <Switch isChecked={!!kp.enabled} onChange={(e) => set({ enabled: e.target.checked })} aria-label="Channel point rewards add time" />}
			</HStack>
			<Text fontSize="sm" color="muted">
				Adds time by itself when somebody redeems a reward you pick here. Each redemption counts once and adds exactly
				the time you set: the cap and stop at zero apply, but bonfire sales, double time and drops don't.
			</Text>
			{!!kp.error && (
				<Box bg="dangerBg" borderWidth="1px" borderColor="dangerLine" borderRadius="md" px={3} py={2}>
					<Text fontSize="sm" color="danger">{kp.error}</Text>
				</Box>
			)}

			{appForm && (
				<>
					<Box fontSize="sm" color="muted">
						<Text>
							<b>1.</b> On Kick, go to{" "}
							<Text as="a" href="https://kick.com/settings/developer" target="_blank" rel="noreferrer" color="purple.300" textDecoration="underline">
								Settings → Developer
							</Text>{" "}
							(it needs 2FA switched on) and create an app. Set its Redirect URL to exactly this:
						</Text>
						<Code my={1}>{kp.redirect}</Code>
						<Text><b>2.</b> Paste the app's Client ID and Client Secret here.</Text>
					</Box>
					<HStack>
						<Input placeholder="Client ID" value={id} onChange={(e) => setId(e.currentTarget.value)} width="200px" />
						<Input type="password" placeholder="Client Secret" value={secret} onChange={(e) => setSecret(e.currentTarget.value)} width="200px" />
						<Button
							colorScheme="purple"
							isDisabled={!id.trim() || !secret.trim()}
							onClick={() => {
								set({ clientId: id.trim(), clientSecret: secret.trim() });
								setId("");
								setSecret("");
								setShowApp(false);
							}}
						>
							Save app
						</Button>
					</HStack>
				</>
			)}

			{kp.authUrl ? (
				<Box borderWidth="1px" borderRadius="md" borderColor="purple.300" p={3}>
					<Text fontSize="sm">
						<Text as="a" href={kp.authUrl} target="_blank" rel="noreferrer" color="purple.300" textDecoration="underline" fontWeight={600}>
							Open Kick
						</Text>{" "}
						signed in as the streamer, and approve it. Kick then sends you to a page that <b>won't load</b>. That's
						expected: copy the whole address of that page and paste it here.
					</Text>
					<HStack mt={2}>
						<Input
							type="password"
							autoComplete="off"
							placeholder={`${kp.redirect}?code=...`}
							value={pasted}
							onChange={(e) => setPasted(e.currentTarget.value)}
						/>
						<Button colorScheme="purple" isDisabled={!pasted.trim()} onClick={() => { set({ callback: pasted.trim() }); setPasted(""); }}>
							Finish
						</Button>
					</HStack>
				</Box>
			) : kp.hasApp && (!kp.authorized || kp.error) ? (
				<Button colorScheme="purple" alignSelf="flex-start" onClick={() => set({ authorize: true })}>Connect Kick</Button>
			) : null}

			{kp.authorized && (
				<>
					<Text fontSize="sm">Switch on the rewards that add time, and set how many minutes each one adds.</Text>
					{rows.map((r) => (
						<RewardRow
							key={r.id}
							title={r.title}
							note={r.missing ? (kp.ok ? "not on Kick's list any more" : "") : `${r.cost} points${r.enabled ? "" : ", off or paused on Kick"}`}
							seconds={(picked.find((p) => p.id === r.id) || {}).seconds || 0}
							onSet={(seconds) => set({ reward: { id: r.id, seconds } })}
						/>
					))}
					{!rows.length && kp.ok && <Text fontSize="sm" color="subtle">No rewards on this channel yet. Make one on Kick, then refresh the list.</Text>}
					{!kp.enabled && <Text fontSize="sm" color="warn">Switched off: redemptions made now won't add time, even after it's back on.</Text>}
					{noAccept && (
						<Text fontSize="xs" color="subtle">
							Time is added either way, but Kick only lets an app accept redemptions of rewards that app created, so
							the ones for your own reward stay in Kick's request queue. If you don't want them piling up there, set
							the reward to skip the request queue on Kick.
						</Text>
					)}
					{!!kp.acceptError && <Text fontSize="xs" color="warn">{kp.acceptError}</Text>}
					<Text fontSize="xs" color="subtle">
						Connected to {kp.channel || "Kick"}
						{kp.last ? `. Last added: ${minutes(kp.last.seconds)} min, ${kp.last.title}${kp.last.by ? ` from ${kp.last.by}` : ""}, ${ago(kp.last.at)}` : ""}
					</Text>
					<HStack spacing={4}>
						<Button size="xs" variant="link" colorScheme="purple" onClick={() => set({ refresh: true })}>refresh list</Button>
						<Button size="xs" variant="link" colorScheme="purple" onClick={saveLog}>download log</Button>
						<Button size="xs" variant="link" colorScheme="purple" onClick={() => set({ authorize: true })}>sign in again</Button>
						<Button size="xs" variant="link" colorScheme="purple" onClick={() => setShowApp((v) => !v)}>change app</Button>
						<Button size="xs" variant="link" colorScheme="purple" onClick={() => set({ disconnect: true })}>disconnect</Button>
					</HStack>
				</>
			)}
			{kp.hasApp && !kp.authorized && !showApp && (
				<Button size="xs" variant="link" colorScheme="purple" alignSelf="flex-start" onClick={() => setShowApp(true)}>change app</Button>
			)}
		</VStack>
	);
};

export default KickPoints;
