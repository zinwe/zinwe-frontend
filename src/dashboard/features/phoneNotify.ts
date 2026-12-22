/**
 * BE-04 (F10): the phone half of Settings → Notifications: quiet hours and the message preview (board
 * DashSettingsNotif). Pure helpers; the page is `pages/NotificationsPage.tsx`, the calls `lib/api/push.ts`.
 */
import type { PushSettings, QuietMode } from "../../lib/api/push";

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The default window when the owner turns "custom" quiet hours on (the server's own default: 8 PM to 8 AM). */
export const DEFAULT_QUIET = { start: "20:00", end: "08:00" } as const;

/** "20:00" → "8:00 PM". Anything that is not HH:MM comes back unchanged. */
export function clock12(hhmm: string): string {
  if (!HHMM.test(hhmm)) return hhmm;
  const h = Number(hhmm.slice(0, 2));
  const m = hhmm.slice(3);
  return `${h % 12 === 0 ? 12 : h % 12}:${m} ${h < 12 ? "AM" : "PM"}`;
}

/** Every half hour of the day, for the From / To lists: `{ value: "20:30", label: "8:30 PM" }`. */
export function halfHours(): Array<{ value: string; label: string }> {
  const out: Array<{ value: string; label: string }> = [];
  for (let i = 0; i < 48; i++) {
    const value = `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`;
    out.push({ value, label: clock12(value) });
  }
  return out;
}

/** The time as the list can show it: a saved "20:15" is not on the half-hour grid, so it is kept as its own entry. */
export function withCurrent(options: ReadonlyArray<{ value: string; label: string }>, current: string): Array<{ value: string; label: string }> {
  if (!HHMM.test(current) || options.some((o) => o.value === current)) return [...options];
  return [...options, { value: current, label: clock12(current) }].sort((a, b) => (a.value < b.value ? -1 : 1));
}

export const QUIET_CHOICES: ReadonlyArray<{ value: QuietMode; label: string }> = [
  { value: "off", label: "Off" },
  { value: "work_hours", label: "Outside work hours" },
  { value: "custom", label: "Custom times" },
];

const DAY_NAMES = ["Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays", "Sundays"] as const;

/** The company's work hours as the sentence needs them (`days` is Mon..Sun as "1111110"). */
export interface QuietHours {
  days: string;
  start: string;
  end: string;
}

/** "Sundays" / "Saturdays and Sundays" / "Fridays, Saturdays and Sundays": the days that are not working days; "" for none. */
export function daysOffText(days: string): string {
  const off = DAY_NAMES.filter((_, i) => days[i] === "0");
  if (off.length === 0 || off.length === 7) return "";
  return off.length === 1 ? off[0] : `${off.slice(0, -1).join(", ")} and ${off[off.length - 1]}`;
}

/**
 * The sentence under the quiet hours control (board `quietSay`). Work hours mode names the real hours, as the board
 * does: "Quiet outside your work hours: before 9:00 AM, after 6:00 PM, and on Sundays." (`hours` not loaded yet: the
 * short form). `rings` is true when the page adds the bold "Needs you alerts still ring." after it: quiet hours are on
 * and the Needs you alerts switch is on (`needsAlerts`, default true).
 */
export function quietSummary(quiet: PushSettings["quiet"], hours: QuietHours | null = null, needsAlerts = true): { text: string; rings: boolean } {
  if (quiet.mode === "off") return { text: "Off. Your phone rings for everything that is switched on above.", rings: false };
  if (quiet.mode === "custom") return { text: `Quiet from ${clock12(quiet.start)} to ${clock12(quiet.end)}, every day.`, rings: needsAlerts };
  if (!hours || !HHMM.test(hours.start) || !HHMM.test(hours.end)) return { text: "Quiet outside your work hours, and on days off.", rings: needsAlerts };
  const off = daysOffText(hours.days);
  return { text: `Quiet outside your work hours: before ${clock12(hours.start)}, after ${clock12(hours.end)}${off ? `, and on ${off}` : ""}.`, rings: needsAlerts };
}

/**
 * The PATCH for a change of the quiet mode: switching to "custom" also sends the times so the server never holds a
 * half-set window; the other modes send only the mode.
 */
export function quietPatch(current: PushSettings["quiet"], mode: QuietMode): { quiet: Partial<PushSettings["quiet"]> } {
  if (mode === "custom") {
    const start = HHMM.test(current.start) ? current.start : DEFAULT_QUIET.start;
    const end = HHMM.test(current.end) ? current.end : DEFAULT_QUIET.end;
    return { quiet: { mode, start, end } };
  }
  return { quiet: { mode } };
}

/** Merge a patch into a settings object the way the server will, so the page can show it before the answer. */
export function applyPatch(current: PushSettings, patch: { quiet?: Partial<PushSettings["quiet"]>; preview?: boolean }): PushSettings {
  return {
    ...current,
    quiet: { ...current.quiet, ...(patch.quiet ?? {}) },
    preview: patch.preview ?? current.preview,
  };
}
