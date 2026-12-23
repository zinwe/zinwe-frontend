/**
 * v1.8 Google Drive + Storage page (FILE-01, FILE-02, FILE-03; spec v18 §3.3, §3.5, §3.9; core C47/C48/C50, DECISIONS
 * L76, L82). Pure logic only, so `node --test` drives it (no React, no `import.meta`):
 *
 * - the return from Google: `pending` is taken out of the address bar BEFORE the app (and so analytics) starts, and
 *   kept in this tab's sessionStorage for the 10 minutes the server keeps it (`stripDriveReturn`, `takePending`);
 * - the plain-language cards for every connect error (board DashDriveConnect);
 * - the upload rules editor's rows, checks and sentences (board DashStorageDrive);
 * - the Storage list: filters → query string, the "where it is kept" pill of a row, what each row may do, and the
 *   words of the bulk move toast (board DashStorage).
 *
 * Nothing here ever holds a Google token. `pending` is a one-time, 10-minute id bound to this owner (v18 §3.3).
 */

// --- Shapes (spec v18 §3.9) --------------------------------------------------------------------------------------

export type DriveState = "never" | "connected" | "broken" | "disconnected";
export type RuleThen = "pc" | "drive" | "ask";
export type RuleKind = "image" | "video" | "audio" | "document" | "file";

export interface DriveRule {
  kinds: RuleKind[];
  over_mb: number | null;
  then: RuleThen;
}

export interface DriveRules {
  mode: RuleThen;
  version: number;
  rules: DriveRule[];
}

export interface DrivePicker {
  enabled: boolean;
  client_id: string;
  api_key: string;
  app_id: string;
}

export interface DriveStatus {
  enabled: boolean;
  state: DriveState;
  google_email: string | null;
  connected_at: string | null;
  connected_by: { name: string } | null;
  folder: { name: string; url: string } | null;
  last_error: { code: string; at: string | null } | null;
  rules: DriveRules;
  unreachable: { files: number; google_email: string | null };
  picker: DrivePicker;
}

export interface StorageNumbers {
  files: number;
  bytes: number;
}

export interface StorageSummary {
  totals: StorageNumbers;
  on_drive: StorageNumbers;
  on_pcs: StorageNumbers & { moving: number };
  by_kind: Array<StorageNumbers & { kind: string }>;
  google_quota: { limit: number | null; usage: number } | null;
}

export type StorageFileState = "ok" | "stopped" | "gone" | "old";
export type DriveFileState = "uploading" | "ready" | "failed" | "missing" | "off" | "requested";

export interface StorageFile {
  id: string;
  name: string;
  size: number;
  kind: RuleKind;
  mime: string;
  store: "pc" | "drive";
  drive: { state: DriveFileState } | null;
  opens: "anywhere" | "holder_online" | "no";
  state: StorageFileState;
  available: boolean;
  thumb_url: string | null;
  drive_url: string | null;
  created_at: string | null;
  stopped_by: "sender" | "owner" | null;
  sender_first: string;
  /** Forward-compatible: a backend that marks Picker imports (see the lane report) hides "Delete from Drive". */
  imported: boolean;
}

export type StoragePlace =
  | { kind: "group"; id: number; name: string }
  | { kind: "admin"; member_id: number; name: string }
  | { kind: "task"; id: number; title: string };

export interface StorageRow {
  file: StorageFile;
  sender: { kind: "owner" | "member"; member_id: number | null; name: string };
  place: StoragePlace | null;
  also_in: StoragePlace[];
  also_in_more: number;
  move: { state: "requested" | "uploading" | "failed"; holder: string; needs_update: boolean } | null;
}

export interface StoragePage {
  results: StorageRow[];
  next_cursor: string | null;
}

// --- Parsing (defensive: unknown keys ignored, missing ones defaulted) ----------------------------------------------

function obj(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}
const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);
const num = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
const KINDS: readonly RuleKind[] = ["image", "video", "audio", "document", "file"];
const THENS: readonly RuleThen[] = ["pc", "drive", "ask"];
const STATES: readonly DriveState[] = ["never", "connected", "broken", "disconnected"];

