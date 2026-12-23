/**
 * L83 (5) / L81 (1): the Tasks page scope select, "Tasks you sent" (default, `scope=assigned`) or "Their own tasks"
 * (`scope=personal`: the owner sees only personal tasks with `visibility = owner_can_read`, D3; private ones never).
 * Pure (node tests): the select's words, the query, and the read-only rows. The owner can't act on these tasks.
 *
 * The owner `scope=personal` answer is v1.7's (z_devices task_service `SCOPES`, `visible()`); the lane report proposes a
 * tasks C row that records it.
 */
import type { TeamTaskJson } from "../../lib/api/teamTasks.ts";

export type TaskScope = "sent" | "own";

/** L69c words: "Their own to-dos" became "Their own tasks". */
export const SCOPE_OPTIONS: ReadonlyArray<[TaskScope, string]> = [
  ["sent", "Tasks you sent"],
  ["own", "Their own tasks"],
];

export const OWN_COPY = {
  empty: "No tasks of their own to show.",
  emptyHint: "You see a person's own tasks only when they let you. Tasks they keep private never show here.",
  unsupported: "Their own tasks show here once the server is updated.",
  readOnly: "Their own tasks are theirs to tick off. You can read them here.",
  more: "Showing the newest 1,500. Search by name to find an older one.",
} as const;

/** The list query for a scope (status: every task, newest activity first). */
export function scopeQuery(scope: TaskScope): Record<string, string> {
  return scope === "own" ? { scope: "personal", status: "all" } : { scope: "assigned", status: "all" };
}

export interface OwnRow {
  id: number;
  title: string;
  memberId: number | null;
  who: string;
  done: boolean;
  /** Local ms of the due moment (`due`, tasks §5: new clients read `due`, never `due_at`); null = no due date. */
  dueAt: number | null;
  /** The task has a due date but no time ("any time that day"). */
  anyTime: boolean;
}

/** tasks §5 `due`: the day as picked, `time` null = any time that day. */
export type DueJson = { date: string; time: string | null } | null;

type OwnJson = TeamTaskJson & { visibility?: string; created_by_member_id?: number | null; deleted?: boolean; removed?: boolean; due?: DueJson };

/** `due: {date, time}` → local ms (time null = the end of that day, "any time"). Falls back to `due_at` only when `due` is absent (an old server). */
export function dueMs(t: { due?: DueJson; due_at?: string | null }): { at: number | null; anyTime: boolean } {
  if (t.due && typeof t.due.date === "string") {
    const [y, m, d] = t.due.date.split("-").map(Number);
    if (!y || !m || !d) return { at: null, anyTime: false };
    if (!t.due.time) return { at: new Date(y, m - 1, d, 23, 59).getTime(), anyTime: true };
    const [hh, mm] = t.due.time.split(":").map(Number);
    return { at: new Date(y, m - 1, d, hh || 0, mm || 0).getTime(), anyTime: false };
  }
  if (t.due === undefined && t.due_at) {
    const at = Date.parse(t.due_at);
    return { at: Number.isNaN(at) ? null : at, anyTime: false };
  }
  return { at: null, anyTime: false };
}

/**
 * The rows: personal tasks with `visibility = owner_can_read` only (a row with no visibility, a private one, an
 * assigned one from a server that ignores `scope`, a deleted or removed one is left out), so nothing private can show
 * even if a server sends it. Whose: `created_by_member_id` (TaskJSON), else the old `member_id` / `member`.
 */
export function ownRows(list: readonly TeamTaskJson[]): OwnRow[] {
  return (list as readonly OwnJson[])
    .filter((t) => t.kind === "personal" && t.visibility === "owner_can_read" && !t.deleted && !t.removed)
    .map((t) => {
      const due = dueMs(t);
      return {
        id: t.id,
        title: t.title,
        memberId: t.created_by_member_id ?? t.member_id ?? t.member ?? null,
        who: t.member_name ?? "",
        done: (t.status as string) === "done" || t.status === "approved",
        dueAt: due.at,
        anyTime: due.anyTime,
      };
    });
}
