/**
 * BE-03 (F8): the "Phone and web app" block on a person's Team card: wording and small rules (board DashTeam,
 * DECISIONS L41 confirm step, L42 device name + last used only). No runtime imports: tested under plain Node.
 */
export interface SessionLike {
  id: string;
  app: string;
  platform: string;
  device_name: string;
  last_used_at: string;
}

/** "Zinwe app" on a phone, "Web app" in a browser, "Chrome extension" for the extension. */
export function sessionKind(s: Pick<SessionLike, "platform">): "app" | "web" | "extension" {
  if (s.platform === "web") return "web";
  if (s.platform === "chrome") return "extension";
  return "app";
}
export const KIND_LABEL = { app: "Zinwe app", web: "Web app", extension: "Chrome extension" } as const;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "1 phone and 1 browser" / "2 phones" / "" for none. The extension counts as a browser. */
export function countWords(list: ReadonlyArray<Pick<SessionLike, "platform">>): string {
  const phones = list.filter((s) => sessionKind(s) === "app").length;
  const browsers = list.length - phones;
  return [phones ? plural(phones, "phone", "phones") : "", browsers ? plural(browsers, "browser", "browsers") : ""].filter(Boolean).join(" and ");
}

/** The count line before the list is loaded: only the number is known. */
export function countOnly(n: number): string {
  return plural(n, "phone or browser", "phones and browsers");
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const clock12 = (d: Date) => `${d.getHours() % 12 === 0 ? 12 : d.getHours() % 12}:${String(d.getMinutes()).padStart(2, "0")} ${d.getHours() < 12 ? "AM" : "PM"}`;
const startOfDay = (ms: number) => new Date(new Date(ms).getFullYear(), new Date(ms).getMonth(), new Date(ms).getDate()).getTime();

/** "today, 2:41 PM" · "yesterday, 6:10 PM" · "Thu 5 Nov". */
export function lastUsedWords(iso: string, now: number): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const gap = Math.round((startOfDay(now) - startOfDay(d.getTime())) / 86_400_000);
  if (gap === 0) return `today, ${clock12(d)}`;
  if (gap === 1) return `yesterday, ${clock12(d)}`;
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** The row's second line: "Zinwe app · last used today, 2:41 PM". */
export function sessionSub(s: SessionLike, now: number): string {
  const when = lastUsedWords(s.last_used_at, now);
  return `${KIND_LABEL[sessionKind(s)]}${when ? ` · last used ${when}` : ""}`;
}

/** L41: the confirm step before App access goes off. */
export function confirmOffText(name: string): string {
  return `Turn off app access for ${name}? They are signed out of every phone and browser now.`;
}
/** The kinds are used when the list is loaded ("1 phone and 1 browser"); only the number is known otherwise. */
export function offNote(count: number, sessions?: ReadonlyArray<Pick<SessionLike, "platform">> | null): string {
  if (sessions?.length) return `Signed out of ${countWords(sessions)}.`;
  return count > 0 ? `Signed out of ${countOnly(count)}.` : "";
}
export function offLine(first: string): string {
  return `Off. ${first} can’t use the phone app or the web app. Zinwe on the PC keeps working.`;
}
export function confirmAllText(first: string, count: string): string {
  return `Sign ${first} out of ${count}? They can sign in again with a code sent to their email.`;
}
