import { FormEvent, useEffect, useState } from "react";
import {
	Box, Button, FormControl, FormHelperText, FormLabel, HStack, Input,
	Select, SimpleGrid, Switch, Text, VStack, useToast,
} from "@chakra-ui/react";
import { setWidgetSettings } from "../../Api";
import { BASE_URL } from "../../Consts";
import { copyText } from "../../copy";
import DayClockDisplay, { useDayClockNow } from "../../DayClockDisplay";
import { DayClockSettings, dayClockDay } from "../../dayClock";
import MaskedUrl from "../../MaskedUrl";

type Draft = Partial<Omit<DayClockSettings, "day" | "setAt" | "fontSize">> & {
	day?: string;
	fontSize?: string;
};

const MAX_DAY = 100000;
const MIN_FONT_SIZE = 8;
const MAX_FONT_SIZE = 400;
const CHROMA_GREEN = "#00ff00";

export default function DayClock({ ws, token, settings, active, saveResult }: {
	ws: WebSocket;
	token: string;
	settings: DayClockSettings;
	active: boolean;
	saveResult: { saved: boolean } | null;
}) {
	const toast = useToast();
	const [draft, setDraft] = useState<Draft>({});
	const [saving, setSaving] = useState(false);
	const { day, fontSize, ...edits } = draft;
	const view = { ...settings, ...edits, rollover: draft.rollover || settings.rollover };
	const now = useDayClockNow(active, view.showSeconds);
	const currentDay = dayClockDay(settings, now);
	const editedDay = Number(day);
	const editedFontSize = Number(fontSize);
	const validDay = Number.isInteger(editedDay) && editedDay >= 1 && editedDay <= MAX_DAY;
	const validFontSize = Number.isInteger(editedFontSize) && editedFontSize >= MIN_FONT_SIZE && editedFontSize <= MAX_FONT_SIZE;
	const preview = {
		...view,
		day: validDay ? editedDay : settings.day,
		setAt: validDay ? now : settings.setAt,
		fontSize: validFontSize ? editedFontSize : settings.fontSize,
	};
	const transparent = view.bgColor === "transparent";
	const url = `${BASE_URL}/dayclock?token=${encodeURIComponent(token)}`;

	useEffect(() => {
		if (!saveResult) return;
		setSaving(false);
		if (saveResult.saved) setDraft({});
	}, [saveResult]);

	const edit = (change: Draft) => setDraft((previous) => ({ ...previous, ...change }));
	const apply = (event: FormEvent) => {
		event.preventDefault();
		if (saving || Object.keys(draft).length === 0) return;
		if (ws.readyState !== WebSocket.OPEN) {
			toast({ title: "The timer is reconnecting", status: "error", duration: 3000 });
			return;
		}
		setWidgetSettings(ws, {
			dayClock: {
				...edits,
				// a new rollover time alone keeps the day on screen: it is re-anchored at what is shown now
				...(validDay ? { day: editedDay } : draft.rollover && draft.rollover !== settings.rollover ? { day: currentDay } : {}),
				...(validFontSize ? { fontSize: editedFontSize } : {}),
			},
		});
		setSaving(true);
	};
	const copyUrl = async () => {
		const copied = await copyText(url);
		toast(copied
			? { title: "Source URL copied", status: "success", duration: 1500 }
			: { title: "Reveal the URL to copy it manually", status: "error", duration: 3000 });
	};

	return (
		<VStack as="form" onSubmit={apply} align="stretch" spacing={4} textAlign="left">
			<Box borderWidth="1px" borderRadius="md" p={3}>
				<Text fontSize="sm" mb={2}>OBS Browser Source</Text>
				<HStack>
					<MaskedUrl url={url} p={2} fontSize="xs" flex="1" minW={0} overflowX="auto" whiteSpace="nowrap" />
					<Button type="button" size="sm" onClick={copyUrl}>Copy</Button>
				</HStack>
				<Text fontSize="sm" mt={4} mb={2}>Live preview</Text>
				<Box
					borderRadius="md"
					overflowX="auto"
					background={transparent ? "repeating-conic-gradient(#3d3d3d 0% 25%, #2b2b2b 0% 50%) 0 / 18px 18px" : view.bgColor}
				>
					<Box w="max-content" minW="100%" h="88px">
						<DayClockDisplay settings={preview} now={now} fontSize={Math.min(preview.fontSize, 32)} />
					</Box>
				</Box>
			</Box>

			<SimpleGrid as="fieldset" disabled={saving} minW={0} columns={{ base: 1, md: 2, xl: 3 }} spacing={4} borderWidth="1px" borderRadius="md" p={3}>
				<FormControl>
					<FormLabel fontSize="sm">Current day</FormLabel>
					<Input size="sm" type="number" min={1} max={day === undefined ? undefined : MAX_DAY} step={1} required value={day ?? currentDay} onChange={(e) => edit({ day: e.target.value })} />
					<FormHelperText color="muted">Enter the day number that should be shown right now.</FormHelperText>
				</FormControl>
				<FormControl>
					<FormLabel fontSize="sm">Day changes at</FormLabel>
					<Input size="sm" type="time" required value={draft.rollover ?? view.rollover} onChange={(e) => edit({ rollover: e.target.value })} />
					<FormHelperText color="muted">The day goes up by one at this Eastern time each day.</FormHelperText>
				</FormControl>
				<FormControl>
					<FormLabel fontSize="sm">Day label</FormLabel>
					<Input size="sm" maxLength={24} value={view.label} onChange={(e) => edit({ label: e.target.value })} />
					<FormHelperText color="muted">This text appears before the day number.</FormHelperText>
				</FormControl>
				<FormControl>
					<FormLabel fontSize="sm">Clock format</FormLabel>
					<Select size="sm" value={view.hourFormat} onChange={(e) => edit({ hourFormat: e.target.value === "24h" ? "24h" : "12h" })}>
						<option value="12h">12-hour</option>
						<option value="24h">24-hour</option>
					</Select>
					<FormHelperText color="muted">Choose how the Eastern time is displayed.</FormHelperText>
				</FormControl>
				<FormControl>
					<FormLabel fontSize="sm">Show seconds</FormLabel>
					<Switch isChecked={view.showSeconds} onChange={(e) => edit({ showSeconds: e.target.checked })} />
					<FormHelperText color="muted">Turn on the live seconds display.</FormHelperText>
				</FormControl>
				<FormControl>
					<FormLabel fontSize="sm">Font size</FormLabel>
					<Input size="sm" type="number" min={MIN_FONT_SIZE} max={MAX_FONT_SIZE} step={1} required value={fontSize ?? view.fontSize} onChange={(e) => edit({ fontSize: e.target.value })} />
					<FormHelperText color="muted">Set the overlay text size in pixels.</FormHelperText>
				</FormControl>
				<FormControl>
					<FormLabel fontSize="sm">Text colour</FormLabel>
					<Input type="color" w="42px" p={1} cursor="pointer" value={view.color} onChange={(e) => edit({ color: e.target.value })} />
					<FormHelperText color="muted">Choose the colour of the day and time.</FormHelperText>
				</FormControl>
				<FormControl>
					<FormLabel fontSize="sm">Background</FormLabel>
					<HStack wrap="wrap">
						<Input type="color" w="42px" p={1} cursor="pointer" opacity={transparent ? 0.4 : 1} value={transparent ? CHROMA_GREEN : view.bgColor} onChange={(e) => edit({ bgColor: e.target.value })} />
						<Button type="button" size="xs" isDisabled={view.bgColor.toLowerCase() === CHROMA_GREEN} onClick={() => edit({ bgColor: CHROMA_GREEN })}>Chroma green</Button>
						<Button type="button" size="xs" isDisabled={transparent} onClick={() => edit({ bgColor: "transparent" })}>Transparent</Button>
					</HStack>
					<FormHelperText color="muted">Choose a fill or use transparency to show the OBS scene behind the text.</FormHelperText>
				</FormControl>
			</SimpleGrid>
			<Button type="submit" alignSelf="flex-start" size="sm" colorScheme="blue" isLoading={saving} isDisabled={Object.keys(draft).length === 0}>
				Apply changes
			</Button>
		</VStack>
	);
}
