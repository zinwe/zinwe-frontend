/**
 * F9 (board MemberChat): the member web's chat lines, as pure rules (`node --test`, tests/v17-member-f7f9-fix.test.ts).
 *
 * - Owner chat lines (A1, MessageJSON) never show "Edited": `edited_at` there only says which copy is newer (core
 *   §3.7, DECISIONS L10); team chat lines (C4, Line) show it from `edited`.
 * - A file line shows its caption only, never the server's fallback text ("📎 name (2.1 MB)", "Voice note · 0:14").
 * - `stillWanted`: a thread answer is used only if it is the newest request for the chat still on screen.
 * - The outbox: a line that could not go out (offline) waits as "Waiting to send" and goes out with the SAME
 *   `client_ref` when the browser is back online (board MemberChat).
 */
import { captionOf, normaliseFile, type ChatFile } from "../lib/chatFileModel.ts";
import type { LineJSON } from "../lib/api/member.ts";
import { adminText, firstName, type AdminMessageJSON } from "./model.ts";

export interface Line {
  key: string;
  mine: boolean;
  who: string;
  text: string;
  at: string;
  edited: boolean;
  deleted: boolean;
  seen: number;
  file: ChatFile | null;
  task: { title: string; status: string } | null;
}

export function fromAdmin(m: AdminMessageJSON, owner: string): Line {
  const file = normaliseFile(m.file);
  return {
    key: `a${m.id}`,
    mine: m.sender === "member",
    who: m.sender === "member" ? "You" : owner,
    // A file line: its caption (the body), never the title, which is the fallback "📎 name" / "Voice note · 0:14".
    text: file ? captionOf(m.body, file) : adminText(m),
    at: m.created_at,
    edited: false,
    deleted: false,
    seen: m.sender === "member" && m.read_by_owner ? 1 : 0,
    file,
    task: m.task ? { title: m.task.title, status: m.task.status } : null,
  };
}

export function fromLine(l: LineJSON, me: number): Line {
  const mine = l.by.kind === "member" && l.by.member_id === me;
  const file = normaliseFile(l.file);
  return {
    key: `l${l.id}`,
    mine,
    who: mine ? "You" : firstName(l.by.name || "Owner"),
    text: file ? captionOf(l.body, file) : l.body,
    at: l.at,
    edited: !!l.edited,
    deleted: !!l.deleted,
    seen: (l.seen_by ?? []).filter((p) => p.member_id !== me).length,
    file,
    task: null,
  };
}

/** The chat on screen: "owner" or "c:<conversation id>". */
export function chatKey(sel: string | null, convId: number | null | undefined): string {
  if (sel === "owner") return "owner";
  return convId ? `c:${convId}` : "";
}

export interface ThreadRequest {
  seq: number;
  key: string;
}

/** Use a thread answer only if no newer request started and the same chat is still on screen. */
export function stillWanted(request: ThreadRequest, latest: ThreadRequest): boolean {
  return request.seq === latest.seq && request.key === latest.key && request.key !== "";
}

/** One random id per line sent (core §3.7 `client_ref`), kept across its retries. */
export function newClientRef(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

/** A send that failed without an answer from the server (offline, timeout): it waits in the outbox. */
export function isOfflineFailure(error: unknown): boolean {
  return !!error && typeof error === "object" && (error as { kind?: unknown }).kind === "network";
}

export interface PendingLine {
  ref: string;
  chat: string;
  body: string;
  at: string;
}

export const WAITING = { label: "Waiting to send", tip: "Goes out when you are back online" } as const;

/** Add a line to the outbox (once per `client_ref`). */
export function queueLine(outbox: readonly PendingLine[], line: PendingLine): PendingLine[] {
  return outbox.some((p) => p.ref === line.ref) ? [...outbox] : [...outbox, line];
}

/** The outbox after `ref` went out. */
export function sentLine(outbox: readonly PendingLine[], ref: string): PendingLine[] {
  return outbox.filter((p) => p.ref !== ref);
}

/** The lines waiting in one chat, oldest first. */
export function waitingIn(outbox: readonly PendingLine[], chat: string): PendingLine[] {
  return outbox.filter((p) => p.chat === chat);
}