function parseRule(raw: unknown): DriveRule {
  const r = obj(raw);
  const kinds = Array.isArray(r.kinds) ? r.kinds.filter((k): k is RuleKind => KINDS.includes(k as RuleKind)) : [];
  const over = typeof r.over_mb === "number" && Number.isFinite(r.over_mb) ? r.over_mb : null;
  const then = THENS.includes(r.then as RuleThen) ? (r.then as RuleThen) : "pc";
  return { kinds, over_mb: over, then };
}

export function parseRules(raw: unknown): DriveRules {
  const r = obj(raw);
  return {
    mode: THENS.includes(r.mode as RuleThen) ? (r.mode as RuleThen) : "drive",
    version: num(r.version, 1),
    rules: Array.isArray(r.rules) ? r.rules.map(parseRule) : [],
  };
}

export function parseDriveStatus(raw: unknown): DriveStatus {
  const r = obj(raw);
  const by = obj(r.connected_by);
  const folder = obj(r.folder);
  const err = obj(r.last_error);
  const un = obj(r.unreachable);
  const pk = obj(r.picker);
  return {
    enabled: r.enabled === true,
    state: STATES.includes(r.state as DriveState) ? (r.state as DriveState) : "never",
    google_email: typeof r.google_email === "string" && r.google_email ? r.google_email : null,
    connected_at: typeof r.connected_at === "string" ? r.connected_at : null,
    connected_by: typeof by.name === "string" ? { name: by.name } : null,
    folder: typeof folder.url === "string" && folder.url.startsWith("https://drive.google.com/") ? { name: str(folder.name, "Zinwe"), url: folder.url } : null,
    last_error: typeof err.code === "string" ? { code: err.code, at: typeof err.at === "string" ? err.at : null } : null,
    rules: parseRules(r.rules),
    unreachable: { files: num(un.files), google_email: typeof un.google_email === "string" ? un.google_email : null },
    picker: {
      enabled: pk.enabled === true && !!str(pk.client_id) && !!str(pk.api_key) && !!str(pk.app_id),
      client_id: str(pk.client_id),
      api_key: str(pk.api_key),
      app_id: str(pk.app_id),
    },
  };
}

function numbers(raw: unknown): StorageNumbers {
  const r = obj(raw);
  return { files: num(r.files), bytes: num(r.bytes) };
}

export function parseSummary(raw: unknown): StorageSummary {
  const r = obj(raw);
  const q = obj(r.google_quota);
  return {
    totals: numbers(r.totals),
    on_drive: numbers(r.on_drive),
    on_pcs: { ...numbers(r.on_pcs), moving: num(obj(r.on_pcs).moving) },
    by_kind: Array.isArray(r.by_kind) ? r.by_kind.map((k) => ({ ...numbers(k), kind: str(obj(k).kind) })) : [],
    google_quota: typeof q.usage === "number" ? { limit: typeof q.limit === "number" ? q.limit : null, usage: q.usage } : null,
  };
}

function parsePlace(raw: unknown): StoragePlace | null {
  const r = obj(raw);
  if (r.kind === "group" && typeof r.id === "number") return { kind: "group", id: r.id, name: str(r.name) };
  if (r.kind === "admin" && typeof r.member_id === "number") return { kind: "admin", member_id: r.member_id, name: str(r.name) };
  if (r.kind === "task" && typeof r.id === "number") return { kind: "task", id: r.id, title: str(r.title) };
  return null;
}

export function parseStorageFile(raw: unknown): StorageFile {
  const f = obj(raw);
  const drive = obj(f.drive);
  const sender = obj(f.sender);
  const state = (["ok", "stopped", "gone", "old"] as const).includes(f.state as StorageFileState) ? (f.state as StorageFileState) : "ok";
  return {
    id: str(f.id),
    name: str(f.name, "file"),
    size: num(f.size),
    kind: KINDS.includes(f.kind as RuleKind) ? (f.kind as RuleKind) : "file",
    mime: str(f.mime),
    store: f.store === "drive" ? "drive" : "pc",
    drive: typeof drive.state === "string" ? { state: drive.state as DriveFileState } : null,
    opens: f.opens === "anywhere" || f.opens === "holder_online" ? f.opens : "no",
    state,
    available: f.available === true || (f.available === undefined && state === "ok"),
    thumb_url: typeof f.thumb_url === "string" ? f.thumb_url : null,
    drive_url: typeof f.drive_url === "string" && f.drive_url.startsWith("https://drive.google.com/") ? f.drive_url : null,
    created_at: typeof f.created_at === "string" ? f.created_at : null,
    stopped_by: f.stopped_by === "owner" || f.stopped_by === "sender" ? f.stopped_by : null,
    sender_first: str(sender.first_name),
    imported: f.imported === true,
  };
}

