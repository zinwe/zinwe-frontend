import { normaliseFile, type ChatFile } from "../chatFileModel";
import { authedRequest } from "./http";

/**
 * v1.4 team chat (z_chat), owner side: groups, their messages, reports and the chat settings. Contract: the v1.4
 * brief §1b (D:\Programming\zinwe-wt\_v14\BRIEF.md; the backend's api-v14.md when it lands). Plan module: team_chat.
 *
 * Privacy (owner decision, final): the owner is in every group and never reads chats between members, so there is
 * no endpoint for them here. The owner's own chat with each person stays on the member message API (devices.ts).
 *
 * Follows D:\Programming\zinwe-wt\_v14\api-v14.md §2 (8 Nov 2026). Reading is lenient: the group's newest line
 * (`last`, whose `by` is a first name, "" for a system line), a report's `message.by` (a name) and `at`, and
 * seen_by are normalised by the helpers at the bottom, so the screens read one shape.
 */

/** The six group pictures (New group dialog), by key. The API stores a picture as its SVG path (`icon`). */
export type GroupIcon = "design" | "code" | "people" | "megaphone" | "briefcase" | "star";
export const GROUP_ICONS: readonly GroupIcon[] = ["design", "code", "people", "megaphone", "briefcase", "star"];

/** Who wrote a line: the owner/admin, or a member. */
export interface ChatAuthor {
  kind: "owner" | "member";
  member_id: number | null;
  name: string;
}

/** The newest line of a group, for its tile. */
export interface GroupLastLine {
  text: string;
  by: ChatAuthor | null;
  at: string;
  system?: boolean;
  /** The line is a task card. */
  task_id?: number | null;
  /** v1.5: the line carries a file (its preview reads "📎 <name>"). Older backends leave it out. */
  file?: { name: string } | null;
}

export interface ChatGroup {
  id: number;
  kind: "group";
  name: string;
  /** The picture: an SVG path (24×24), as the API stores it. */
  icon: string;
  /** Only the owner can post ("Only you can post"). */
  announce: boolean;
  /** Everyone in the group besides the owner (who is in every group). */
  member_ids: number[];
  /** Lines from others the owner hasn't read yet. */
  unread: number;
  /** Someone tagged the owner (@Ananya) in an unread line. Optional. */
  mentioned?: boolean;
  last_message: GroupLastLine | null;
  last_message_at: string | null;
  created_at: string;
}

export interface ChatReplyQuote {
  id: number;
  by: ChatAuthor | null;
  body: string;
}

export interface ChatMessage {
  id: number;
  by: ChatAuthor | null;
  body: string;
  reply_to: ChatReplyQuote | null;
  /** A task card line (z_devices task id). */
  task_id: number | null;
  /** A system line ("You added A and B."). */
  system: boolean;
  edited: boolean;
  deleted: boolean;
  at: string;
  /** Owner's lines: who has read it. A count, or the readers (names or {name}). */
  seen_by?: number | Array<string | { member_id?: number; name: string }>;
  /** v1.5: a file on the line (show its card + caption, ignore `body`); null/missing = a plain line. */
  file?: ChatFile | null;
}

export interface GroupInput {
  name: string;
  /** An SVG path (one of the six pictures). */
  icon: string;
  member_ids: number[];
  announce: boolean;
}

/** A message a member reported to the owner. Only that message comes here, never the rest of the chat. */
export interface ChatReport {
  id: number;
  conversation: { id: number | null; kind: "group" | "direct"; name: string } | null;
  message: { id: number; body: string; by: ChatAuthor | null; at: string } | null;
  reporter: { member_id: number; name: string } | null;
  note: string;
  created_at: string;
  handled_at: string | null;
}

export interface ChatSettings {
  /** Members may message each other (only people who share a group). Default true. */
  allow_member_dm: boolean;
  /** v1.5: anyone (the owner too) may share files in chat. Missing on an older backend = no file sharing. */
  allow_files?: boolean;
  /** v1.5, read-only: the plan's per-file limit (round 2: Free 1 GB … Businesses 5 GB). */
  file_max_bytes?: number;
  /** v1.5 round 2, read-only: the device route's names for the same, if the settings carry them instead. */
  max_bytes?: number;
  keep_days?: number;
  /** v1.5, read-only: round 2 = 30. */
  file_keep_days?: number;
}

/** How long a line can still be edited or deleted for everyone. */
export const CHAT_EDIT_MS = 15 * 60 * 1000;
export const CHAT_BODY_MAX = 2000;
export const GROUP_NAME_MAX = 60;

const BASE = "/api/chat";

/** GET /api/chat/groups/ — every group, with the owner's unread count and the newest line. */
export async function listGroups(signal?: AbortSignal): Promise<ChatGroup[]> {
  const rows = await authedRequest<unknown>(`${BASE}/groups/`, { signal });
  return listOf(rows).map(normaliseGroup);
}

