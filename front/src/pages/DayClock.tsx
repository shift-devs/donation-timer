import { useEffect, useState } from "react";
import { WS_URL } from "../Consts";
import DayClockDisplay, { useDayClockNow } from "../DayClockDisplay";
import type { DayClockSettings } from "../dayClock";
import { TRANSPARENT_BODY_CSS } from "../textEffect";

export default function DayClock() {
	const token = new URLSearchParams(window.location.search).get("token");
	const [settings, setSettings] = useState<DayClockSettings | null>(null);
	const now = useDayClockNow(settings !== null, settings?.showSeconds ?? false);

	useEffect(() => {
		if (!token) return;
		let ws: WebSocket;
		let reconnect: ReturnType<typeof setTimeout>;
		const connect = () => {
			ws = new WebSocket(`${WS_URL}?token=${encodeURIComponent(token)}&page=dayclock`);
			ws.onmessage = ({ data }) => {
				const response = JSON.parse(data);
				if (response.dayClock) setSettings(response.dayClock);
			};
			ws.onclose = () => { reconnect = setTimeout(connect, 5000); };
			ws.onerror = () => ws.close();
		};
		connect();
		return () => {
			clearTimeout(reconnect);
			ws.onclose = ws.onmessage = ws.onerror = null;
			ws.close();
		};
	}, [token]);

	return (
		<>
			<style>{TRANSPARENT_BODY_CSS}</style>
			{settings && (
				<div style={{ position: "fixed", inset: 0, overflow: "hidden" }}>
					<DayClockDisplay settings={settings} now={now} />
				</div>
			)}
		</>
	);
}
