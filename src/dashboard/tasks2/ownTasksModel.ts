/**
 * L83 (5) / L81 (1): the Tasks page scope select, "Tasks you sent" (default, `scope=assigned`) or "Their own tasks"
 * (`scope=personal`: the owner sees only personal tasks with `visibility = owner_can_read`, D3; private ones never).
 * Pure (node tests): the select's words, the query, and the read-only rows. The owner can't act on these tasks.
 *
 * Needs a tasks C row (proposed in the lane report, written by the lead) that fixes the owner `scope=personal` answer.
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
  dueAt: string | null;
}

/**
 * The rows: personal tasks the owner may read, newest first. An assigned task in the answer (a server that ignores
 * `scope`) or a private one is left out, so nothing private can show even if a server sends it.
 */
export function ownRows(list: readonly TeamTaskJson[]): OwnRow[] {
  return list
    .filter((t) => t.kind === "personal" && (t as { visibility?: string }).visibility !== "private" && !(t as { deleted?: boolean }).deleted && !(t as { removed?: boolean }).removed)
    .map((t) => ({
      id: t.id,
      title: t.title,
      memberId: t.member_id ?? t.member ?? null,
      who: t.member_name ?? "",
      done: (t.status as string) === "done" || t.status === "approved",
      dueAt: t.due_at ?? null,
    }));
}