/** POST /api/chat/groups/ — make a group; the server adds the "You made the group…" line. */
export async function createGroup(input: GroupInput): Promise<ChatGroup> {
  return normaliseGroup(await authedRequest<unknown>(`${BASE}/groups/`, { method: "POST", body: input }));
}

/** PATCH /api/chat/groups/<id>/ — rename, picture, people, announce; each change becomes a system line. */
export async function updateGroup(id: number, patch: Partial<GroupInput>): Promise<ChatGroup> {
  return normaliseGroup(await authedRequest<unknown>(`${BASE}/groups/${id}/`, { method: "PATCH", body: patch }));
}

/** DELETE /api/chat/groups/<id>/ (v1.4.1) → 204: the group and all its lines go for everyone; its tasks stay. */
export async function deleteGroup(id: number): Promise<void> {
  await authedRequest<unknown>(`${BASE}/groups/${id}/`, { method: "DELETE" });
}

/** The owner's Chat list settings (v1.4.1): keys "p<member id>" / "g<group id>"; pins in pin order, max 3. */
export interface ChatPrefsJson {
  pins: string[];
  muted: string[];
  marked: string[];
}

/** GET /api/chat/prefs/ — the same on every browser. */
export function getChatPrefs(signal?: AbortSignal): Promise<ChatPrefsJson> {
  return authedRequest<ChatPrefsJson>(`${BASE}/prefs/`, { signal });
}

/** PUT /api/chat/prefs/ — replaces all three lists (400 {"pins": ["You can pin up to 3 chats."]}). */
export function saveChatPrefs(prefs: ChatPrefsJson): Promise<ChatPrefsJson> {
  return authedRequest<ChatPrefsJson>(`${BASE}/prefs/`, { method: "PUT", body: prefs });
}

/** GET /api/chat/groups/<id>/messages/ — oldest first (sorted here either way); `before` pages back. */
export async function listGroupMessages(id: number, params: { before?: number } = {}, signal?: AbortSignal): Promise<ChatMessage[]> {
  const rows = await authedRequest<unknown>(`${BASE}/groups/${id}/messages/`, { signal, query: { before: params.before } });
  return listOf(rows)
    .map(normaliseMessage)
    .sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime() || a.id - b.id);
}

/**
 * POST /api/chat/groups/<id>/messages/ — a line from the owner, optionally a reply. v1.5: `file_id` attaches an
 * uploaded file (uploadChatFile); `body` may then be blank (it becomes the file's caption).
 */
export async function sendGroupMessage(id: number, input: { body: string; reply_to?: number | null; file_id?: string }): Promise<ChatMessage> {
  return normaliseMessage(await authedRequest<unknown>(`${BASE}/groups/${id}/messages/`, { method: "POST", body: input }));
}

/** PATCH /api/chat/groups/<id>/messages/<mid>/ — the owner's own line, within 15 minutes. */
export async function editGroupMessage(id: number, messageId: number, body: string): Promise<ChatMessage> {
  return normaliseMessage(await authedRequest<unknown>(`${BASE}/groups/${id}/messages/${messageId}/`, { method: "PATCH", body: { body } }));
}

/** DELETE /api/chat/groups/<id>/messages/<mid>/ — delete for everyone, within 15 minutes. */
export async function deleteGroupMessage(id: number, messageId: number): Promise<void> {
  await authedRequest<unknown>(`${BASE}/groups/${id}/messages/${messageId}/`, { method: "DELETE" });
}

/** POST /api/chat/groups/<id>/read/ — the owner read the group up to now. */
export async function markGroupRead(id: number): Promise<void> {
  await authedRequest<unknown>(`${BASE}/groups/${id}/read/`, { method: "POST" });
}

/** POST /api/chat/read-all/ — Mark all as read (every group). */
export async function markAllGroupsRead(): Promise<void> {
  await authedRequest<unknown>(`${BASE}/read-all/`, { method: "POST" });
}

/** GET /api/chat/reports/ — newest first. */
export async function listChatReports(signal?: AbortSignal): Promise<ChatReport[]> {
  return listOf(await authedRequest<unknown>(`${BASE}/reports/`, { signal })).map(normaliseReport);
}

/** POST /api/chat/reports/<id>/handled/ */
export async function markReportHandled(id: number): Promise<ChatReport> {
  return normaliseReport(await authedRequest<unknown>(`${BASE}/reports/${id}/handled/`, { method: "POST" }));
}

export function getChatSettings(signal?: AbortSignal): Promise<ChatSettings> {
  return authedRequest<ChatSettings>(`${BASE}/settings/`, { signal });
}

export function saveChatSettings(patch: Partial<ChatSettings>): Promise<ChatSettings> {
  return authedRequest<ChatSettings>(`${BASE}/settings/`, { method: "PATCH", body: patch });
}

// ---- Reading helpers ----

/** A plain list, or DRF's paginated `{results: [...]}`. */
function listOf(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === "object" && Array.isArray((raw as { results?: unknown }).results)) return (raw as { results: unknown[] }).results;
  return [];
}

