/**
 * v1.8 Google Drive file sending, web part B (spec `_v2/specs/v18.md` §3.5–§3.8, §3.10; U4–U8). Pure: no React, no
 * browser, no runtime imports, so `npm test` drives it with node --test (tests/v18-drive-b.test.ts).
 *
 * - `parseDriveConfig`  the `drive` block of `GET {P}` (null = an old backend: v1.7 exactly, no `target` sent)
 * - `decide`            the client copy of `z_drive.rules.decide` (the ask sheet; the server's answer always wins)
 * - `needPcText`        the four `files_need_pc` reasons, in the server's words
 * - `fileStateLine`     the line under a file card / task file row (§3.7.4 boards)
 * - `newerFile`         the G3 rule: a file state applies only when its `state_at` ≥ the held one
 * - `parseDriveCommand` `/drive lumen` in a composer
 * - `parseSearch`       `GET {P}search/` rows, `pickerMeta` ("2.4 MB · Design · today, 10:12 AM"), the kind chips
 * - `askCopy`           the "Where should these files go?" sheet
 * - `driveTopicData`    `drive.changed` (refetch `GET {P}` when `rules_version` grows)
 */
import { formatSize, kindOf, normaliseFile, type ChatFile, type FileKind } from "./chatFileModel.ts";

// ---- GET {P} ----

export type DriveThen = "drive" | "pc" | "ask";

export interface DriveRule {
  /** File kinds this rule covers; empty = every kind. */
  kinds: FileKind[];
  /** null = any size. */
  over_mb: number | null;
  then: DriveThen;
}

export interface DriveConfig {
  connected: boolean;
  mode: DriveThen;
  version: number;
  rules: DriveRule[];
  never_drive: string[];
  /** This caller can keep a file (a PC, an owner browser with its id). A member web never can. */
  can_hold: boolean;
}

export interface FilesConfig {
  allowed: boolean;
  max_bytes: number | null;
  keep_days: number | null;
  /** Member only (member-api F1): "drive" | "none" | "here". */
  send: string | null;
  /** null = an old backend (no Drive): send exactly as v1.7, with no `target`. */
  drive: DriveConfig | null;
}

const THENS: readonly DriveThen[] = ["drive", "pc", "ask"];
const RULE_KINDS: readonly FileKind[] = ["image", "video", "audio", "document", "file"];

