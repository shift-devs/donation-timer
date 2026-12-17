export const EASTERN_TIME_ZONE = "America/New_York";

export type DayClockSettings = {
	day: number;
	setAt: number | null;
	rollover: string;
	label: string;
	hourFormat: "12h" | "24h";
	showSeconds: boolean;
	fontSize: number;
	color: string;
	bgColor: string;
};

const DAY_MS = 86_400_000;
const easternParts = new Intl.DateTimeFormat("en-US", {
	timeZone: EASTERN_TIME_ZONE,
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
	hour: "2-digit",
	minute: "2-digit",
	second: "2-digit",
	hourCycle: "h23",
});

// Encode Eastern wall time as UTC to do calendar arithmetic without the host's local time zone.
function easternWallTime(instant: number): number {
	const parts = Object.fromEntries(easternParts.formatToParts(instant).map(({ type, value }) => [type, Number(value)]));
	return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
}

function rolloverInstant(date: number, minutes: number): number {
	const wallTime = date + minutes * 60_000;
	const before = easternWallTime(date) - date;
	const after = easternWallTime(date + DAY_MS) - (date + DAY_MS);
	const withBefore = wallTime - before;
	const withAfter = wallTime - after;

	// Eastern's offset changes between these UTC midnights on transition dates. Prefer the first
	// occurrence of a repeated time. A skipped time advances by the size of the gap (02:30 → 03:30).
	if (before === after || easternWallTime(withBefore) === wallTime || easternWallTime(withAfter) !== wallTime)
		return withBefore;
	return withAfter;
}

export function dayClockDay({ day, setAt, rollover }: Pick<DayClockSettings, "day" | "setAt" | "rollover">, now: number): number {
	if (setAt === null || now <= setAt)
		return day;

	const startDate = Math.floor(easternWallTime(setAt) / DAY_MS) * DAY_MS;
	const today = Math.floor(easternWallTime(now) / DAY_MS) * DAY_MS;
	const [hours, minutes] = rollover.split(":").map(Number);
	const rolloverMinutes = hours * 60 + minutes;
	const startRollover = rolloverInstant(startDate, rolloverMinutes);
	const todayRollover = today === startDate ? startRollover : rolloverInstant(today, rolloverMinutes);

	// All dates between the endpoints have one rollover each. Only the endpoint dates need an instant.
	return day + (today - startDate) / DAY_MS + Number(now >= todayRollover) - Number(setAt >= startRollover);
}