/**
 * `last.by` and a report's `message.by` are plain names (a member's, or the owner's first name). L86 (L-1): the newest
 * line's `last` may carry `by_kind` (additive; be-mchat `_last_by_kind`): `"you"` = the reader wrote it (on these owner
 * routes: the owner's own line), `"owner"` = the company owner (what a member reads; taken the same way here),
 * `"member"` = a member, `"system"` = a system line (`by` is ""). "you" / "owner" make the owner's line read "You:".
 * Without it (an older backend) a plain name counts as a member's, as before.
 */
export function authorOf(raw: unknown, byKind?: unknown): ChatAuthor | null {
  if (typeof raw === "string") return raw ? { kind: byKind === "you" || byKind === "owner" ? "owner" : "member", member_id: null, name: raw } : null;
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<ChatAuthor>;
  return { kind: r.kind === "member" ? "member" : "owner", member_id: typeof r.member_id === "number" ? r.member_id : null, name: String(r.name ?? "") };
}

export function normaliseGroup(raw: unknown): ChatGroup {
  const r = (raw ?? {}) as Partial<ChatGroup> & { members?: Array<{ member_id?: number; id?: number }> };
  const ids = Array.isArray(r.member_ids)
    ? r.member_ids.filter((n): n is number => typeof n === "number")
    : Array.isArray(r.members)
      ? r.members.map((m) => m.member_id ?? m.id).filter((n): n is number => typeof n === "number")
      : [];
  const lastRaw = (r.last_message ?? (r as { last?: unknown }).last) as (Partial<GroupLastLine> & { by?: unknown; by_kind?: unknown; file?: unknown; file_name?: unknown }) | null | undefined;
  const last = lastRaw && typeof lastRaw === "object" ? lastRaw : null;
  return {
    id: Number(r.id),
    kind: "group",
    name: String(r.name ?? ""),
    icon: String(r.icon ?? ""),
    announce: !!r.announce,
    member_ids: ids,
    unread: Number(r.unread ?? 0) || 0,
    mentioned: !!r.mentioned,
    last_message: last
      ? {
          text: String(last.text ?? ""),
          by: authorOf(last.by, last.by_kind),
          at: String(last.at ?? ""),
          system: !!last.system || (last.by as unknown) === "",
          task_id: last.task_id ?? null,
          file: lastFileOf(last),
        }
      : null,
    last_message_at: r.last_message_at ?? last?.at ?? null,
    created_at: String(r.created_at ?? ""),
  };
}

/** v1.5: the newest line's file, as `file: {name}` or `file_name` (whichever the server sends), else null. */
function lastFileOf(last: { file?: unknown; file_name?: unknown }): { name: string } | null {
  const f = last.file;
  if (f && typeof f === "object" && typeof (f as { name?: unknown }).name === "string" && (f as { name: string }).name) return { name: (f as { name: string }).name };
  if (typeof last.file_name === "string" && last.file_name) return { name: last.file_name };
  return null;
}

export function normaliseMessage(raw: unknown): ChatMessage {
  const r = (raw ?? {}) as Partial<ChatMessage> & { created_at?: string; file?: unknown };
  const q = r.reply_to && typeof r.reply_to === "object" ? r.reply_to : null;
  return {
    id: Number(r.id),
    by: authorOf(r.by),
    body: String(r.body ?? ""),
    reply_to: q ? { id: Number(q.id), by: authorOf(q.by), body: String(q.body ?? "") } : null,
    task_id: typeof r.task_id === "number" ? r.task_id : null,
    system: !!r.system,
    edited: !!r.edited,
    deleted: !!r.deleted,
    at: String(r.at ?? r.created_at ?? ""),
    seen_by: r.seen_by,
    // A deleted line never shows its file (the server sends null for it anyway).
    file: r.deleted ? null : normaliseFile(r.file),
  };
}

export function normaliseReport(raw: unknown): ChatReport {
  const r = (raw ?? {}) as Partial<ChatReport> & { at?: string; message?: { id?: number; body?: string; by?: unknown; at?: string } | null };
  const m = r.message && typeof r.message === "object" ? r.message : null;
  return {
    id: Number(r.id),
    conversation: r.conversation ?? null,
    message: m ? { id: Number(m.id ?? 0), body: String(m.body ?? ""), by: authorOf(m.by), at: String(m.at ?? "") } : null,
    reporter: r.reporter ?? null,
    note: String(r.note ?? ""),
    created_at: String(r.created_at ?? r.at ?? ""),
    handled_at: r.handled_at ?? null,
  };
}

/** How many have read a line, and their names when the server lists them. */
export function seenOf(m: Pick<ChatMessage, "seen_by">): { count: number; names: string[] } {
  const s = m.seen_by;
  if (typeof s === "number") return { count: s, names: [] };
  if (Array.isArray(s)) {
    const names = s.map((x) => (typeof x === "string" ? x : x?.name ?? "")).filter(Boolean);
    return { count: s.length, names };
  }
  return { count: 0, names: [] };
}