export function parseStorageRow(raw: unknown): StorageRow {
  const r = obj(raw);
  const s = obj(r.sender);
  const m = obj(r.move);
  return {
    file: parseStorageFile(r.file),
    sender: { kind: s.kind === "member" ? "member" : "owner", member_id: typeof s.member_id === "number" ? s.member_id : null, name: str(s.name) },
    place: parsePlace(r.place),
    also_in: Array.isArray(r.also_in) ? r.also_in.map(parsePlace).filter((p): p is StoragePlace => p !== null) : [],
    also_in_more: num(r.also_in_more),
    move: m.state === "requested" || m.state === "uploading" || m.state === "failed"
      ? { state: m.state, holder: str(m.holder), needs_update: m.needs_update === true }
      : null,
  };
}

export function parseStoragePage(raw: unknown): StoragePage {
  const r = obj(raw);
  return {
    results: Array.isArray(r.results) ? r.results.map(parseStorageRow) : [],
    next_cursor: typeof r.next_cursor === "string" && r.next_cursor ? r.next_cursor : null,
  };
}

// --- The return from Google (v18 §3.3 step 3; §9 "pending is removed from the URL before analytics loads") ---------

export const PENDING_KEY = "zinwe.drive.pending";
/** The server keeps a parked grant 10 minutes (`pending_expires_at`). */
export const PENDING_TTL_MS = 10 * 60 * 1000;
const STORAGE_PATH = /^\/app\/storage\/?$/;
/** The callback's own error words (v18 §3.12) plus the finish refusals; anything else reads as a Google error. */
export const CALLBACK_ERRORS = ["denied", "expired", "scope_missing", "no_refresh", "google_error", "off"] as const;

export interface DriveReturn {
  /** The owner came back from Google ready to finish (`?drive=finish`). */
  finish: boolean;
  pending: string | null;
  /** `?drive_error=<code>` from the callback (sanitised to a known word, or `google_error`). */
  error: string | null;
  /** The address to put in the bar (no `pending`), or null when nothing needs to change. */
  cleanHref: string | null;
}

/** Read `?drive=finish&pending=…` / `?drive_error=…` on /app/storage. Pure. */
export function readDriveReturn(href: string): DriveReturn {
  const none: DriveReturn = { finish: false, pending: null, error: null, cleanHref: null };
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return none;
  }
  if (!STORAGE_PATH.test(url.pathname)) return none;
  const params = url.searchParams;
  const rawPending = params.get("pending");
  const pending = rawPending && /^[A-Za-z0-9_-]{8,200}$/.test(rawPending) ? rawPending : null;
  const rawError = params.get("drive_error");
  const error = rawError === null ? null : (CALLBACK_ERRORS as readonly string[]).includes(rawError) ? rawError : "google_error";
  const finish = params.get("drive") === "finish";
  let cleanHref: string | null = null;
  if (params.has("pending")) {
    params.delete("pending");
    const qs = params.toString();
    cleanHref = `${url.origin}${url.pathname}${qs ? `?${qs}` : ""}${url.hash}`;
  }
  return { finish, pending, error, cleanHref };
}

interface StoreLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function savePending(store: StoreLike | null, pending: string, now = Date.now()): void {
  try {
    store?.setItem(PENDING_KEY, JSON.stringify({ p: pending, at: now }));
  } catch {
    /* storage blocked: the finish screen then says the step ran out and offers to start again */
  }
}

