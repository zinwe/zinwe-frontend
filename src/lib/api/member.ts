/**
 * F9 (TASK-06, HOME-01, BE-03): the member web's own API client (member-api.md §3; core §4).
 *
 * Apart from the owner's client on purpose: it sends `Authorization: Member <token>` from `memberSession.ts` and never
 * reads or clears the owner's "zinwe.token" — and the owner's `authedRequest` never sees this token. A 401 drops only
 * the member token we sent. Errors carry the server's machine `code` (core §4.1/§4.4) as well as a plain sentence.
 *
 * Deliberately not re-exported from `api/index.ts`: owner screens can't pick it up by accident.
 */
import { clearMemberToken } from "../memberSession";
import { normaliseFile, parseTicket, type ChatFile, type FileTicket } from "../chatFileModel";
import type { AdminMessageJSON, ConversationJSON, MeJSON, TaskJSON } from "../../member/model";
import { APP_VERSION, webAppHeader } from "../appVersion";
import { ApiError, ERROR_COPY } from "./errors";
import { API_BASE } from "./http";
import { memberCall, MemberApiError, type MemberRequestOptions } from "./memberCore";

export { MemberApiError, subscribeMemberGate, UPDATE_COPY, type MemberGate } from "./memberCore";

// This build's version (core §6) comes from lib/appVersion.ts (VITE_APP_VERSION from package.json, else WEB_VERSION).
const TRANSPORT = { base: API_BASE, appHeader: webAppHeader(APP_VERSION) };

