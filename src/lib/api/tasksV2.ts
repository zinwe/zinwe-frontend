import { authedRequest } from "./http";
import { isMissingRoute } from "./taskCreateBody";
import type { TaskBoardJson, TeamTaskJson } from "./teamTasks";

/**
 * The one task API, owner side (tasks contract §7, backend z_devices/views_tasks.py): the Day board, placing a tile,
 * undo, one task by id, and a task's files. Every call here is on `/api/tasks/`; a backend older than v1.7 answers 404
 * and the callers fall back (the list to the v1.4 route, the Day board to a board worked out here).
 */

/** GET /api/tasks/?view=day: the whole board in one answer (no cursor). */
export interface DayBoardAnswer {
  /** Today, Next, then Done (the server's order). Each task carries `board`. */
  tasks: TeamTaskJson[];
  /** True when a cap (500 open, 100 done today) left tiles out (tasks C34/C35, DECISIONS L71/L72). */
  truncated: boolean;
  serverTime: string | null;
}

interface PageJson {
  results?: TeamTaskJson[];
  next_cursor?: string | null;
  server_time?: string;
  truncated?: boolean;
}

/** The most pages one full list walks (300 each), so a runaway cursor can't loop. */
const MAX_PAGES = 20;

/**
 * Every task the owner sent, any status, newest activity first: GET /api/tasks/?scope=assigned&status=all, 300 at a
 * time, following `next_cursor`. Throws a 404 ApiError on a backend older than v1.7 (the caller uses the v1.4 list).
 */
export async function listAssignedTasks(signal?: AbortSignal): Promise<TeamTaskJson[]> {
  const out: TeamTaskJson[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const query: Record<string, string> = { scope: "assigned", status: "all", order: "updated", limit: "300" };
    if (cursor) query.cursor = cursor;
    const body: PageJson = await authedRequest<PageJson>("/api/tasks/", { query, signal });
    // A backend that doesn't know /api/tasks/ may still answer something else with 200: not a task list.
    if (!body || !Array.isArray(body.results)) throw Object.assign(new Error("not the task API"), { status: 404 });
    out.push(...body.results);
    cursor = body.next_cursor ?? null;
    if (!cursor) break;
  }
  return out;
}

/** GET /api/tasks/<id>/: one task (a task the list doesn't hold yet, L73(3)). */
export function getTaskById(id: number, signal?: AbortSignal): Promise<TeamTaskJson> {
  return authedRequest<TeamTaskJson>(`/api/tasks/${id}/`, { signal });
}

/**
 * GET /api/tasks/?view=day for the owner (assigned tasks only, L71). `null` = this backend has no day board (404, or an
 * answer whose tasks carry no `board`): the page then works the lanes out itself.
 */
export async function loadDayBoard(signal?: AbortSignal): Promise<DayBoardAnswer | null> {
  try {
    const body = await authedRequest<PageJson>("/api/tasks/", { query: { view: "day", scope: "assigned" }, signal });
    const tasks = Array.isArray(body?.results) ? body.results : null;
    if (!tasks) return null;
    if (tasks.length > 0 && tasks.every((t) => !t.board)) return null;
    return { tasks, truncated: body.truncated === true, serverTime: body.server_time ?? null };
  } catch (err) {
    if (isMissingRoute(err)) return null;
    throw err;
  }
}

export type PlaceLane = "today" | "next" | "done";

export interface PlaceAnswer {
  task_id: number;
  board: TaskBoardJson;
  updated_at: string | null;
  /** Present when the move ran an action (approve, undo, reopen): the task as it is now. */
  task?: TeamTaskJson;
}

/**
 * PUT /api/tasks/<id>/place/ (tasks §6.3). today / next = this viewer's plan for today, the due date never changes;
 * `afterId` = the tile it goes under (null = first). done = approve (with its 5 minute undo); out of done = undo, or
 * reopen after the window. 403 for a personal task, 409 with the server's words when the move can't be made.
 */
export function placeTask(id: number, lane: PlaceLane, afterId: number | null): Promise<PlaceAnswer> {
  return authedRequest<PlaceAnswer>(`/api/tasks/${id}/place/`, { method: "PUT", body: { lane, after_id: afterId } });
}

/** POST /api/tasks/<id>/action/ {action: "undo"}: take back the owner's last undoable action (approve, cancel...). */
export function undoTaskAction(id: number, activityId?: number | null): Promise<TeamTaskJson> {
  return authedRequest<TeamTaskJson>(`/api/tasks/${id}/action/`, {
    method: "POST",
    body: activityId != null ? { action: "undo", undo_of: activityId } : { action: "undo" },
  });
}

/** POST /api/tasks/<id>/attachments/ {file_id}: attach a file this browser registered (POST /api/chat/files/). */
export function attachTaskFile(id: number, fileId: string): Promise<TeamTaskJson> {
  return authedRequest<TeamTaskJson>(`/api/tasks/${id}/attachments/`, { method: "POST", body: { file_id: fileId } });
}

/** DELETE /api/tasks/<id>/attachments/<file_id>/: the file leaves the task and stops being shared. */
export function detachTaskFile(id: number, fileId: string): Promise<TeamTaskJson> {
  return authedRequest<TeamTaskJson>(`/api/tasks/${id}/attachments/${encodeURIComponent(fileId)}/`, { method: "DELETE" });
}