/** The pending id this tab brought back from Google, while it is still inside its 10 minutes. */
export function takePending(store: StoreLike | null, now = Date.now()): string | null {
  try {
    const raw = store?.getItem(PENDING_KEY);
    if (!raw) return null;
    const v = obj(JSON.parse(raw));
    if (typeof v.p !== "string" || typeof v.at !== "number" || now - v.at > PENDING_TTL_MS || v.at > now + 60_000) {
      store?.removeItem(PENDING_KEY);
      return null;
    }
    return v.p;
  } catch {
    return null;
  }
}

export function clearPending(store: StoreLike | null): void {
  try {
    store?.removeItem(PENDING_KEY);
  } catch {
    /* nothing to clear */
  }
}

interface WindowLike {
  location: { href: string };
  history: { state: unknown; replaceState(data: unknown, unused: string, url?: string): void };
  sessionStorage?: StoreLike;
}

/**
 * Runs once in main.tsx BEFORE React (and so before the router, the analytics tracker and PostHog) starts: the
 * pending id leaves the address bar at once and waits in this tab's sessionStorage. Returns true when it moved one.
 */
export function stripDriveReturn(win: WindowLike): boolean {
  const ret = readDriveReturn(win.location.href);
  if (ret.cleanHref === null) return false;
  if (ret.pending) {
    let store: StoreLike | null = null;
    try {
      store = win.sessionStorage ?? null;
    } catch {
      store = null;
    }
    savePending(store, ret.pending);
  }
  win.history.replaceState(win.history.state, "", ret.cleanHref);
  return true;
}

// --- Connect cards (board DashDriveConnect) ----------------------------------------------------------------------

export type ConnectTone = "grey" | "red";

export interface ConnectErrorCard {
  key: string;
  title: string;
  text: string;
  quiet: string;
  /** The primary button: "Try again" / "Start again"; empty = no retry (Drive off). */
  retry: string;
  tone: ConnectTone;
  /** Show the ticked Drive box from Google's screen. */
  tick: boolean;
}

const CARDS: Record<string, ConnectErrorCard> = {
  denied: {
    key: "denied",
    title: "Google Drive wasn’t connected",
    text: "You chose Cancel on Google’s screen, or closed it. Nothing was connected and nothing changed.",
    quiet: "Your files keep opening from the senders’ PCs, as before.",
    retry: "Try again",
    tone: "grey",
    tick: false,
  },
  scope_missing: {
    key: "scope_missing",
    title: "The Google Drive box wasn’t ticked",
    text: "Google lets you untick what an app may do. Without this one box Zinwe can’t save or open your team’s files, so nothing was connected.",
    quiet: "We gave back the access Google had just given. Try again and leave the box ticked.",
    retry: "Try again",
    tone: "red",
    tick: true,
  },
  expired: {
    key: "expired",
    title: "That took too long",
    text: "Connecting has to be finished within 10 minutes, and this try ran out. Nothing was connected.",
    quiet: "Start again. It takes about a minute.",
    retry: "Start again",
    tone: "grey",
    tick: false,
  },
  google_error: {
    key: "google_error",
    title: "Google didn’t finish the connection",
    text: "Something went wrong on the way back from Google. Nothing was connected.",
    quiet: "Wait a minute and try again. If it keeps happening, tell us from Send feedback.",
    retry: "Try again",
    tone: "red",
    tick: false,
  },
  off: {
    key: "off",
    title: "Google Drive isn’t available right now",
    text: "Connecting Google Drive is switched off in Zinwe for the moment. It isn’t something you did.",
    quiet: "Your files keep opening from the senders’ PCs. Please try again later.",
    retry: "",
    tone: "grey",
    tick: false,
  },
  ended: {
    key: "ended",
    title: "This step has ended",
    text: "Connecting has to be finished in 10 minutes, once. This step ran out or was already used, so nothing new was connected here.",
    quiet: "Check your Storage page, or start again. It takes about a minute.",
    retry: "Start again",
    tone: "grey",
    tick: false,
  },
  not_your_pending: {
    key: "not_your_pending",
    title: "This step was started from another Zinwe account",
    text: "For your safety nothing was connected. Only the account that started connecting can finish it.",
    quiet: "Start again from your own Storage page.",
    retry: "Start again",
    tone: "red",
    tick: false,
  },
};