/** The member route isn't on this server yet (404 on the route itself). */
export function routeMissing(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

export interface ClientInfo {
  app: "zinwe";
  platform: "web";
  device_name: string;
  os_version: string;
  app_version: string;
  install_id: string;
}

const INSTALL_KEY = "zinwe.member.install";

/** One id per browser (core §4.1 `client.install_id`): the session list can tell browsers apart. */
export function installId(): string {
  try {
    const held = window.localStorage.getItem(INSTALL_KEY);
    if (held) return held;
    const made = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    window.localStorage.setItem(INSTALL_KEY, made);
    return made;
  } catch {
    return "web";
  }
}

export function clientInfo(deviceName: string): ClientInfo {
  return {
    app: "zinwe",
    platform: "web",
    device_name: deviceName.slice(0, 120),
    os_version: (typeof navigator !== "undefined" ? navigator.platform || "" : "").slice(0, 60),
    app_version: APP_VERSION.slice(0, 40),
    install_id: installId(),
  };
}

export async function memberRequest<T>(path: string, options: MemberRequestOptions = {}): Promise<T> {
  return memberCall<T>(TRANSPORT, path, options);
}

// ---- Sign-in and session (S1–S9) ----

const AUTH = "/api/member/auth/";

/** S1: always the same answer whether or not the email is a member's. */
export async function requestMemberCode(email: string): Promise<{ detail: string; retry_after: number }> {
  return memberRequest(`${AUTH}code/`, { method: "POST", body: { email }, anonymous: true });
}

/** S2: signed in, or `{choose, pick_token}` — read the answer with `parseVerify`. */
export async function verifyMemberCode(email: string, code: string, client: ClientInfo): Promise<unknown> {
  return memberRequest(`${AUTH}verify/`, { method: "POST", body: { email, code, client }, anonymous: true });
}

/** S3: the team picked from `choose[]`. */
export async function selectMemberTeam(pickToken: string, memberId: number, client: ClientInfo): Promise<unknown> {
  return memberRequest(`${AUTH}select/`, { method: "POST", body: { pick_token: pickToken, member_id: memberId, client }, anonymous: true });
}

/** S4: ends this session on the server. The token is dropped here whatever the server says. */
export async function memberLogout(): Promise<void> {
  try {
    await memberRequest(`${AUTH}logout/`, { method: "POST" });
  } catch {
    // Already gone or offline: the browser forgets it anyway.
  } finally {
    clearMemberToken();
  }
}

export async function getMemberMe(signal?: AbortSignal): Promise<MeJSON> {
  return memberRequest("/api/member/me/", { signal });
}

/** S9: accept the member notice. */
export async function acceptMemberNotice(version: string): Promise<unknown> {
  return memberRequest("/api/member/consent/", { method: "POST", body: { version } });
}

// ---- Help (P6) ----

export async function sendMemberIssue(body: Record<string, unknown>): Promise<{ id: number }> {
  return memberRequest("/api/member/issues/", { method: "POST", body });
}

// ---- Tasks (tasks §5–§7, one URL for owner and member) ----

export interface TaskPage {
  results: TaskJSON[];
  next_cursor: string | null;
  server_time?: string;
}

export async function listMemberTasks(status: "open" | "done", limit: number, signal?: AbortSignal): Promise<TaskPage> {
  const raw = await memberRequest<TaskPage | TaskJSON[]>("/api/tasks/", { query: { scope: "all", status, limit }, signal });
  if (Array.isArray(raw)) return { results: raw, next_cursor: null };
  return { results: raw?.results ?? [], next_cursor: raw?.next_cursor ?? null, server_time: raw?.server_time };
}

export async function addPersonalTask(body: Record<string, unknown>): Promise<TaskJSON> {
  return memberRequest("/api/tasks/", { method: "POST", body });
}

export async function memberTaskAction(id: number, action: "done" | "undo", undoOf?: number): Promise<TaskJSON> {
  const body: Record<string, unknown> = { action };
  if (undoOf) body.undo_of = undoOf;
  const out = await memberRequest<TaskJSON | { task: TaskJSON }>(`/api/tasks/${id}/action/`, { method: "POST", body });
  return out && typeof out === "object" && "task" in out && out.task ? out.task : (out as TaskJSON);
}

// ---- Chat (C1, C4, C5, C8; A1–A3) ----

export async function listConversations(signal?: AbortSignal): Promise<ConversationJSON[]> {
  const raw = await memberRequest<ConversationJSON[] | { results: ConversationJSON[] }>("/api/member/chat/", { signal });
  return Array.isArray(raw) ? raw : (raw?.results ?? []);
}

export interface LineJSON {
  id: number;
  by: { kind: "owner" | "member" | "system"; member_id: number | null; name: string };
  body: string;
  at: string;
  edited?: boolean;
  deleted?: boolean;
  seen_by?: Array<{ member_id: number; name: string }>;
  file?: unknown;
}

export async function conversationLines(id: number, signal?: AbortSignal): Promise<LineJSON[]> {
  const raw = await memberRequest<LineJSON[] | { results: LineJSON[] }>(`/api/member/chat/${id}/messages/`, { query: { limit: 50 }, signal });
  return Array.isArray(raw) ? raw : (raw?.results ?? []);
}

/** v1.8 (U8, §3.8): a file on a member line: one just uploaded to Drive (`file_id`) or picked "From Drive" (`file_ref`). */
export type MemberLineFile = { file_id: string } | { file_ref: string };

export async function postLine(id: number, body: string, clientRef: string, file?: MemberLineFile): Promise<LineJSON> {
  return memberRequest(`/api/member/chat/${id}/messages/`, { method: "POST", body: { body, client_ref: clientRef, ...(file ?? {}) } });
}

export async function readConversation(id: number): Promise<void> {
  await memberRequest(`/api/member/chat/${id}/read/`, { method: "POST" });
}

export async function adminChat(signal?: AbortSignal): Promise<AdminMessageJSON[]> {
  const raw = await memberRequest<AdminMessageJSON[] | { results: AdminMessageJSON[] }>("/api/member/admin-chat/", { signal });
  return Array.isArray(raw) ? raw : (raw?.results ?? []);
}

export async function replyToOwner(body: string, clientRef: string, file?: MemberLineFile): Promise<AdminMessageJSON> {
  return memberRequest("/api/member/admin-chat/", { method: "POST", body: { body, client_ref: clientRef, ...(file ?? {}) } });
}

export async function readAdminChat(): Promise<void> {
  await memberRequest("/api/member/admin-chat/read/", { method: "POST" });
}

// ---- Files: playing and downloading only (F3, F4; L36: no sending from the member web) ----

export async function memberFile(id: string, signal?: AbortSignal): Promise<ChatFile | null> {
  return normaliseFile(await memberRequest(`/api/member/chat/files/${encodeURIComponent(id)}/`, { signal }));
}

export async function memberFileTicket(id: string, signal?: AbortSignal): Promise<FileTicket> {
  const ticket = parseTicket(await memberRequest(`/api/member/chat/files/${encodeURIComponent(id)}/ticket/`, { method: "POST", signal }));
  if (!ticket) throw new MemberApiError("server", 500, ERROR_COPY.server, "");
  return ticket;
}
