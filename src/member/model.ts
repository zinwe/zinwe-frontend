/**
 * F9 (TASK-06, HOME-01, BE-03): the member web's pure rules and words (boards MemberSignIn, MemberHome, MemberTasks,
 * MemberChat; contracts core §4, member-api §3 S1–S9, P6, C1–C10, A1–A3, tasks §5–§7 with C31–C35). No React and no
 * runtime imports, so `node --test` covers every rule here.
 */

// ---------------------------------------------------------------------------------------------------------------
// Sign-in (core §4.1)
// ---------------------------------------------------------------------------------------------------------------

export interface ConsentJSON {
  version: string | null;
  accepted_at: string | null;
  current_version: string | null;
  needs_acceptance: boolean;
  notice_url: string;
}

export interface MemberJSON {
  id: number;
  name: string;
  email: string;
  role: string;
  picture_url?: string | null;
}

export interface CompanyJSON {
  name: string;
  owner_first_name: string;
}

export interface SessionJSON {
  id: string;
  app: string;
  platform: string;
  device_name: string;
  app_version: string;
  signed_in_at: string | null;
  last_used_at: string | null;
  current?: boolean;
}

export interface SignedIn {
  token: string;
  session: SessionJSON;
  member: MemberJSON;
  company: CompanyJSON;
  consent: ConsentJSON;
}

export interface MeJSON {
  member: MemberJSON;
  company: CompanyJSON;
  session: SessionJSON;
  features: string[];
  push: { enabled: boolean };
  consent: ConsentJSON;
  files_send: "none" | "drive" | "here";
  work_tab: { enabled: boolean; alerts: boolean; ask: boolean };
}

export interface TeamChoice {
  memberId: number;
  company: string;
  ownerFirst: string;
}

export type VerifyResult = { kind: "signed"; data: SignedIn } | { kind: "choose"; pickToken: string; expiresIn: number; teams: TeamChoice[] } | { kind: "bad" };

/** The member notice version phones and the member web accept (DECISIONS L49, core C41); the server's own wins. */
export const MEMBER_NOTICE_VERSION = "2026-10-22";
export const NOTICE_URL = "/legal/member-notice";
/**
 * L77 F7/F9 (1): the member notice page (site lane LG7, v2.0) is not on the site yet; until it is, the link goes to
 * the privacy section of /legal (team data, "employees should ask their employer first"). LG7 flips this to true
 * when it adds the `member-notice` page (a test ties the two together). LG7 must land before R4.
 */
export const MEMBER_NOTICE_LIVE = false;
export const NOTICE_FALLBACK_URL = "/legal#privacy";

/** True when `s` has a C0 control character (tab, newline, NUL…) or DEL. */
function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}