/** The card for a callback error or a finish refusal (`pending_expired`, `not_your_pending`, `drive_off`). */
export function connectErrorCard(code: string | null | undefined): ConnectErrorCard {
  switch (code) {
    case "denied":
    case "scope_missing":
    case "off":
    case "not_your_pending":
    case "google_error":
    case "ended":
      return CARDS[code];
    case "expired":
    case "pending_expired":
      return CARDS.expired;
    case "drive_off":
      return CARDS.off;
    default:
      return CARDS.google_error; // no_refresh and anything unknown
  }
}

// --- Upload rules editor (board DashStorageDrive, v18 §3.5) --------------------------------------------------------

export const MAX_RULES = 10;
export const MAX_OVER_MB = 100_000;

/** One editor row: one type (or any) and the MB box as typed. `several` keeps a server row with more than one type. */
export interface RuleRow {
  key: number;
  kind: RuleKind | "any" | "several";
  kinds: RuleKind[];
  mb: string;
  then: RuleThen;
}

export const RULE_KIND_LABEL: Record<RuleKind | "any", string> = {
  any: "Any file",
  video: "Videos",
  image: "Photos",
  document: "Documents",
  audio: "Audio",
  file: "Other files",
};

export const MODE_COPY: ReadonlyArray<{ mode: RuleThen; label: string; sub: string }> = [
  { mode: "drive", label: "Send to Google Drive", sub: "Opens on any device, even when the sender’s PC is off." },
  { mode: "pc", label: "Keep on the sender’s PC", sub: "Opens only while that PC is on. Kept 30 days." },
  { mode: "ask", label: "Ask each time", sub: "The sender picks Drive or PC for each file." },
];

export function rowsFromRules(rules: readonly DriveRule[]): RuleRow[] {
  return rules.map((r, i) => ({
    key: i + 1,
    kind: r.kinds.length === 0 ? "any" : r.kinds.length === 1 ? r.kinds[0] : "several",
    kinds: [...r.kinds],
    mb: r.over_mb === null ? "" : String(r.over_mb),
    then: r.then,
  }));
}

/** A new row the "Add a rule" button makes (board: any file over 500 MB, ask each time). */
export function newRuleRow(rows: readonly RuleRow[]): RuleRow {
  const key = rows.reduce((m, r) => Math.max(m, r.key), 0) + 1;
  return { key, kind: "any", kinds: [], mb: "500", then: "ask" };
}

/** The size box's problem, or "" when it is fine (blank = any size). */
export function mbProblem(mb: string): string {
  const t = mb.trim();
  if (t === "") return "";
  if (!/^\d{1,6}$/.test(t)) return "A whole number of MB.";
  const n = Number(t);
  if (n < 1 || n > MAX_OVER_MB) return `From 1 to ${MAX_OVER_MB.toLocaleString("en-US")} MB.`;
  return "";
}

/** The rows as the server's rule list, or null when a row has a problem. */
export function rulesFromRows(rows: readonly RuleRow[]): DriveRule[] | null {
  if (rows.length > MAX_RULES) return null;
  const out: DriveRule[] = [];
  for (const r of rows) {
    if (mbProblem(r.mb)) return null;
    const kinds: RuleKind[] = r.kind === "any" ? [] : r.kind === "several" ? [...r.kinds] : [r.kind];
    out.push({ kinds, over_mb: r.mb.trim() === "" ? null : Number(r.mb.trim()), then: r.then });
  }
  return out;
}

function kindWords(r: RuleRow): { label: string; one: boolean } {
  if (r.kind === "any") return { label: "Any file", one: true };
  if (r.kind === "several") return { label: r.kinds.map((k) => RULE_KIND_LABEL[k]).join(", ") || "Any file", one: false };
  return { label: RULE_KIND_LABEL[r.kind], one: false };
}

