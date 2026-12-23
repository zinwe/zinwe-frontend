import { authedRequest } from "./http";
import { loadDay, stampUndo, walkAssigned, walkPages, type DayBoardAnswer, type PageJson } from "./tasksV2Model";
import type { TaskBoardJson, TeamTaskJson } from "./teamTasks";

export type { DayBoardAnswer } from "./tasksV2Model";

/**
 * The one task API, owner side (tasks contract §7, backend z_devices/views_tasks.py): the Day board, placing a tile,
 * undo, one task by id, and a task's files. Every call here is on `/api/tasks/`; a backend older than v1.7 answers 404
 * and the callers fall back (the list to the v1.4 route, the Day board to a board worked out here). The pure parts
 * (the walk, the board's answer, the fallback) are in tasksV2Model.ts.
 */

/**
 * Every task the owner sent, any status, newest activity first: GET /api/tasks/?scope=assigned&status=all, 300 at a
 * time, following `next_cursor`. Throws a 404 ApiError on a backend older than v1.7 (the caller uses the v1.4 list).
 */
export function listAssignedTasks(signal?: AbortSignal): Promise<TeamTaskJson[]> {
  return walkAssigned((query) => authedRequest<PageJson>("/api/tasks/", { query, signal }));
}

/** GET /api/tasks/<id>/: one task (a task the list doesn't hold yet, L73(3)). */
export function getTaskById(id: number, signal?: AbortSignal): Promise<TeamTaskJson> {
  return authedRequest<TeamTaskJson>(`/api/tasks/${id}/`, { signal });
}

/**
 * GET /api/tasks/?view=day for the owner (assigned tasks only, L71). `null` = this backend has no day board (404, or an
 * answer whose tasks carry no `board`): the page then works the lanes out itself.
 */
export function loadDayBoard(signal?: AbortSignal): Promise<DayBoardAnswer | null> {
  return loadDay((query) => authedRequest<PageJson>("/api/tasks/", { query, signal }));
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
export async function placeTask(id: number, lane: PlaceLane, afterId: number | null): Promise<PlaceAnswer> {
  const answer = await authedRequest<PlaceAnswer>(`/api/tasks/${id}/place/`, { method: "PUT", body: { lane, after_id: afterId } });
  return answer.task ? { ...answer, task: stampUndo(answer.task, Date.now()) } : answer;
}

/** POST /api/tasks/<id>/action/ {action: "undo"}: take back the owner's last undoable action (approve, cancel...). */
export function undoTaskAction(id: number, activityId?: number | null): Promise<TeamTaskJson> {
  return authedRequest<TeamTaskJson>(`/api/tasks/${id}/action/`, {
    method: "POST",
    body: activityId != null ? { action: "undo", undo_of: activityId } : { action: "undo" },
  });
}

/**
 * POST /api/tasks/<id>/attachments/ {file_id}: attach a file this browser registered (POST /api/chat/files/).
 * v1.8 (§3.8): `ref` = a Drive file picked "From Drive", sent as {file_ref} (the server makes a copy row).
 */
export function attachTaskFile(id: number, fileId: string, ref = false): Promise<TeamTaskJson> {
  return authedRequest<TeamTaskJson>(`/api/tasks/${id}/attachments/`, { method: "POST", body: ref ? { file_ref: fileId } : { file_id: fileId } });
}

/** DELETE /api/tasks/<id>/attachments/<file_id>/: the file leaves the task and stops being shared. */
export function detachTaskFile(id: number, fileId: string): Promise<TeamTaskJson> {
  return authedRequest<TeamTaskJson>(`/api/tasks/${id}/attachments/${encodeURIComponent(fileId)}/`, { method: "DELETE" });
}

/**
 * L83 (5): GET /api/tasks/?scope=personal&status=all for the owner: the team's own tasks the owner may read
 * (`owner_can_read` only, D3; served since v1.7). Every page (300 each, `next_cursor`), up to OWN_PAGES; `more` = the
 * list was cut there.
 */
export const OWN_PAGES = 5;

export async function listOwnTasks(signal?: AbortSignal): Promise<{ tasks: TeamTaskJson[]; more: boolean }> {
  return walkPages((query) => authedRequest<PageJson>("/api/tasks/", { query, signal }), { scope: "personal", status: "all", limit: "300" }, Date.now, OWN_PAGES);
}
