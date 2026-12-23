import {
  ApiError,
  createGroup,
  deleteGroup,
  deleteGroupMessage,
  editGroupMessage,
  getChatSettings,
  listChatReports,
  listGroupMessages,
  listGroups,
  markAllGroupsRead,
  markGroupRead,
  markReportHandled,
  saveChatSettings,
  sendGroupMessage,
  updateGroup,
  type ChatGroup,
  type ChatMessage,
  type ChatReport,
  type ChatSettings,
  type GroupInput,
  type Member,
} from "../../lib/api";
import { SAMPLES_ON } from "../fixtures";
import * as S from "../fixtures/chat";

/**
 * Where team-chat groups come from (v1.4). The server's /api/chat/ when it has it; otherwise, in a sample build
 * (SAMPLES_ON), the sample groups in fixtures/chat.ts; otherwise (production against an older server) no groups,
 * and the screens hide New group. Decided by the first groups list of the visit: a 404 there means "no chat API".
 *
 * Every screen calls these, never lib/api's chat calls directly, so the switch lives in one place.
 */

type Mode = "unknown" | "api" | "sample" | "none";
let mode: Mode = "unknown";
/** Members for the sample (it lays its groups onto the real team). */
let team: readonly Member[] = [];

/** False when the server has no chat API and there is no sample: no groups, no New group. */
export function groupsAvailable(): boolean {
  return mode !== "none";
}

function notFound(e: unknown): boolean {
  return e instanceof ApiError && e.kind === "not_found";
}

export async function loadGroups(members: readonly Member[] | undefined, signal?: AbortSignal): Promise<ChatGroup[]> {
  if (members) team = members;
  if (mode === "sample") return S.sampleListGroups(team, signal);
  if (mode === "none") return [];
  try {
    const groups = await listGroups(signal);
    mode = "api";
    return groups;
  } catch (e) {
    if (mode === "unknown" && notFound(e)) {
      mode = SAMPLES_ON ? "sample" : "none";
      return mode === "sample" ? S.sampleListGroups(team, signal) : [];
    }
    throw e;
  }
}

export function loadGroupMessages(id: number, signal?: AbortSignal): Promise<ChatMessage[]> {
  return mode === "sample" ? S.sampleListMessages(id, team, signal) : listGroupMessages(id, {}, signal);
}

/** v1.5: `fileId` attaches an uploaded file (never in the sample: it has no file sharing, so no attach button). */
/** v1.8 (§3.8): `ref` = `fileId` is a Drive file picked in the picker, sent as `file_ref` (the server makes a copy row). */
export function postGroupMessage(id: number, body: string, replyTo: number | null, fileId?: string, ref = false): Promise<ChatMessage> {
  if (mode === "sample") return S.sampleSend(id, body, replyTo);
  if (!fileId) return sendGroupMessage(id, { body, reply_to: replyTo });
  return sendGroupMessage(id, ref ? { body, reply_to: replyTo, file_ref: fileId } : { body, reply_to: replyTo, file_id: fileId });
}

export function changeGroupMessage(id: number, messageId: number, body: string): Promise<ChatMessage> {
  return mode === "sample" ? S.sampleEdit(id, messageId, body) : editGroupMessage(id, messageId, body);
}

export function removeGroupMessage(id: number, messageId: number): Promise<void> {
  return mode === "sample" ? S.sampleDelete(id, messageId) : deleteGroupMessage(id, messageId);
}

export function readGroup(id: number): Promise<void> {
  return mode === "sample" ? S.sampleRead(id) : markGroupRead(id);
}

/** Mark all as read: every group (the server does it in one call; the sample one by one). */
export async function readAllGroups(ids: readonly number[]): Promise<void> {
  if (mode === "sample") {
    await Promise.all(ids.map((id) => S.sampleRead(id)));
    return;
  }
  if (mode === "none") return;
  await markAllGroupsRead();
}

export function makeGroup(input: GroupInput): Promise<ChatGroup> {
  return mode === "sample" ? S.sampleCreate(input, team) : createGroup(input);
}

export function editGroup(id: number, patch: Partial<GroupInput>): Promise<ChatGroup> {
  return mode === "sample" ? S.sampleUpdate(id, patch, team) : updateGroup(id, patch);
}

/** Delete a group for everyone (v1.4.1). */
export function removeGroup(id: number): Promise<void> {
  return mode === "sample" ? S.sampleDeleteGroup(id) : deleteGroup(id);
}

/** The chat API is the real one (prefs can live on the server). */
export function groupsFromServer(): boolean {
  return mode === "api";
}

export async function loadReports(signal?: AbortSignal): Promise<ChatReport[]> {
  if (mode === "sample") return S.sampleReports(team, signal);
  if (mode === "none") return [];
  try {
    return await listChatReports(signal);
  } catch (e) {
    if (!notFound(e)) throw e;
    // Asked before the groups list decided: no chat API here, so the same rule applies.
    if (mode === "unknown") mode = SAMPLES_ON ? "sample" : "none";
    return mode === "sample" ? S.sampleReports(team, signal) : [];
  }
}

export function handleReport(id: number): Promise<ChatReport> {
  return mode === "sample" ? S.sampleHandle(id) : markReportHandled(id);
}

export function loadChatSettings(signal?: AbortSignal): Promise<ChatSettings> {
  return mode === "sample" ? S.sampleSettings(signal) : getChatSettings(signal);
}

export function storeChatSettings(patch: Partial<ChatSettings>): Promise<ChatSettings> {
  return mode === "sample" ? S.sampleSaveSettings(patch) : saveChatSettings(patch);
}