/** The plain sentence under a rule row ("Videos over 100 MB stay on the PC."). */
export function ruleSentence(r: RuleRow): string {
  const { label, one } = kindWords(r);
  const size = r.mb.trim() === "" ? "" : ` over ${r.mb.trim()} MB`;
  if (r.then === "ask") return `For ${label.toLowerCase()}${size}, Zinwe asks the sender each time.`;
  const verb = r.then === "pc" ? (one ? "stays on the PC" : "stay on the PC") : one ? "goes to Google Drive" : "go to Google Drive";
  return `${label}${size} ${verb}.`;
}

export function sameRules(a: DriveRules, mode: RuleThen, rows: readonly RuleRow[]): boolean {
  const b = rulesFromRows(rows);
  return a.mode === mode && b !== null && JSON.stringify(a.rules) === JSON.stringify(b);
}

/** Field errors of a 400 from PUT /api/drive/rules/ (`mode`, `rules`, `rules[2].then`, …) as one line per row. */
export function ruleErrors(fieldErrors: Record<string, string[]>): { form: string[]; rows: Record<number, string> } {
  const form: string[] = [];
  const rows: Record<number, string> = {};
  for (const [key, msgs] of Object.entries(fieldErrors)) {
    const m = /^rules\[(\d+)\]/.exec(key);
    if (m) rows[Number(m[1])] = msgs.join(" ");
    else form.push(...msgs);
  }
  return { form, rows };
}

// --- Storage list (board DashStorage, v18 §3.9.3) ------------------------------------------------------------------

export interface StorageFilters {
  q: string;
  /** "" | "owner" | "m<id>" */
  person: string;
  /** "" | "g<group id>" | "a<member id>" | "t<task id>" */
  place: string;
  kind: "" | RuleKind;
  store: "" | "drive" | "pc";
  state: "" | StorageFileState;
  /** "" | "7" | "30" | "custom" */
  when: string;
  from: string;
  to: string;
}

export const EMPTY_FILTERS: StorageFilters = { q: "", person: "", place: "", kind: "", store: "", state: "", when: "", from: "", to: "" };

export function isFiltered(f: StorageFilters): boolean {
  return !!(f.q.trim() || f.person || f.place || f.kind || f.store || f.state || f.when);
}

function ymd(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** GET /api/storage/files/ query for these filters (v18 §3.9.3). `today` = the owner's day, for "Last N days". */
export function storageQuery(f: StorageFilters, today: Date, cursor?: string | null, limit = 50): Record<string, string> {
  const q: Record<string, string> = {};
  const name = f.q.trim().slice(0, 200);
  if (name) q.q = name;
  if (f.person === "owner" || /^m\d+$/.test(f.person)) q.person = f.person;
  if (/^[ga]\d+$/.test(f.place)) q.chat = f.place;
  else if (/^t\d+$/.test(f.place)) q.task = f.place.slice(1);
  if (f.kind) q.kind = f.kind;
  if (f.store) q.store = f.store;
  if (f.state) q.state = f.state;
  if (f.when === "7" || f.when === "30") {
    const from = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (Number(f.when) - 1));
    q.from = ymd(from);
    q.to = ymd(today);
  } else if (f.when === "custom") {
    if (/^\d{4}-\d{2}-\d{2}$/.test(f.from)) q.from = f.from;
    if (/^\d{4}-\d{2}-\d{2}$/.test(f.to)) q.to = f.to;
  }
  if (cursor) q.cursor = cursor;
  q.limit = String(limit);
  return q;
}

export type PillTone = "ok" | "work" | "red" | "";

export interface WhereKept {
  tone: PillTone;
  pill: string;
  sub: string;
}

export interface PageDrive {
  state: DriveState;
  email: string | null;
  /** Files in an older Google account (`unreachable`). */
  otherEmail: string | null;
}

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? "";
}

