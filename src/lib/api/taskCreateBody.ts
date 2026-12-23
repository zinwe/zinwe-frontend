/**
 * TASK-04: the one add-task sheet sends one call, POST /api/tasks/ (contract tasks.md §6.5, C31-C33).
 * Pure (type imports only) so `node --test` can load it. The screens keep their own `TeamTaskCreate` input; this turns
 * it into the v2 body: `who`, `due {date, time}`, `checklist`, `source`, `client_id`, `created_via`.
 */
import type { TeamTaskCreate, TeamTaskPatch } from "./teamTasks";

/** Where a task was made from (Make task on a chat line). `label` is for the sheet's source card only, never sent. */
export interface TaskSource {
  kind: "chat_line" | "admin_line" | "page" | "voice" | "share";
  id?: number;
  url?: string;
}

export interface TaskCreateBodyV2 {
  title: string;
  who: { member_ids: number[]; group_id: number | null; me: false };
  note: string;
  due: { date: string; time: string | null } | null;
  priority: "normal" | "high";
  checklist: Array<{ title: string; owner_id?: number }>;
  mode?: "all" | "any";
  in_order: boolean;
  repeat: string;
  post_in_group: boolean;
  source?: TaskSource;
  created_via: string;
  client_id?: string;
  attachment_ids?: string[];
  /** v1.8 (§3.8): Drive files picked "From Drive" (the server makes a copy row for each). */
  attachment_refs?: string[];
}

/** A task holds up to 20 files (tasks §6.6). */
export const MAX_TASK_FILES = 20;

const pad = (n: number) => String(n).padStart(2, "0");

/** The due day as the user sees it: "YYYY-MM-DD" and "HH:MM" (null = any time that day, the form's 11:59 PM). */
export function dueParts(iso: string | null): { date: string; time: string | null } | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const any = d.getHours() === 23 && d.getMinutes() === 59;
  return { date, time: any ? null : `${pad(d.getHours())}:${pad(d.getMinutes())}` };
}

/** A retry-safe id: 8-64 of [A-Za-z0-9_-] (tasks §6.5). One per opened sheet, so a double tap or a retry makes one task. */
export function newClientId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

export function buildTaskCreateBody(input: TeamTaskCreate): TaskCreateBodyV2 {
  const checklist = input.steps
    .map((s) => ({ title: s.title.trim(), ...(s.owner_id != null ? { owner_id: s.owner_id } : {}) }))
    .filter((s) => s.title)
    .slice(0, 50);
  // A group task names the group; the members are then the group's people, so only the extra ones travel as ids.
  const body: TaskCreateBodyV2 = {
    title: input.title.trim(),
    who: { member_ids: input.member_ids, group_id: input.group_id ?? null, me: false },
    note: input.note,
    due: input.due !== undefined ? input.due : dueParts(input.due_at),
    priority: input.priority,
    checklist,
    in_order: input.in_order,
    repeat: input.repeat,
    post_in_group: input.post_in_group ?? false,
    created_via: input.created_via ?? "dashboard",
  };
  if (input.member_ids.length > 1 || input.group_id != null) body.mode = input.mode;
  if (input.source) body.source = { kind: input.source.kind, ...(input.source.id != null ? { id: input.source.id } : {}), ...(input.source.url ? { url: input.source.url } : {}) };
  if (input.client_id) body.client_id = input.client_id;
  if (input.attachment_ids?.length) body.attachment_ids = input.attachment_ids.slice(0, MAX_TASK_FILES);
  // Both lists share the 20 (L38): Drive picks fill what is left after the uploaded files.
  const left = MAX_TASK_FILES - (body.attachment_ids?.length ?? 0);
  if (input.attachment_refs?.length && left > 0) body.attachment_refs = input.attachment_refs.slice(0, left);
  return body;
}

/** A backend older than v1.7 has no /api/tasks/ route: it answers 404, and the task goes to the v1.4 call instead. */
export function isMissingRoute(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { status?: unknown }).status === 404;
}

/**
 * PATCH /api/tasks/<id>/ body (tasks §6.4: title ≤ 200, checklist ≤ 50, `due {date, time}`). A step sent back with its
 * `id` keeps its tick; empty titles are dropped. Only the fields the patch names are sent.
 */
export function buildTaskPatchBody(p: TeamTaskPatch): Record<string, unknown> {
  const b: Record<string, unknown> = {};
  if (p.title !== undefined) b.title = p.title.trim();
  if (p.note !== undefined) b.note = p.note;
  if (p.due_at !== undefined) b.due = dueParts(p.due_at);
  if (p.priority !== undefined) b.priority = p.priority;
  if (p.repeat !== undefined) b.repeat = p.repeat;
  if (p.in_order !== undefined) b.in_order = p.in_order;
  if (p.mode !== undefined) b.mode = p.mode;
  if (p.steps !== undefined) {
    b.checklist = p.steps
      .map((s) => ({ ...(s.id != null ? { id: s.id } : {}), title: s.title.trim(), ...(s.owner_id != null ? { owner_id: s.owner_id } : {}) }))
      .filter((s) => s.title)
      .slice(0, 50);
  }
  return b;
}