/** Where "Read the member notice" goes, and its words. */
export function noticeLink(url: string | null | undefined): { href: string; label: string } {
  const given = (url ?? "").trim();
  // Only a site path or an https page is a link (never javascript:, data: or a protocol-relative host). Any control
  // character refuses the link: browsers drop tab / newline inside a URL, so "/\t/evil.example" would become
  // "//evil.example", another host (int17 review 2).
  const u = !hasControlChar(given) && /^(\/(?![/\\])|https:\/\/)/.test(given) ? given : NOTICE_URL;
  const missing = !MEMBER_NOTICE_LIVE && u.split(/[?#]/)[0].replace(/\/+$/, "").endsWith("/legal/member-notice");
  return missing ? { href: NOTICE_FALLBACK_URL, label: "Read how Zinwe handles your data" } : { href: u, label: "Read the member notice" };
}

const str = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

/** A `choose[]` company is a string (be-core today) or `{name}` (lane spec): read both. */
export function companyName(raw: unknown): string {
  if (raw && typeof raw === "object") return str((raw as Record<string, unknown>).name).trim() || "Your company";
  return str(raw).trim() || "Your company";
}

export function normaliseConsent(raw: unknown): ConsentJSON {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    version: r.version ? str(r.version) : null,
    accepted_at: r.accepted_at ? str(r.accepted_at) : null,
    current_version: r.current_version ? str(r.current_version) : null,
    needs_acceptance: r.needs_acceptance === true,
    notice_url: str(r.notice_url) || NOTICE_URL,
  };
}

/** Step 2/2b answer: signed in, or "which team?" (several memberships). Anything else is a broken answer. */
export function parseVerify(raw: unknown): VerifyResult {
  if (!raw || typeof raw !== "object") return { kind: "bad" };
  const r = raw as Record<string, unknown>;
  if (typeof r.token === "string" && r.token && r.member && typeof r.member === "object") {
    const company = r.company && typeof r.company === "object" ? (r.company as Record<string, unknown>) : {};
    return {
      kind: "signed",
      data: {
        token: r.token,
        session: r.session as SessionJSON,
        member: r.member as MemberJSON,
        company: { name: companyName(company.name ?? company), owner_first_name: str(company.owner_first_name) },
        consent: normaliseConsent(r.consent),
      },
    };
  }
  if (Array.isArray(r.choose) && typeof r.pick_token === "string" && r.pick_token) {
    const teams = r.choose
      .map((c): TeamChoice | null => {
        if (!c || typeof c !== "object") return null;
        const o = c as Record<string, unknown>;
        const id = Number(o.member_id);
        if (!Number.isInteger(id)) return null;
        return { memberId: id, company: companyName(o.company), ownerFirst: str(o.owner_first_name) };
      })
      .filter((t): t is TeamChoice => t !== null);
    if (!teams.length) return { kind: "bad" };
    return { kind: "choose", pickToken: r.pick_token, expiresIn: Number(r.expires_in) || 300, teams };
  }
  return { kind: "bad" };
}

/** The consent step shows when the session's notice isn't the current one (core §4.5). */
export function needsConsent(consent: ConsentJSON | null | undefined): boolean {
  return !!consent && consent.needs_acceptance;
}

/**
 * The notice step's words (core §4.5, LEGAL-06; DECISIONS L49; specs/v20 "Member notice step"): the first time
 * "Before you start"; after the notice changed while this session had accepted an older one, "We updated our terms".
 */
export function consentCopy(consent: ConsentJSON | null | undefined, company: string, owner: string): { title: string; body: string; accept: string; decline: string } {
  const who = owner.trim() || "your company owner";
  // This session accepted a notice before and has to again: the notice changed.
  const updated = !!consent?.version;
  return {
    title: updated ? "We updated our terms" : "Before you start",
    body: updated
      ? `We changed the member notice. Read the new one: it says what Zinwe shows ${who} about your work PC, and what stays private.`
      : `${company.trim() || "Your company"} uses Zinwe. The member notice says what Zinwe shows ${who} about your work PC, and what stays private.`,
    accept: "I agree",
    decline: "Not now (sign out)",
  };
}

/**
 * Keyboard focus inside the notice card (role=dialog, aria-modal): Tab from the last control goes to the first,
 * Shift+Tab from the first (or the heading, `current` -1) goes to the last. null = the browser's own move.
 */
export function trapFocus(current: number, count: number, shift: boolean): number | null {
  if (count <= 0) return null;
  if (shift && current <= 0) return count - 1;
  if (!shift && (current === count - 1 || current < -1 || current >= count)) return 0;
  return null;
}

/** A frame state loaded for one member token: after the token changes (another tab signed in) it counts as loading. */
export function forToken<T extends { token: string | null }>(state: T, token: string | null): T | null {
  return state.token === token ? state : null;
}

/** What `POST /api/member/consent/` sends: the server's current version (L49 default when it names none). */
export function consentVersion(consent: ConsentJSON | null | undefined): string {
  return consent?.current_version || MEMBER_NOTICE_VERSION;
}

export const SIGNIN_COPY = {
  wrongCode: "That code is not right. Check the email and try again.",
  pickExpired: "That choice has expired. Sign in again.",
  emailBad: "Enter your work email, like you@company.com.",
  network: "Couldn't reach Zinwe. Check your internet connection and try again.",
  server: "Something went wrong on our side. Try again in a moment.",
  tooMany: "Too many tries. Wait a few minutes, then ask for a new code.",
} as const;

/** Verify / select refusals (core §4.1): which screen and which words. */
export function refusalView(code: string, detail: string): { screen: "code" | "off" | "email"; text: string } {
  if (code === "invalid_code") return { screen: "code", text: SIGNIN_COPY.wrongCode };
  if (code === "pick_expired") return { screen: "email", text: SIGNIN_COPY.pickExpired };
  if (code === "app_access_off" || code === "member_inactive" || code === "plan_no_app") return { screen: "off", text: detail };
  return { screen: "code", text: detail || SIGNIN_COPY.server };
}

/** "The web app is off for you" (board MemberSignIn) per refusal code. */
export function offView(code: string, detail: string, company: string, owner: string): { title: string; body: string; ask: string } {
  const who = owner || "your company owner";
  if (code === "app_access_off") {
    return {
      title: "The web app is off for you",
      body: `${company || "Your company"} has switched off the phone and web app for your account. Zinwe on your PC works as before.`,
      ask: `To get it back, ask ${who}.`,
    };
  }
  if (code === "plan_no_app") {
    return { title: "The web app isn't on your company's plan", body: detail || "Your company's Zinwe plan doesn't include the phone and web app.", ask: `To get it, ask ${who}.` };
  }
  return { title: "You can't sign in here", body: detail || "Your Zinwe account is not active.", ask: owner ? `Ask ${owner}.` : "" };
}

export function validEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

/** "Chrome on Windows" from the browser's user agent (the session list shows device name + last used, L42). */
export function deviceName(ua: string): string {
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /OPR\//.test(ua)
      ? "Opera"
      : /Firefox\//.test(ua)
        ? "Firefox"
        : /Chrome\//.test(ua)
          ? "Chrome"
          : /Safari\//.test(ua)
            ? "Safari"
            : "Browser";
  const os = /Windows/.test(ua)
    ? "Windows"
    : /Android/.test(ua)
      ? "Android"
      : /iPhone|iPad|iPod/.test(ua)
        ? "iOS"
        : /Mac OS X|Macintosh/.test(ua)
          ? "Mac"
          : /CrOS/.test(ua)
            ? "ChromeOS"
            : /Linux/.test(ua)
              ? "Linux"
              : "";
  return os ? `${browser} on ${os}` : browser;
}

/** Resend countdown text: "1:00", "0:41". */
export function countdown(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Names and the greeting (board MemberHome)
// ---------------------------------------------------------------------------------------------------------------

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name.trim();
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return ((parts[0][0] ?? "") + (parts.length > 1 ? (parts[parts.length - 1][0] ?? "") : "")).toUpperCase();
}

export function greeting(hour: number): string {
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const SHORT_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Saturday 7 Nov" */
export function dateLine(now: Date): string {
  return `${DAYS[now.getDay()]} ${now.getDate()} ${MONTHS[now.getMonth()]}`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "Saturday 7 Nov · 2 tasks due today · 3 unread messages" */
export function homeSub(now: Date, dueToday: number, unread: number): string {
  const due = dueToday ? `${plural(dueToday, "task", "tasks")} due today` : "Nothing due today";
  const msgs = unread ? `${plural(unread, "unread message", "unread messages")}` : "no unread messages";
  return `${dateLine(now)} · ${due} · ${msgs}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Tasks (tasks §5, §6.1, §6.2, §6.4; board MemberTasks)
// ---------------------------------------------------------------------------------------------------------------

export interface TaskStepJSON {
  id: number;
  title: string;
  done: boolean;
  owner_id?: number | null;
}

export interface TaskPersonJSON {
  member_id: number;
  name: string;
  state: string;
  steps_total: number;
  steps_done: number;
  done_at: string | null;
}

export interface TaskJSON {
  id: number;
  rev: number;
  kind?: "assigned" | "personal";
  visibility?: string;
  title: string;
  note?: string;
  due?: { date: string; time: string | null } | null;
  due_at?: string | null;
  priority?: string;
  status: string;
  people?: TaskPersonJSON[];
  steps?: TaskStepJSON[];
  attachments?: Array<{ id: string; state?: string; drive?: { state?: string } | null; opens?: string | null }>;
  my_undo?: { activity_id: number; action: string; until: string; seconds_left: number } | null;
  me?: { member_id: number; state: string; can_tick?: number[] } | null;
  status_changed_at?: string | null;
  created_at: string;
  updated_at?: string;
  deleted?: boolean;
  removed?: boolean;
}

export interface MemberTask {
  id: number;
  rev: number;
  title: string;
  own: boolean;
  status: string;
  /** Done for this member (§6.1 rule 1). */
  done: boolean;
  /** Assigned, ticked, waiting for the owner's OK. */
  waiting: boolean;
  approved: boolean;
  cancelled: boolean;
  high: boolean;
  due: { date: string; time: string | null } | null;
  stepsDone: number;
  stepsTotal: number;
  files: number;
  /** v1.8 (board MemberTasks): how many of them are on Google Drive (open anywhere): the Drive badge on the files chip. */
  filesOnDrive: number;
  createdAt: number;
  doneAt: number;
  /**
   * The caller's open undo (tasks §6.2, D1). `deadline` = local clock ms when it locks: from a REST answer the client
   * counts down from `seconds_left` as received (tasks §5 `my_undo`), never from its own reading of `until`.
   */
  undo: { activityId: number; secondsLeft: number; deadline: number } | null;
}

const ms = (iso: string | null | undefined) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : 0;
};

const pad = (n: number) => String(n).padStart(2, "0");
export const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function dueOf(t: TaskJSON): { date: string; time: string | null } | null {
  if (t.due && typeof t.due === "object" && t.due.date) return { date: t.due.date, time: t.due.time || null };
  if (t.due_at) {
    const d = new Date(t.due_at);
    if (!Number.isNaN(d.getTime())) return { date: dayKey(d), time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
  }
  return null;
}

/** One task as the member's list shows it. `me` = the member's id; `receivedAt` = when the answer arrived (local ms). */
export function toMemberTask(t: TaskJSON, me: number, receivedAt: number = Date.now()): MemberTask {
  const own = t.kind === "personal";
  const person = (t.people ?? []).find((p) => p.member_id === me) ?? null;
  const status = t.status;
  const approved = !own && status === "approved";
  const cancelled = !own && status === "cancelled";
  const waiting = !own && (status === "review" || (!!person?.done_at && !approved && !cancelled && status !== "done"));
  const done = own ? status === "done" : approved || cancelled || status === "done" || waiting;
  const steps = t.steps ?? [];
  const mine = own ? null : person;
  const stepsTotal = mine ? mine.steps_total : steps.length;
  const stepsDone = mine ? mine.steps_done : steps.filter((s) => s.done).length;
  return {
    id: t.id,
    rev: t.rev ?? 0,
    title: t.title,
    own,
    status,
    done,
    waiting,
    approved,
    cancelled,
    high: t.priority === "high",
    due: dueOf(t),
    stepsDone,
    stepsTotal,
    files: liveFiles(t).length,
    filesOnDrive: liveFiles(t).filter((a) => a.drive?.state === "ready" || a.opens === "anywhere").length,
    createdAt: ms(t.created_at),
    // When it closed: the owner's OK (or the member's own tick) is the task's status change; a waiting tick is theirs.
    doneAt: approved || cancelled || own ? ms(t.status_changed_at) || ms(person?.done_at) || ms(t.updated_at) : ms(person?.done_at) || ms(t.status_changed_at) || ms(t.updated_at),
    undo: t.my_undo ? undoOf(t.my_undo, receivedAt) : null,
  };
}

function undoOf(u: NonNullable<TaskJSON["my_undo"]>, receivedAt: number): MemberTask["undo"] {
  const left = Math.max(0, Number(u.seconds_left) || 0);
  return { activityId: u.activity_id, secondsLeft: left, deadline: receivedAt + left * 1000 };
}

/** Whole seconds left on the task's undo at local time `nowMs` (0 = locked or none). */
export function undoLeft(task: Pick<MemberTask, "undo">, nowMs: number): number {
  if (!task.undo) return 0;
  return Math.max(0, Math.ceil((task.undo.deadline - nowMs) / 1000));
}

/** The row's button while the undo is open: "Undo 4:12" (D1 "Undo m:ss"); "" once it locks. */
export function undoText(seconds: number): string {
  if (!(seconds > 0)) return "";
  const s = Math.ceil(seconds);
  return `Undo ${Math.floor(s / 60)}:${pad(s % 60)}`;
}

/** D1 / L2: the "Done · Undo" toast stays 3 s; a toast without Undo stays 4 s. */
export const TOAST_UNDO_MS = 3_000;
export const TOAST_MS = 4_000;

/** §6.1: open before done; open newest first; done by when it became done, newest first. */
export function sortTasks(list: readonly MemberTask[]): MemberTask[] {
  return [...list].sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    if (!a.done) return b.createdAt - a.createdAt || b.id - a.id;
    return b.doneAt - a.doneAt || b.id - a.id;
  });
}

/** Merge pages / a fresh answer into what is held: a higher `rev` wins (R2), removed rows go. */
export function mergeTasks(held: readonly MemberTask[], incoming: readonly MemberTask[], removed: readonly number[] = []): MemberTask[] {
  const map = new Map(held.map((t) => [t.id, t]));
  for (const t of incoming) {
    const old = map.get(t.id);
    if (!old || t.rev >= old.rev) map.set(t.id, t);
  }
  for (const id of removed) map.delete(id);
  return sortTasks([...map.values()]);
}

export type TaskFilter = "all" | "from" | "own";

export function filterTasks(list: readonly MemberTask[], filter: TaskFilter): MemberTask[] {
  if (filter === "own") return list.filter((t) => t.own);
  if (filter === "from") return list.filter((t) => !t.own);
  return [...list];
}

export function filterCounts(list: readonly MemberTask[]): Record<TaskFilter, number> {
  return { all: list.length, from: list.filter((t) => !t.own).length, own: list.filter((t) => t.own).length };
}

/** The due line: "Overdue · due yesterday", "Today, 5:00 PM", "Tomorrow", "Mon 9 Nov", "" for none. */
export function dueText(due: MemberTask["due"], now: Date): { text: string; over: boolean; today: boolean } {
  if (!due) return { text: "", over: false, today: false };
  const [y, m, d] = due.date.split("-").map(Number);
  const day = new Date(y, (m || 1) - 1, d || 1);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((day.getTime() - today.getTime()) / 86_400_000);
  let at = "";
  if (due.time) {
    const [hh, mm] = due.time.split(":").map(Number);
    const h12 = ((hh + 11) % 12) + 1;
    at = `${h12}:${pad(mm || 0)} ${hh < 12 ? "AM" : "PM"}`;
  }
  const late = diff < 0 || (diff === 0 && !!due.time && now.getHours() * 60 + now.getMinutes() > Number(due.time.split(":")[0]) * 60 + Number(due.time.split(":")[1] || 0));
  if (diff < 0) return { text: `Overdue · due ${diff === -1 ? "yesterday" : `${SHORT_DAYS[day.getDay()]} ${day.getDate()} ${MONTHS[day.getMonth()]}`}`, over: true, today: false };
  if (diff === 0) return { text: at ? `Today, ${at}` : "Today", over: late, today: true };
  if (diff === 1) return { text: at ? `Tomorrow, ${at}` : "Tomorrow", over: false, today: false };
  return { text: `${SHORT_DAYS[day.getDay()]} ${day.getDate()} ${MONTHS[day.getMonth()]}${at ? `, ${at}` : ""}`, over: false, today: false };
}

/** "today, 11:05 AM", "yesterday, 6:10 PM", "Mon 9 Nov" (when something happened). */
export function whenText(at: number, now: Date): string {
  if (!at) return "";
  const t = new Date(at);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const h = t.getHours();
  const clock = `${((h + 11) % 12) + 1}:${pad(t.getMinutes())} ${h < 12 ? "AM" : "PM"}`;
  if (at >= today) return `today, ${clock}`;
  if (at >= today - 86_400_000) return `yesterday, ${clock}`;
  return `${SHORT_DAYS[t.getDay()]} ${t.getDate()} ${MONTHS[t.getMonth()]}`;
}

/** The grey line under a task title (boards MemberTasks / MemberHome). */
export function taskSub(t: MemberTask, ownerFirst: string, now: Date, opts: { home?: boolean } = {}): { text: string; over: boolean } {
  const due = dueText(t.due, now);
  const parts: string[] = [];
  if (t.approved) parts.push(t.doneAt ? `Approved ${whenText(t.doneAt, now)}` : "Approved");
  else if (t.cancelled) parts.push("Cancelled");
  else if (t.own && t.done) parts.push("Done");
  else if (due.text) parts.push(due.text);
  else if (opts.home && t.own) parts.push("No date");
  if (!t.own) parts.push(`from ${ownerFirst || "your owner"}`);
  else if (opts.home) parts.push("your own task");
  if (t.stepsTotal > 0 && !t.done) parts.push(`${t.stepsDone} of ${t.stepsTotal} steps`);
  if (!parts.length) parts.push("No date");
  return { text: parts.join(" · "), over: due.over && !t.done };
}

/** "6 open · 4 due today or late" */
export function tasksSub(list: readonly MemberTask[], now: Date): string {
  const open = list.filter((t) => !t.done);
  const soon = open.filter((t) => {
    const d = dueText(t.due, now);
    return d.over || d.today;
  }).length;
  return `${open.length} open · ${soon} due today or late`;
}

export function dueTodayCount(list: readonly MemberTask[], now: Date): number {
  return list.filter((t) => !t.done && dueText(t.due, now).today).length;
}

/** Home "My tasks": the open ones, overdue and today first, at most `max`. */
export function homeTasks(list: readonly MemberTask[], now: Date, max = 4): MemberTask[] {
  const open = list.filter((t) => !t.done);
  const rank = (t: MemberTask) => {
    const d = dueText(t.due, now);
    return d.over ? 0 : d.today ? 1 : t.due ? 2 : 3;
  };
  return [...open].sort((a, b) => rank(a) - rank(b) || b.createdAt - a.createdAt).slice(0, max);
}

/** The box's state: ticked, waiting for the owner's OK ("mixed"), or open. */
export function checkState(t: MemberTask): "true" | "mixed" | "false" {
  if (t.waiting) return "mixed";
  return t.done ? "true" : "false";
}

/** The action a tick sends (tasks §2): a member's "done" on both kinds; nothing on a closed or waiting task. */
export function tickAction(t: MemberTask): "done" | null {
  if (t.done || t.waiting) return null;
  return "done";
}

/** The pill on the right: "Waiting for OK" / "Approved" (assigned), or nothing. */
export function statePill(t: MemberTask): { text: string; tone: "work" | "ok" | "muted" } | null {
  if (t.waiting) return { text: "Waiting for OK", tone: "work" };
  if (t.approved) return { text: "Approved", tone: "ok" };
  if (t.cancelled) return { text: "Cancelled", tone: "muted" };
  return null;
}

// --- the member's add-task sheet (one sheet, member side: Who fixed to "Me · private") ---

export type DueChoice = "Today" | "Tomorrow" | "This week" | "No date";
export const DUE_CHOICES: readonly DueChoice[] = ["Today", "Tomorrow", "This week", "No date"];

/** Today, tomorrow, this week's Friday (or Sunday when the week's Friday has passed), or none. */
export function dueFor(choice: DueChoice, now: Date): { date: string; time: null } | null {
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (choice === "No date") return null;
  if (choice === "Tomorrow") base.setDate(base.getDate() + 1);
  if (choice === "This week") {
    const dow = base.getDay();
    const toFriday = (5 - dow + 7) % 7;
    base.setDate(base.getDate() + (dow === 6 || dow === 0 ? (dow === 6 ? 1 : 0) : toFriday));
  }
  return { date: dayKey(base), time: null };
}

export interface PersonalDraft {
  title: string;
  due: DueChoice;
  high: boolean;
  steps: string[];
  note: string;
  clientId: string;
}

export const SHEET_COPY = {
  needTitle: "Give the task a name first.",
  tooManySteps: "A task can have up to 50 steps.",
  privacy: (owner: string) => `Only you can see this task. To give a task to someone else, ask ${owner || "your company owner"}.`,
  files: "Add files from the Zinwe app on your PC. Files stay on the PC they came from, so a browser cannot hold them.",
  foot: (due: DueChoice, high: boolean) => `Private · ${due === "No date" ? "no date" : `due ${due.toLowerCase()}`}${high ? " · High" : ""}`,
  listNote: (owner: string) =>
    `Tasks you add here are private: only you can see them. Tasks from ${owner || "your owner"} say so. Files on a task open while the PC they came from is on.`,
  empty: "Nothing here. Add a task for yourself with “Add task”.",
} as const;

/** POST /api/tasks/ for a member (tasks §6.5: `who.me` only; created_via comes from the session, L19). */
export function personalTaskBody(d: PersonalDraft, now: Date): { ok: true; body: Record<string, unknown> } | { ok: false; error: string } {
  const title = d.title.replace(/\s+/g, " ").trim();
  if (!title) return { ok: false, error: SHEET_COPY.needTitle };
  const steps = d.steps.map((s) => s.trim()).filter(Boolean);
  if (steps.length > 50) return { ok: false, error: SHEET_COPY.tooManySteps };
  return {
    ok: true,
    body: {
      title: title.slice(0, 200),
      who: { member_ids: [], group_id: null, me: true },
      note: d.note.trim().slice(0, 1000),
      due: dueFor(d.due, now),
      priority: d.high ? "high" : "normal",
      checklist: steps.map((s) => ({ title: s.slice(0, 200) })),
      client_id: d.clientId,
    },
  };
}

/** The toast after a tick or an add (DECISIONS L2: the action's own word). */
export const TOAST = { done: "Done", added: "Added to your tasks" } as const;

// ---------------------------------------------------------------------------------------------------------------
// Help on Home (DECISIONS D4, L4; member-api P6; board MemberHome)
// ---------------------------------------------------------------------------------------------------------------

export type HelpId = "bug" | "ask" | "search" | "idea";

export const HELP_ROWS: ReadonlyArray<{ id: HelpId; label: string; sub: string }> = [
  { id: "bug", label: "Report a problem", sub: "Something is broken or looks wrong" },
  { id: "ask", label: "Ask a question", sub: "Goes to the Zinwe team" },
  { id: "search", label: "Search help", sub: "Short answers to common things" },
  { id: "idea", label: "Request a feature", sub: "Tell us what would help you" },
];

export const HELP_FORMS: Record<Exclude<HelpId, "search">, { label: string; placeholder: string; send: string; note: string; tip: boolean }> = {
  bug: { label: "What went wrong?", placeholder: "What you did, and what happened instead", send: "Send report", note: "We add your browser and the page you were on.", tip: false },
  ask: { label: "Your question", placeholder: "Ask the Zinwe team anything about the app", send: "Send question", note: "We reply by email, usually within a working day.", tip: true },
  idea: { label: "What would help you?", placeholder: "One idea, in your own words", send: "Send idea", note: "We read every idea. We cannot promise each one.", tip: false },
};

/** L4: the line under "Ask a question". */
export function askTip(owner: string): string {
  return `This goes to the Zinwe team, not to your company. For a quick answer, ask ${owner || "your company owner"}.`;
}

export function sentText(id: Exclude<HelpId, "search">, email: string): string {
  if (id === "bug") return `Thanks. Your report went to the Zinwe team. We will email ${email || "you"} if we need more.`;
  if (id === "ask") return "Sent to the Zinwe team. We reply by email, usually within a working day.";
  return "Thanks. Your idea went to the Zinwe team.";
}

export const ISSUE_KIND: Record<Exclude<HelpId, "search">, "problem" | "question" | "idea"> = { bug: "problem", ask: "question", idea: "idea" };

/** P6 `POST /api/member/issues/` body. `page` = where it was sent from; context = browser facts only. */
export function issueBody(id: Exclude<HelpId, "search">, text: string, ctx: { path: string; browser: string; width: number }): { ok: true; body: Record<string, unknown> } | { ok: false; error: string } {
  const description = text.trim();
  if (!description) return { ok: false, error: id === "bug" ? "Tell us what went wrong." : id === "ask" ? "Type your question first." : "Tell us your idea first." };
  if (description.length > 2000) return { ok: false, error: "Keep it under 2,000 characters." };
  return {
    ok: true,
    body: {
      kind: ISSUE_KIND[id],
      description,
      page: "Zinwe web",
      context: { path: ctx.path.slice(0, 200), browser: ctx.browser.slice(0, 120), width: String(ctx.width) },
    },
  };
}

export interface HelpTopic {
  q: string;
  a: string;
}

export const HELP_TOPICS: readonly HelpTopic[] = [
  { q: "Mark a task done and undo it", a: "Tick the box. “Done · Undo” shows for 3 seconds, then the task keeps an “Undo” button with the time left, for 5 minutes. A task from your owner then waits for their OK." },
  { q: "Add your own private task", a: "Open Tasks and press Add task. Tasks you add here are private: only you can see them." },
  { q: "Why a file says “Opens while the PC is on”", a: "Files stay on the PC they came from. They open while that PC is on and Zinwe is running there." },
  { q: "Send a voice note", a: "Record voice notes in the Zinwe app on your PC or phone. You can play them here at 1x, 1.5x or 2x." },
  { q: "Sign out of the web app", a: "Press Sign out at the top. Zinwe on your PC keeps working." },
  { q: "Chat with your team", a: "Open Chat. Your owner, your groups and private chats with a teammate are all there. Your company owner cannot read a private chat." },
  { q: "Get a new sign-in code", a: "On the sign-in page, wait for the timer, then press Send a new code. Check spam if no email comes." },
];

/** Every word must appear (any order, any case); at most 4 answers; empty query = the first 4. */
export function searchHelp(query: string, topics: readonly HelpTopic[] = HELP_TOPICS, max = 4): HelpTopic[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = words.length ? topics.filter((t) => words.every((w) => `${t.q} ${t.a}`.toLowerCase().includes(w))) : [...topics];
  return hits.slice(0, max);
}

// ---------------------------------------------------------------------------------------------------------------
// Chat (member-api C1–C10, A1–A3; board MemberChat)
// ---------------------------------------------------------------------------------------------------------------

export interface ConversationJSON {
  id: number;
  kind: "group" | "direct";
  name: string;
  unread: number;
  last: { text: string; by: string; at: string | null } | null;
  last_message_at: string | null;
  members?: Array<{ member_id: number; name: string }>;
  read_only?: boolean;
  can_post?: boolean;
}

export interface AdminMessageJSON {
  id: number;
  sender: "owner" | "member";
  title: string;
  body: string | null;
  created_at: string;
  read_by_owner: boolean;
  read_by_member: boolean;
  kind?: "chat" | "task";
  task?: { id: number; title: string; status: string } | null;
  file?: unknown;
  edited_at?: string | null;
}

/** Owner lines the member hasn't opened (the admin chat's unread). */
export function adminUnread(list: readonly AdminMessageJSON[]): number {
  return list.filter((m) => m.sender === "owner" && !m.read_by_member).length;
}

export function chatUnread(convs: readonly ConversationJSON[], admin: readonly AdminMessageJSON[]): number {
  return convs.reduce((n, c) => n + Math.max(0, c.unread || 0), 0) + adminUnread(admin);
}

/** An admin line's text: `body`, or the title when there is no body (alerts, old lines). */
export function adminText(m: AdminMessageJSON): string {
  return (m.body ?? "").trim() || m.title || "";
}

/** "2:58 PM" today, "Tue" this week, "3 Nov" before. */
export function chatTime(iso: string | null | undefined, now: Date): string {
  const t = iso ? new Date(iso) : null;
  if (!t || Number.isNaN(t.getTime())) return "";
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const h = t.getHours();
  const clock = `${((h + 11) % 12) + 1}:${pad(t.getMinutes())} ${h < 12 ? "AM" : "PM"}`;
  if (t.getTime() >= today) return clock;
  if (t.getTime() >= today - 6 * 86_400_000) return SHORT_DAYS[t.getDay()];
  return `${t.getDate()} ${MONTHS[t.getMonth()]}`;
}

/** "Sent" until the other side has seen it; "Seen"; in a group "Seen by N" (board MemberChat). */
export function seenWord(kind: "admin" | "direct" | "group", seenCount: number): string {
  if (seenCount <= 0) return "Sent";
  return kind === "group" ? `Seen by ${seenCount}` : "Seen";
}

/** The chat list: the owner chat first, then groups and directs, newest first. */
export function chatList(convs: readonly ConversationJSON[]): ConversationJSON[] {
  return [...convs].sort((a, b) => ms(b.last_message_at) - ms(a.last_message_at) || b.id - a.id);
}

export const DIRECT_PRIVATE = "Private chat. Your company owner cannot read it.";

/** A task's files still shared (the count on the files chip). */
function liveFiles(t: Pick<TaskJSON, "attachments">): NonNullable<TaskJSON["attachments"]> {
  return (t.attachments ?? []).filter((a) => !a.state || a.state === "available" || a.state === "ok");
}

/** The row's files text: "2 files. On Drive, opens anywhere" (all on Drive) or "… Opens while Ananya’s PC is on". */
export function filesText(task: Pick<MemberTask, "files" | "filesOnDrive">, owner: string): string {
  if (task.files <= 0) return "";
  const n = `${task.files} ${task.files === 1 ? "file" : "files"}`;
  if (task.filesOnDrive >= task.files) return `${n}. On Drive, opens anywhere`;
  if (task.filesOnDrive > 0) return `${n}. Files with the Drive badge open anywhere`;
  return `${n}. Opens while ${owner}’s PC is on`;
}
