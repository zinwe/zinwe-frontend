/**
 * v1.8 owner Drive + Storage routes (spec v18 §3.3, §3.5, §3.9; core C47/C48(a)/C50). Owner `Token` only.
 * No answer here ever carries a Google token (v18 §2 rule 5); the Picker gets its token from Google in the browser.
 *
 * Old backends have no `/api/drive/`: `loadDriveStatus` answers null there, and the Storage item and the connect
 * screens stay hidden (nothing else breaks).
 */
import {
  parseDriveStatus,
  parseRules,
  parseStoragePage,
  parseStorageRow,
  parseSummary,
  type DriveRule,
  type DriveRules,
  type DriveStatus,
  type RuleThen,
  type StoragePage,
  type StorageRow,
  type StorageSummary,
} from "../driveModel";
import { errorCode } from "./errors";
import { ApiError, authedRequest } from "./http";

export * from "../driveModel";

/** GET /api/drive/ → DriveStatus, or null when this backend has no Drive routes (404/405: an older server). */
export async function loadDriveStatus(signal?: AbortSignal): Promise<DriveStatus | null> {
  try {
    return parseDriveStatus(await authedRequest<unknown>("/api/drive/", { signal }));
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 405)) return null;
    throw error;
  }
}

/** POST /api/drive/connect/ → the Google address to open in this tab (10 per hour). */
export async function startDriveConnect(): Promise<string> {
  const answer = await authedRequest<{ auth_url?: unknown }>("/api/drive/connect/", { method: "POST", body: {} });
  const url = typeof answer?.auth_url === "string" ? answer.auth_url : "";
  // Only ever Google's own sign-in page (never an address a broken answer could point elsewhere).
  if (!url.startsWith("https://accounts.google.com/")) throw new ApiError("server", 500, "Google Drive couldn't be started. Try again in a moment.");
  return url;
}

/** POST /api/drive/connect/peek/ {pending} → the Google account waiting to be connected (C48(a); consumes nothing). */
export async function peekDriveConnect(pending: string, signal?: AbortSignal): Promise<string | null> {
  const answer = await authedRequest<{ google_email?: unknown }>("/api/drive/connect/peek/", { method: "POST", body: { pending }, signal });
  return typeof answer?.google_email === "string" && answer.google_email ? answer.google_email : null;
}

/**
 * What a failed `peek` means for the finish card. The server answers the SAME 404 `not_your_pending` for another
 * owner's step and for this owner's own step that ran out, was already finished (a second tab) or was wiped (C48(a)
 * hides which), so a 404 gets the neutral "This step has ended" card, never the "another Zinwe account" warning
 * (that one stays for finish's 403). Drive switched off ends the step too. Anything else (5xx, 429, network) is
 * "retry": the card can't name the Google account, so Connect stays off until a peek succeeds (v18 §3.3).
 */
export function peekFailure(e: unknown): { end: string } | { retry: true } {
  const code = errorCode(e);
  const status = (e as { status?: number } | null)?.status;
  if (code === "not_your_pending" || status === 404) return { end: "ended" };
  if (code === "pending_expired") return { end: "expired" };
  if (code === "drive_off" || code === "off") return { end: code };
  return { retry: true };
}

/** POST /api/drive/connect/finish/ {pending} → DriveStatus. Only ever called from the owner's tap on Connect. */
export async function finishDriveConnect(pending: string): Promise<DriveStatus> {
  return parseDriveStatus(await authedRequest<unknown>("/api/drive/connect/finish/", { method: "POST", body: { pending } }));
}

/** POST /api/drive/disconnect/ → DriveStatus (tokens wiped, files and rules kept). */
export async function disconnectDrive(): Promise<DriveStatus> {
  return parseDriveStatus(await authedRequest<unknown>("/api/drive/disconnect/", { method: "POST", body: {} }));
}

/** PUT /api/drive/rules/ {mode, rules} → {mode, version, rules}; 400 per field (`mode`, `rules[2].then`). */
export async function saveDriveRules(mode: RuleThen, rules: DriveRule[]): Promise<DriveRules> {
  return parseRules(await authedRequest<unknown>("/api/drive/rules/", { method: "PUT", body: { mode, rules } }));
}

export async function loadStorageSummary(signal?: AbortSignal): Promise<StorageSummary> {
  return parseSummary(await authedRequest<unknown>("/api/storage/summary/", { signal }));
}

/** GET /api/storage/files/ with the query `storageQuery` built (keyset paging by `cursor`). */
export async function listStorageFiles(query: Record<string, string>, signal?: AbortSignal): Promise<StoragePage> {
  return parseStoragePage(await authedRequest<unknown>("/api/storage/files/", { query, signal }));
}

const fileUrl = (id: string, action: string) => `/api/storage/files/${encodeURIComponent(id)}/${action}/`;

/** 202 row; 409 drive_not_connected / already_on_drive / not_movable. */
export async function moveToDrive(id: string): Promise<StorageRow> {
  return parseStorageRow(await authedRequest<unknown>(fileUrl(id, "move-to-drive"), { method: "POST", body: {} }));
}