function rec(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function then(v: unknown, fallback: DriveThen): DriveThen {
  return THENS.includes(v as DriveThen) ? (v as DriveThen) : fallback;
}

export function parseDriveConfig(raw: unknown): DriveConfig | null {
  const d = rec(raw);
  if (!d) return null;
  const rules: DriveRule[] = Array.isArray(d.rules)
    ? d.rules.flatMap((r): DriveRule[] => {
        const o = rec(r);
        if (!o) return [];
        const kinds = Array.isArray(o.kinds) ? o.kinds.filter((k): k is FileKind => RULE_KINDS.includes(k as FileKind)) : [];
        const over = o.over_mb === null || o.over_mb === undefined || o.over_mb === "" ? null : Number(o.over_mb);
        return [{ kinds, over_mb: over === null || !Number.isFinite(over) ? null : over, then: then(o.then, "pc") }];
      })
    : [];
  return {
    connected: d.connected === true,
    mode: then(d.mode, "pc"),
    version: Number(d.version) || 0,
    rules,
    never_drive: Array.isArray(d.never_drive) ? d.never_drive.map(String) : ["direct", "private_task"],
    can_hold: d.can_hold === true,
  };
}

/** The whole `GET {P}` answer. Anything unreadable = an old backend. */
export function parseFilesConfig(raw: unknown): FilesConfig {
  const r = rec(raw) ?? {};
  const n = (v: unknown) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
  return {
    allowed: r.allowed !== false,
    max_bytes: n(r.max_bytes),
    keep_days: n(r.keep_days),
    send: typeof r.send === "string" ? r.send : null,
    drive: parseDriveConfig(r.drive),
  };
}

// ---- Targets (§3.6) ----

export type DriveTarget =
  | { kind: "group"; id: number }
  | { kind: "direct"; id: number }
  /** Owner caller: the member id. Member caller: id null (their chat with the owner). */
  | { kind: "admin"; id: number | null }
  | { kind: "task"; id: number; private?: boolean }
  | { kind: "new_task"; personal: boolean };

/** The JSON the register call sends (`private` is the client's own note for DR7, never sent). */
export function targetBody(t: DriveTarget): Record<string, unknown> {
  if (t.kind === "new_task") return { kind: "new_task", personal: t.personal };
  return { kind: t.kind, id: t.id };
}

// ---- decide (§3.5) ----

export type NeedPcReason = "no_drive" | "rule_pc" | "direct_chat" | "private_task";

export type Decision = { store: DriveThen } | { refused: NeedPcReason; kind: FileKind; overMb: number | null };

const MB = 1048576;

/**
 * The client copy of `decide(owner, kind, size, target, can_hold, voice_note)`. `cfg` null or not connected → pc.
 * For a caller that can't hold: ask → drive, pc → refused with the reason the server would give.
 */
export function decide(cfg: DriveConfig | null, kind: FileKind, size: number, target: DriveTarget, voiceNote = false): Decision {
  const canHold = !!cfg?.can_hold;
  const refuse = (reason: NeedPcReason, overMb: number | null = null): Decision => ({ refused: reason, kind, overMb });
  if (!cfg || !cfg.connected) return canHold ? { store: "pc" } : refuse("no_drive");
  if (target.kind === "direct") return canHold ? { store: "pc" } : refuse("direct_chat");
  if ((target.kind === "task" && target.private) || (target.kind === "new_task" && target.personal)) return canHold ? { store: "pc" } : refuse("private_task");
  let answer: DriveThen = cfg.mode;
  let overMb: number | null = null;
  for (const r of cfg.rules) {
    if (r.kinds.length && !r.kinds.includes(kind)) continue;
    if (r.over_mb !== null && !(size > r.over_mb * MB)) continue;
    answer = r.then;
    overMb = r.over_mb;
    break;
  }
  if (voiceNote && answer === "ask") answer = "drive";
  if (!canHold) {
    if (answer === "ask") answer = "drive";
    if (answer === "pc") return refuse("rule_pc", overMb);
  }
  return { store: answer };
}

const KIND_PLURAL: Record<FileKind, string> = { image: "Photos", video: "Videos", audio: "Audio files", document: "Documents", file: "Files" };

/** The `files_need_pc` words (§3.6 Errors). */
export function needPcText(reason: NeedPcReason, kind: FileKind = "file", overMb: number | null = null): string {
  switch (reason) {
    case "no_drive":
      return "Add files from the Zinwe app on your PC.";
    case "rule_pc":
      return overMb === null ? `${KIND_PLURAL[kind]} are sent from a PC.` : `${KIND_PLURAL[kind]} over ${overMb} MB are sent from a PC.`;
    case "direct_chat":
      return "Files in a direct chat are sent from the Zinwe app on your PC.";
    case "private_task":
      return "Files on a private task stay on your PC.";
  }
}

export function isNeedPcReason(v: unknown): v is NeedPcReason {
  return v === "no_drive" || v === "rule_pc" || v === "direct_chat" || v === "private_task";
}

// ---- The ask sheet ----

export function askCopy(count: number, keepDays: number | null): {
  title: string;
  rule: string;
  drive: [string, string];
  pc: [string, string];
  note: string;
  send: string;
} {
  const n = Math.max(1, count);
  return {
    title: n === 1 ? "Where should this file go?" : `Where should these ${n} files go?`,
    rule: "Your rule on the Storage page is “Ask each time”.",
    drive: ["Send to Google Drive", "Opens on any device, even when this browser is closed."],
    pc: ["Keep in this browser", `Opens for others only while Zinwe is open here. Kept for ${keepDays ?? 30} days.`],
    note: "Files sent to Drive are saved in the “Zinwe” folder of your Google Drive. They stay there after you stop sharing them here.",
    send: n === 1 ? "Send 1 file" : `Send ${n} files`,
  };
}

// ---- File state line (§3.7.4, boards c-5 / c-6) ----

export type StateTone = "drive" | "pc" | "upload" | "browser" | "warn" | "stopped";

export interface StateLine {
  tone: StateTone;
  text: string;
  /** A second line (Drive off, stopped). */
  sub: string | null;
  /** Uploading: 0…1. */
  progress: number | null;
  /** Hide the Download button (Drive isn't connected). */
  noDownload: boolean;
}

export interface StateContext {
  /** The sender's first name ("Priya"), for "Opens while Priya's PC is on". */
  sender: string;
  mine: boolean;
  /** This browser keeps the file. */
  heldHere: boolean;
  /** The company name for the Drive-off line ("Kitecrest Digital"). */
  company?: string;
  /** Who stops files on the Storage page ("Ananya (you)" for the owner, "Ananya" for a member). */
  ownerName?: string;
  /** A member reads "Ananya can connect it again." under Drive off. */
  member?: boolean;
  /** Live upload progress from this browser's own upload (0…1), when it is running. */
  uploading?: number | null;
}

/**
 * The line under a file card. null = nothing new to say (an old backend, or a v1.7-shaped file): the card renders
 * exactly as v1.7.
 */
export function fileStateLine(file: Pick<ChatFile, "store" | "drive_state" | "opens" | "state" | "stopped_by">, ctx: StateContext): StateLine | null {
  const line = (tone: StateTone, text: string, sub: string | null = null, progress: number | null = null, noDownload = false): StateLine => ({ tone, text, sub, progress, noDownload });
  if (file.state === "stopped" && file.stopped_by === "owner") {
    const who = ctx.ownerName || "the owner";
    return line("stopped", "Not shared any more.", `Stopped by ${who} on the Storage page.`, null, true);
  }
  if (file.state !== "ok") return null;
  if (file.store === null && file.drive_state === null && file.opens === null) return null;
  const pcLine = () =>
    ctx.mine && ctx.heldHere
      ? line("browser", "Kept in this browser · opens while Zinwe is open here")
      : line("pc", `Opens while ${ctx.mine ? "your" : `${ctx.sender || "their"}’s`} PC is on`);
  switch (file.drive_state) {
    case "ready":
      return file.opens === "no" ? null : line("drive", "On Drive · opens anywhere");
    case "uploading": {
      const p = ctx.uploading ?? null;
      if (p !== null) return line("upload", `Uploading to Drive ${Math.round(Math.min(1, Math.max(0, p)) * 100)}%`, null, p);
      return ctx.mine || file.opens !== "holder_online" ? line("upload", "Uploading to Drive", null, null) : pcLine();
    }
    case "off": {
      // Drive isn't reachable now. When the sender's PC or browser still keeps its copy (`opens: holder_online`),
      // the file still opens from there: say so and keep Download (z_chat/files.py `opens`).
      if (file.opens === "holder_online") {
        const pc = pcLine();
        return { ...pc, sub: "Not on Google Drive now: Drive isn’t connected." };
      }
      if (file.opens === "anywhere") return line("drive", "On Drive · opens anywhere");
      const company = ctx.company || "the company";
      const sub = `This file is in ${company}’s Google Drive, which isn’t connected now.${ctx.member && ctx.ownerName ? ` ${ctx.ownerName} can connect it again.` : ""}`;
      return line("warn", "Drive isn’t connected", sub, null, true);
    }
    case "requested":
      return line("upload", "Waiting to move to Drive");
    case "failed":
    case "missing":
    default:
      if (file.opens === "anywhere") return line("drive", "On Drive · opens anywhere");
      if (file.opens === "holder_online") return pcLine();
      return null;
  }
}

/** The task panel row's tail: "Opens anywhere" / "Opens while Priya's PC is on" (board t-drive). */
export function taskOpensText(file: Pick<ChatFile, "drive_state" | "opens" | "store">, sender: string, mine: boolean): string | null {
  if (file.drive_state === "ready" || file.opens === "anywhere") return "Opens anywhere";
  // Drive off but the sender's copy still opens (`holder_online`): the PC line, not "Drive isn't connected".
  if (file.drive_state === "off" && file.opens !== "holder_online") return "Drive isn’t connected";
  if (file.opens === "holder_online") return `Opens while ${mine ? "your" : `${sender || "their"}’s`} PC is on`;
  return null;
}

export function isOnDrive(file: Pick<ChatFile, "store" | "drive_state"> | null | undefined): boolean {
  return !!file && file.store === "drive" && file.drive_state === "ready";
}

// ---- G3: `state_at` ----

function ms(at: string | null | undefined): number | null {
  if (!at) return null;
  const t = Date.parse(at);
  return Number.isNaN(t) ? null : t;
}

/**
 * The G3 rule (§3.10): an incoming file state applies only when its `state_at` ≥ the held one. A held file with no
 * `state_at` (v1.7 shape) always takes a stamped one; an unstamped incoming never replaces a stamped held one.
 */
export function newerFile(held: ChatFile | null | undefined, incoming: ChatFile | null | undefined): ChatFile | null {
  if (!incoming) return held ?? null;
  if (!held || held.id !== incoming.id) return held ?? incoming;
  const a = ms(held.state_at);
  const b = ms(incoming.state_at);
  if (b === null) return a === null ? incoming : held;
  if (a === null) return incoming;
  return b >= a ? incoming : held;
}

/** The `line.file` of a G3 event (`chat.message.edited` with reason `file_state`), or null for any other event. */
export function fileStateOfEvent(type: string, data: unknown): ChatFile | null {
  const d = rec(data);
  if (!d) return null;
  if (type === "chat.message.edited" && d.reason === "file_state") return normaliseFile(rec(d.line)?.file);
  if ((type === "admin_chat.message.updated" || type === "task.upsert") && d.reason === "file_state") {
    return normaliseFile(rec(d.message)?.file ?? rec(d.line)?.file ?? d.file);
  }
  return null;
}

/** `drive.changed` data: `{connected, files_send, rules_version}` (owner also `state`). */
export function driveChangedOf(type: string, data: unknown): { connected: boolean; rulesVersion: number; filesSend: string | null } | null {
  if (type !== "drive.changed") return null;
  const d = rec(data) ?? {};
  return { connected: d.connected === true, rulesVersion: Number(d.rules_version) || 0, filesSend: typeof d.files_send === "string" ? d.files_send : null };
}

/** Refetch `GET {P}` when the event's `rules_version` is newer than the held config (or connection flipped). */
export function needsRefetch(held: FilesConfig | null, ev: { connected: boolean; rulesVersion: number }): boolean {
  if (!held) return true;
  if (!held.drive) return ev.connected;
  return ev.rulesVersion > held.drive.version || ev.connected !== held.drive.connected;
}

/** `file.drive_job {file_id, holder}`: act only when `holder` is this browser. */
export function driveJobFor(type: string, data: unknown, me: string): string | null {
  if (type !== "file.drive_job") return null;
  const d = rec(data);
  if (!d || typeof d.file_id !== "string" || !d.file_id) return null;
  return d.holder === me ? d.file_id : null;
}

// ---- /drive and the picker (§3.8) ----

/**
 * `/drive lumen` → "lumen"; `/dr` or a bare `/` → "" (still typing the word: the menu offers /drive, board c-2);
 * anything else → null.
 */
export function parseDriveCommand(text: string): string | null {
  const m = /^\/(\S*)(?:\s+([\s\S]*))?$/.exec(text);
  if (!m) return null;
  const word = m[1].toLowerCase();
  if (!"drive".startsWith(word)) return null;
  if (!word && m[2] !== undefined) return null;
  if (m[2] !== undefined && word !== "drive") return null;
  return (m[2] ?? "").replace(/\n[\s\S]*$/, "").trim();
}

export type PickerChip = "all" | "document" | "image" | "video";

export const PICKER_CHIPS: ReadonlyArray<[PickerChip, string]> = [
  ["all", "All"],
  ["document", "Documents"],
  ["image", "Photos"],
  ["video", "Videos"],
];

/** Tasks never take videos (L38): no Videos chip, and video rows are left out. */
export function pickerChips(forTask: boolean): ReadonlyArray<[PickerChip, string]> {
  return forTask ? PICKER_CHIPS.filter(([k]) => k !== "video") : PICKER_CHIPS;
}

export interface SearchRow {
  file: ChatFile;
  place: { kind: string; id: number | null; name: string };
  shared_at: string | null;
}

export function parseSearch(raw: unknown, forTask = false): SearchRow[] {
  const list = Array.isArray(rec(raw)?.results) ? (rec(raw)?.results as unknown[]) : Array.isArray(raw) ? raw : [];
  const out: SearchRow[] = [];
  const seen = new Set<string>();
  for (const r of list) {
    const o = rec(r);
    const file = normaliseFile(o?.file);
    if (!file || seen.has(file.id)) continue;
    if (forTask && file.kind === "video") continue;
    seen.add(file.id);
    const p = rec(o?.place);
    out.push({
      file,
      place: { kind: String(p?.kind ?? ""), id: p?.id === null || p?.id === undefined ? null : Number(p.id), name: String(p?.name ?? "") },
      shared_at: typeof o?.shared_at === "string" ? o.shared_at : file.created_at,
    });
  }
  return out;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function clock(d: Date): string {
  const h = d.getHours();
  const m = d.getMinutes();
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** "today, 10:12 AM" · "yesterday, 4:10 PM" · "Fri 6 Nov" (local time). */
export function sharedWhen(at: string | null, now: number): string {
  const t = ms(at);
  if (t === null) return "";
  const d = new Date(t);
  const today = new Date(now);
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(today) - startOf(d)) / 86_400_000);
  if (days === 0) return `today, ${clock(d)}`;
  if (days === 1) return `yesterday, ${clock(d)}`;
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** The picker row's second line: "2.4 MB · Design · today, 10:12 AM". */
export function pickerMeta(row: SearchRow, now: number): string {
  return [formatSize(row.file.size), row.place.name, sharedWhen(row.shared_at, now)].filter(Boolean).join(" · ");
}

/** The `kind` query for a chip (All = none). */
export function chipQuery(chip: PickerChip): string {
  return chip === "all" ? "" : chip;
}

export const PICKER_COPY = {
  title: "From Google Drive",
  search: "Search Drive files",
  empty: "No Drive files yet",
  emptyHint: "Files sent to Google Drive in Zinwe show up here.",
  noMatch: "No Drive files match",
  foot: "Only files you can already open in Zinwe. Nothing else in your Google Drive is listed.",
  footMember: "Only files you can already open in Zinwe. Nothing else in the company’s Google Drive is listed.",
  add: "Add",
  failed: "Couldn’t load Drive files. Try again.",
} as const;

export const MENU_COPY = {
  fromComputer: "From this computer",
  fromDrive: "From Drive",
  fromDriveHint: "Files already shared in Zinwe",
  taskComputerHint: "Document or photo. Goes to Google Drive and opens anywhere",
  taskDriveHint: "A file already shared in Zinwe",
  memberComputer: (company: string) => `Goes to ${company || "the company"}’s Google Drive. Opens anywhere.`,
  privateOff: "Private chats don’t use Google Drive. Send files here from the Zinwe app on your PC.",
  privateTaskOff: "Files on a private task stay on your PC. Add them from the Zinwe app there, or pick one from Drive.",
  driveOff: "Send files from your PC. Open the Zinwe app there to add a file. You can open files others send right here.",
} as const;

/** A picked Drive file in a tray: its kind from the FileJSON (or the name). */
export function refKind(file: Pick<ChatFile, "kind" | "name" | "mime">): FileKind {
  return file.kind || kindOf(file.name, file.mime);
}