/** "Where it is kept" for one row (board DashStorage). `ownerFirst` = the owner's first name ("Stopped by Ananya"). */
export function whereKept(row: StorageRow, drive: PageDrive, ownerFirst: string): WhereKept {
  const f = row.file;
  const onDrive = f.store === "drive" && f.drive !== null && (f.drive.state === "ready" || f.drive.state === "off");
  if (f.state === "stopped") {
    const who = f.stopped_by === "owner" ? ownerFirst || "you" : firstName(row.sender.name) || f.sender_first || "the sender";
    return { tone: "red", pill: `Stopped by ${who}`, sub: f.store === "drive" && f.drive?.state !== "uploading" ? "Still in your Drive" : "Nobody can open it" };
  }
  if (f.state === "old") return { tone: "", pill: "Not shared any more", sub: "Past 30 days on the sender’s PC" };
  if (f.state === "gone") {
    return { tone: "", pill: "Gone", sub: f.drive?.state === "missing" ? "Not in Google Drive any more" : "Not on the sender’s PC any more" };
  }
  if (onDrive) {
    if (f.drive?.state === "ready" && drive.state === "connected") return { tone: "ok", pill: "On Drive", sub: "Opens anywhere" };
    if (drive.state === "connected") return { tone: "", pill: "In another Drive", sub: drive.otherEmail ?? "Connect that account again" };
    return { tone: "", pill: "Drive isn’t connected", sub: "Can’t be opened now" };
  }
  const m = row.move;
  const pcName = m?.holder || (row.sender.kind === "owner" ? "your computer" : `${firstName(row.sender.name)}’s PC`);
  if (m && drive.state === "connected") {
    if (m.needs_update) return { tone: "work", pill: "Needs an update", sub: `Update Zinwe on ${pcName} to move it` };
    if (m.state === "requested") return { tone: "work", pill: "Waiting to move", sub: `Starts when ${pcName} is on` };
    if (m.state === "uploading") return { tone: "work", pill: "Moving to Drive", sub: `From ${pcName}` };
    return { tone: "red", pill: "Move didn’t finish", sub: "Try Move to Drive again" };
  }
  if (f.drive?.state === "uploading" && drive.state === "connected") return { tone: "work", pill: "Uploading to Drive", sub: `From ${pcName}` };
  return { tone: "", pill: row.move?.holder ? `On ${row.move.holder}` : `On ${pcName}`, sub: f.opens === "no" ? "Can’t be opened now" : "Opens while that PC is on" };
}

/** True when the owner may ask this row's holder to send it to Drive (server decides; this only hides the button). */
export function canMoveRow(row: StorageRow, drive: PageDrive): boolean {
  const f = row.file;
  if (drive.state !== "connected" || f.state !== "ok") return false;
  if (f.store === "drive" && f.drive?.state === "ready") return false;
  if (row.move && row.move.state !== "failed") return false;
  if (row.move?.needs_update) return false;
  return f.opens === "holder_online";
}

/** A ready Drive file in the connected account: Share with `file_ref`, Open in Google Drive. */
export function onConnectedDrive(row: StorageRow, drive: PageDrive): boolean {
  return drive.state === "connected" && row.file.state === "ok" && row.file.store === "drive" && row.file.drive?.state === "ready";
}

/**
 * "Delete from Drive" (C50): hidden on rows Zinwe didn't upload (Picker imports) and on rows the server already
 * refused with 409 `not_ours` / `drive_file_shared` (kept in `refused`).
 */
export function canTrashRow(row: StorageRow, drive: PageDrive, imported: ReadonlySet<string>, refused: ReadonlyMap<string, string>): boolean {
  if (!onConnectedDrive(row, drive)) return false;
  if (row.file.imported || imported.has(row.file.id) || refused.has(row.file.id)) return false;
  return true;
}

export const TRASH_REFUSALS = ["not_ours", "drive_file_shared"] as const;

/** The toast after a bulk move (L82 be-drive 5: the queued count only; skipped rows by reason). */
export function bulkMoveText(answer: { requested: number; skipped: Array<{ id: string; code: string }> }): string {
  const n = answer.requested;
  const head = n === 0 ? "No new files are moving to Drive." : `${n} ${n === 1 ? "file is" : "files are"} moving to Drive.`;
  const count = (code: string) => answer.skipped.filter((s) => s.code === code).length;
  const parts: string[] = [];
  const on = count("already_on_drive");
  const no = count("not_movable");
  const gone = count("not_found");
  if (on) parts.push(`${on} already on Drive`);
  if (no) parts.push(`${no} can’t be moved`);
  if (gone) parts.push(`${gone} not found`);
  return parts.length ? `${head} Skipped: ${parts.join(", ")}.` : head;
}