/** {requested, skipped}: `requested` counts only files really queued (C50). */
export async function moveManyToDrive(ids: string[]): Promise<{ requested: number; skipped: Array<{ id: string; code: string }> }> {
  const raw = await authedRequest<{ requested?: unknown; skipped?: unknown }>("/api/storage/move-to-drive/", { method: "POST", body: { ids } });
  const skipped = Array.isArray(raw?.skipped)
    ? raw.skipped.flatMap((s: unknown) => {
        const o = s && typeof s === "object" ? (s as Record<string, unknown>) : {};
        return typeof o.id === "string" && typeof o.code === "string" ? [{ id: o.id, code: o.code }] : [];
      })
    : [];
  return { requested: typeof raw?.requested === "number" ? raw.requested : 0, skipped };
}

/** The original and every copy stop; `stopped_by = owner`. */
export async function stopStorageFile(id: string): Promise<StorageRow> {
  return parseStorageRow(await authedRequest<unknown>(fileUrl(id, "stop"), { method: "POST", body: {} }));
}

/** Stop + move to the bin of the company's Drive. 409 not_ours / drive_file_shared (C50) leave everything as it was. */
export async function trashInDrive(id: string): Promise<StorageRow> {
  return parseStorageRow(await authedRequest<unknown>(fileUrl(id, "trash-in-drive"), { method: "POST", body: {} }));
}

/** Where a shared or imported file goes (the register `target` of v18 §3.6; never direct or private). */
export type ShareTarget = { kind: "group"; id: number; name: string } | { kind: "admin"; id: number; name: string } | { kind: "task"; id: number; name: string };

function newRef(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Share a ready Drive file (v18 §3.8, `file_ref`): a group line, a line in the owner's chat with one member, or a task
 * attachment. The server makes a copy row; nothing is uploaded. `caption` is the line's text (may be empty).
 */
export async function shareDriveFile(target: ShareTarget, fileRef: string, caption = ""): Promise<void> {
  if (target.kind === "group") {
    await authedRequest<unknown>(`/api/chat/groups/${target.id}/messages/`, {
      method: "POST",
      body: { body: caption, file_ref: fileRef, client_ref: newRef() },
    });
  } else if (target.kind === "admin") {
    await authedRequest<unknown>(`/api/devices/members/${target.id}/message/`, {
      method: "POST",
      body: { title: "", body: caption, file_ref: fileRef, channel: "chat" },
    });
  } else {
    await authedRequest<unknown>(`/api/tasks/${target.id}/attachments/`, { method: "POST", body: { file_ref: fileRef } });
  }
}

/** The same chat or task (kind + id). */
export function sameTarget(a: ShareTarget, b: ShareTarget): boolean {
  return a.kind === b.kind && a.id === b.id;
}

/**
 * Attach imported files one after another; stops at the first refusal. → the ids attached, the ids still to attach
 * (the failed one first) and that refusal, so the page can say "2 of 5 added" and retry only the rest.
 */
export async function attachEach(ids: readonly string[], attach: (id: string) => Promise<void>): Promise<{ done: string[]; left: string[]; error: unknown }> {
  const done: string[] = [];
  for (let i = 0; i < ids.length; i++) {
    try {
      await attach(ids[i]);
      done.push(ids[i]);
    } catch (error) {
      return { done, left: ids.slice(i), error };
    }
  }
  return { done, left: [], error: undefined };
}

/** Attach a file registered for this target (an import: `file_id`, not `file_ref`). */
export async function attachImported(target: ShareTarget, fileId: string): Promise<void> {
  if (target.kind === "group") {
    await authedRequest<unknown>(`/api/chat/groups/${target.id}/messages/`, { method: "POST", body: { body: "", file_id: fileId, client_ref: newRef() } });
  } else if (target.kind === "admin") {
    await authedRequest<unknown>(`/api/devices/members/${target.id}/message/`, { method: "POST", body: { title: "", body: "", file_id: fileId, channel: "chat" } });
  } else {
    await authedRequest<unknown>(`/api/tasks/${target.id}/attachments/`, { method: "POST", body: { file_id: fileId } });
  }
}

/**
 * POST /api/storage/import-drive/ (U9, Should): files the owner picked in Google's Picker become holder-less Drive
 * files for `target` (they stay where they are in Drive). 400 `not_picked` when Zinwe can't open one. → their ids.
 */
export async function importFromDrive(driveFileIds: string[], target: ShareTarget): Promise<string[]> {
  const rows = await authedRequest<unknown>("/api/storage/import-drive/", {
    method: "POST",
    body: { drive_file_ids: driveFileIds, target: { kind: target.kind, id: target.id } },
  });
  return Array.isArray(rows)
    ? rows.flatMap((r: unknown) => (r && typeof r === "object" && typeof (r as Record<string, unknown>).id === "string" ? [(r as Record<string, string>).id] : []))
    : [];
}
