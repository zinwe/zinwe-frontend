/**
 * TASK-07 (F5): a task's files, pure parts (tasks contract §5, §6.6, DECISIONS D5, L43).
 *
 * Files never sit on our server. A file added from the owner's browser opens while Zinwe is open in that browser; a
 * file a member added opens while that member's PC is on. The words below are the ones on the v1.7 boards
 * (DashTasks files, DashPhoneTasks files). No React: the unit tests run it under plain Node.
 */
import { FILE_COPY, formatSize, normaliseFile, type ChatFile } from "../../lib/chatFileModel.ts";
import type { TeamTaskJson } from "../../lib/api/teamTasks.ts";

/** A task holds up to 20 files; only files still shared count (tasks C34). */
export const TASK_FILES_MAX = 20;

export const FILES_HINT = "Files stay where they were added and open while that PC or browser is on. Kept for 30 days.";
export const FILES_EMPTY_HINT = "Add a brief, a picture or a sheet. It is kept in this browser and opens while Zinwe is open here.";
export const FILES_FULL = "A task can hold up to 20 files.";
export const FILES_ADD_HINT = "Up to 20 files. They are kept in this browser and open while Zinwe is open here.";

export interface TaskFile extends ChatFile {
  /** `owner` = added from this browser, `member` = from that person's PC. */
  addedBy: "owner" | "member";
  byMemberId: number | null;
  addedAt: string | null;
}

/** The task's files, oldest added first (the server's order); a row that isn't a file is skipped. */
export function taskFilesOf(raw: Pick<TeamTaskJson, "attachments"> | null | undefined): TaskFile[] {
  const out: TaskFile[] = [];
  for (const a of raw?.attachments ?? []) {
    const f = normaliseFile(a);
    if (!f) continue;
    const addedBy = a.added_by === "member" || (a.added_by === undefined && a.by_member_id != null) ? "member" : "owner";
    out.push({ ...f, addedBy, byMemberId: a.by_member_id ?? null, addedAt: a.added_at ?? null });
  }
  return out;
}

/** Files that still count toward the 20 (still shared). */
export function liveFileCount(files: readonly TaskFile[]): number {
  return files.filter((f) => f.state === "ok").length;
}

/** The paperclip count next to a card or row: the files still shared, the same count the 20 cap uses. */
export function fileCount(raw: Pick<TeamTaskJson, "attachments"> | null | undefined): number {
  return liveFileCount(taskFilesOf(raw));
}

/** Room left for new files. */
export function roomForFiles(files: readonly TaskFile[]): number {
  return Math.max(0, TASK_FILES_MAX - liveFileCount(files));
}

export interface FileLineCtx {
  /** First name of the person who added a member's file. */
  first: string;
  /** Their PC is known to be off (the directory's last report). */
  off: boolean;
  /**
   * The owner's own file: this browser keeps it (true), or another browser of the owner does (false). Left out = this
   * browser (today's line). L86 (L-3): "here" is only true in the browser that holds it.
   */
  heldHere?: boolean;
}

/** L86 (L-3): the owner's file kept by another of their browsers. */
export const OTHER_BROWSER = {
  opens: "Opens while Zinwe is open in your other browser",
  waiting: "Waiting for your other browser…",
} as const;

/** The row's waiting line when Open meets a holder that is away: only the owner's other browser has its own words. */
export function fileWaitingText(f: TaskFile, ctx: FileLineCtx): string | undefined {
  return f.addedBy === "owner" && ctx.heldHere === false ? OTHER_BROWSER.waiting : undefined;
}

/**
 * The line under a file: "2.4 MB · from you · Opens while Zinwe is open here", "1.8 MB · from Priya · Opens while
 * Priya’s PC is on", "… Priya’s PC is off. Opens when it is on again", or what became of it. The owner's file in a
 * browser that does not keep it: "… from you · Opens while Zinwe is open in your other browser".
 */
export function fileLine(f: TaskFile, ctx: FileLineCtx): string {
  const size = formatSize(f.size);
  const mine = f.addedBy === "owner";
  const from = mine ? "from you" : `from ${ctx.first || "the team"}`;
  if (f.state === "stopped" || f.state === "gone") return `${size} · ${from} · ${FILE_COPY.notShared}`;
  if (f.state === "old") return `${size} · ${from} · Kept for 30 days, so it is no longer available.`;
  if (mine) return `${size} · ${from} · ${ctx.heldHere === false ? OTHER_BROWSER.opens : "Opens while Zinwe is open here"}`;
  const pc = ctx.first ? `${ctx.first}’s PC` : "the sender’s PC";
  return ctx.off ? `${size} · ${from} · ${capitalise(pc)} is off. Opens when it is on again` : `${size} · ${from} · Opens while ${pc} is on`;
}

const capitalise = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** The Open button can be pressed: the file is still shared. */
export function fileOpenable(f: TaskFile): boolean {
  return f.state === "ok" && f.available;
}

/**
 * The row's status dot is grey (`data-off`) when the holder is known to be off, the file is no longer shared, or the
 * row is waiting for the holder (L-2): never green next to "Waiting for …".
 */
export function fileDotOff(holderOff: boolean, openable: boolean, waiting: boolean): boolean {
  return holderOff || !openable || waiting;
}

/** "Files · 2", or "Files" when there are none. */
export function filesHead(n: number): string {
  return n > 0 ? `Files · ${n}` : "Files";
}

/** The paperclip's label for screen readers. */
export function clipLabel(n: number): string {
  return `${n} ${n === 1 ? "file" : "files"}`;
}