/** "Also on the task “…”" / "Also in Design" line under the place. */
export function alsoInText(row: StorageRow): string {
  const first = row.also_in[0];
  if (!first) return "";
  const what = first.kind === "task" ? `the task “${first.title}”` : first.kind === "group" ? first.name : `your chat with ${first.name}`;
  const more = row.also_in.length - 1 + row.also_in_more;
  return `Also ${first.kind === "task" ? "on" : "in"} ${what}${more > 0 ? ` and ${more} more` : ""}`;
}

export function placeText(place: StoragePlace | null): { name: string; kind: string } {
  if (!place) return { name: "", kind: "" };
  if (place.kind === "group") return { name: place.name, kind: "Group chat" };
  if (place.kind === "admin") return { name: `You and ${firstName(place.name) || place.name}`, kind: "Your chat" };
  return { name: place.title, kind: "Task" };
}

/** Whole-number sizes for the tiles ("9.2 GB", "836 MB"). */
export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : Math.round(v * 10) / 10} ${units[i]}`;
}

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** The list's "When" (board): "Today, 11:02 AM", "Yesterday, 6:15 PM", "Thu 5 Nov" (this week), "2 Oct", "2 Oct 2025". */
export function whenText(iso: string | null, now: Date): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const day0 = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day0(now) - day0(d)) / 86_400_000);
  const h = d.getHours();
  const time = `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Yesterday, ${time}`;
  if (days > 1 && days < 7) return `${DAY[d.getDay()]} ${d.getDate()} ${MON[d.getMonth()]}`;
  return d.getFullYear() === now.getFullYear() ? `${d.getDate()} ${MON[d.getMonth()]}` : `${d.getDate()} ${MON[d.getMonth()]} ${d.getFullYear()}`;
}

/** "Connected by Ananya Rao on 2 Nov 2026". */
export function dayText(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `${d.getDate()} ${MON[d.getMonth()]} ${d.getFullYear()}`;
}

/** Two letters for the avatar ("Karan Malhotra" → "KM"). */
export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return ((parts[0][0] ?? "") + (parts.length > 1 ? (parts[parts.length - 1][0] ?? "") : "")).toUpperCase();
}

/**
 * "Showing 10 files so far" / "3 files match" (board DashStorage draws "Showing 10 of 412 files"). No total: the
 * summary's `totals` count only files shared now (`state` ok, z_drive/storage.summary), while the unfiltered list
 * also holds stopped, gone and old rows, so "of T" would undercount. `more` = the server has another page.
 */
export function countText(shown: number, filtered: boolean, more: boolean): string {
  if (filtered) {
    if (more) return `More than ${shown} files match`;
    return `${shown} ${shown === 1 ? "file matches" : "files match"}`;
  }
  if (shown === 0) return "";
  return `Showing ${shown} ${shown === 1 ? "file" : "files"}${more ? " so far" : ""}`;
}

/**
 * "Show 50 more": add a page to the list it was asked for. When the filters changed while it loaded (`l.key` is now
 * another query), the page is dropped, so rows of the old filter never join the new one.
 */
export function appendPage<L extends { key: string; rows: StorageRow[]; next: string | null; loadingMore: boolean }>(
  l: L,
  forKey: string,
  page: { results: StorageRow[]; next_cursor: string | null },
): L {
  if (l.key !== forKey) return l;
  const seen = new Set(l.rows.map((r) => r.file.id));
  return { ...l, rows: [...l.rows, ...page.results.filter((r) => !seen.has(r.file.id))], next: page.next_cursor, loadingMore: false };
}

export function quotaText(q: { limit: number | null; usage: number }): { pct: number | null; text: string } {
  if (q.limit === null || q.limit <= 0) return { pct: null, text: `${sizeText(q.usage)} used` };
  const pct = Math.max(0, Math.min(100, Math.round((q.usage / q.limit) * 100)));
  return { pct, text: `${sizeText(q.usage)} of ${sizeText(q.limit)} used` };
}
