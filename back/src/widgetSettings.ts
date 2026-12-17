// per-user widget appearance, synced to /widget clients. this file owns validating untrusted client input.
// align drives the timer's justification on both the /widget source and the dashboard's own timer, so the
// two always look the same. left matches what /widget has always rendered.
// alertBgColor is the /fwalert purchase-alert source's fill, kept separate from the timer's bgColor so the
// two browser sources can be keyed on different colors. it also accepts "transparent", which lets obs
// composite the alert straight over the scene with no color key at all.
// peakHour is the highest whole hour the timer has ever shown (299 once it has read 299:xx:xx), kept here
// because every timer source already receives this blob. while the timer is back inside that hour, the digits
// pulse peakColor — if peakEnabled. it only goes up (see notePeakHour in timer.ts) or is reset by hand.
export const DEFAULT_DAY_CLOCK = {
    day: 1,
    setAt: null as number | null,
    rollover: "00:00",
    label: "DAY",
    hourFormat: "12h" as "12h" | "24h",
    showSeconds: false,
    fontSize: 64,
    color: "#ffffff",
    bgColor: "#00FF00",
};

export const DEFAULT_WIDGET_SETTINGS = { bgColor: "#00FF00", align: "left", alertBgColor: "#00FF00", peakEnabled: false, peakColor: "#ff3b3b", peakHour: 0, dayClock: DEFAULT_DAY_CLOCK }; // chroma green

const HEX = /^#[0-9a-fA-F]{6}$/;
const ALIGNS = ["left", "center", "right"];
const TRANSPARENT = "transparent";
const ROLLOVER_TIME = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;

function isDay(value: unknown): value is number {
    return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 100000;
}

function isObject(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === "object" && !Array.isArray(value);
}

function normalizeDayClock(raw: unknown, fallback = DEFAULT_DAY_CLOCK): typeof DEFAULT_DAY_CLOCK {
    const r = isObject(raw) ? raw : {};
    return {
        day: isDay(r.day) ? r.day : fallback.day,
        setAt: typeof r.setAt === "number" && Number.isSafeInteger(r.setAt) && r.setAt >= 0 && r.setAt <= 8.64e15
            ? r.setAt : fallback.setAt,
        rollover: typeof r.rollover === "string" && r.rollover.length === 5 && ROLLOVER_TIME.test(r.rollover)
            ? r.rollover : fallback.rollover,
        label: typeof r.label === "string" ? r.label.slice(0, 24).replace(/\s+/g, " ").trim() : fallback.label,
        hourFormat: r.hourFormat === "12h" || r.hourFormat === "24h" ? r.hourFormat : fallback.hourFormat,
        showSeconds: typeof r.showSeconds === "boolean" ? r.showSeconds : fallback.showSeconds,
        fontSize: typeof r.fontSize === "number" && Number.isFinite(r.fontSize)
            ? Math.min(400, Math.max(8, Math.round(r.fontSize))) : fallback.fontSize,
        color: typeof r.color === "string" && HEX.test(r.color) ? r.color : fallback.color,
        bgColor: typeof r.bgColor === "string" && (r.bgColor === TRANSPARENT || HEX.test(r.bgColor))
            ? r.bgColor : fallback.bgColor,
    };
}

export function normalizeWidgetSettings(raw: any) {
    const bgColor = raw && typeof raw.bgColor === "string" && HEX.test(raw.bgColor)
        ? raw.bgColor
        : DEFAULT_WIDGET_SETTINGS.bgColor;
    const align = raw && typeof raw.align === "string" && ALIGNS.includes(raw.align)
        ? raw.align
        : DEFAULT_WIDGET_SETTINGS.align;
    const alertBgColor = raw && typeof raw.alertBgColor === "string"
        && (raw.alertBgColor === TRANSPARENT || HEX.test(raw.alertBgColor))
        ? raw.alertBgColor
        : DEFAULT_WIDGET_SETTINGS.alertBgColor;
    const peakEnabled = !!(raw && raw.peakEnabled);
    const peakColor = raw && typeof raw.peakColor === "string" && HEX.test(raw.peakColor)
        ? raw.peakColor
        : DEFAULT_WIDGET_SETTINGS.peakColor;
    const ph = Number(raw && raw.peakHour);
    const peakHour = Number.isFinite(ph) ? Math.max(0, Math.min(100000, Math.trunc(ph))) : 0;
    const dayClock = normalizeDayClock(raw && raw.dayClock);
    return { bgColor, align, alertBgColor, peakEnabled, peakColor, peakHour, dayClock };
}

export function patchDayClock(current: unknown, patch: unknown, now: number) {
    const previous = normalizeDayClock(current);
    const fields = isObject(patch) ? patch : {};
    // Only explicitly setting a valid day starts a new count. The anchor always comes from the server.
    return normalizeDayClock({
        ...fields,
        setAt: isDay(fields.day) ? now : previous.setAt,
    }, previous);
}
