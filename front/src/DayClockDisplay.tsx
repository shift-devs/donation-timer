import { useEffect, useMemo, useState } from "react";
import { DayClockSettings, EASTERN_TIME_ZONE, dayClockDay } from "./dayClock";
import { TEXT_FONTS } from "./textBox";

export function useDayClockNow(active: boolean, showSeconds: boolean): number {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		if (!active) return;
		let timer: ReturnType<typeof setTimeout>;
		const step = showSeconds ? 1000 : 60_000;
		const tick = () => {
			const current = Date.now();
			setNow(current);
			timer = setTimeout(tick, step - current % step);
		};
		tick();
		return () => clearTimeout(timer);
	}, [active, showSeconds]);
	return now;
}

export default function DayClockDisplay({ settings, now, fontSize = settings.fontSize }: {
	settings: DayClockSettings;
	now: number;
	fontSize?: number;
}) {
	const { hourFormat, showSeconds } = settings;
	const clock = useMemo(() => new Intl.DateTimeFormat("en-US", {
		timeZone: EASTERN_TIME_ZONE,
		hour: hourFormat === "24h" ? "2-digit" : "numeric",
		minute: "2-digit",
		second: showSeconds ? "2-digit" : undefined,
		hourCycle: hourFormat === "24h" ? "h23" : "h12",
		timeZoneName: "short",
	}), [hourFormat, showSeconds]);

	return (
		<div style={{
			display: "flex",
			alignItems: "center",
			justifyContent: "center",
			gap: "0.75em",
			width: "100%",
			height: "100%",
			padding: "0.2em 0.35em",
			boxSizing: "border-box",
			whiteSpace: "nowrap",
			fontFamily: TEXT_FONTS.sans.stack,
			fontWeight: TEXT_FONTS.sans.boldWeight,
			fontVariantNumeric: "tabular-nums",
			fontSize,
			lineHeight: 1.1,
			color: settings.color,
			background: settings.bgColor,
			textShadow: "0 0.04em 0.12em rgba(0, 0, 0, 0.55)",
		}}>
			<span>{settings.label && `${settings.label} `}{dayClockDay(settings, now)}</span>
			<span>{clock.format(now)}</span>
		</div>
	);
}
