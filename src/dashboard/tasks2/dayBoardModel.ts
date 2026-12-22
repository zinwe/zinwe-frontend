/**
 * TASK-05 (F4): the owner's Day board, pure parts (tasks contract §6.3, C34/C35, DECISIONS L71/L72).
 *
 * Three lanes, Today · Next · Done. Inside Today and Next the tiles without a placement come first (the server's
 * order, newest first), then the placed tiles by `rank` (a string, compared by code point: never locale order, tasks
 * §9.4 T1). Done keeps the server's order (latest done first). A move changes the viewer's plan only, never the due
 * date. Dragging to Done is Approve; dragging out of it is undo inside its window, else reopen.
 * No imports from React or the engine's runtime: the unit tests run it under plain Node.
 */
import type { TaskBoardJson, TeamTaskJson } from "../../lib/api/teamTasks.ts";
import { TOPIC_TASKS } from "../live/topics.ts";

export type DayLane = "today" | "next" | "done";

export const DAY_LANES: ReadonlyArray<{ key: DayLane; label: string; hint: string; dot: string; none: string }> = [
  { key: "today", label: "Today", hint: "Due today or needs you", dot: "#141210", none: "Nothing planned for today." },
  { key: "next", label: "Next", hint: "Everything else that is open", dot: "#A3A3A3", none: "Nothing waiting after today." },
  { key: "done", label: "Done", hint: "Approved today", dot: "#17663F", none: "Nothing done yet today. Drop a task here to approve it." },
];

/** A move in flight: the tile shows where it is going before the server's answer comes back. */
export interface PendingMove {
  id: number;
  lane: DayLane;
  /** The tile it goes under (null = first). */
  afterId: number | null;
}

/** The viewer's lane for a tile; a task the server sent without `board` (older backend) is worked out by the caller. */
export function boardOf(t: TeamTaskJson): TaskBoardJson {
  return t.board ?? { lane: "next", rank: null, placed: false };
}

const byRank = (a: TeamTaskJson, b: TeamTaskJson): number => {
  const ra = boardOf(a).rank ?? "";
  const rb = boardOf(b).rank ?? "";
  // Code-point order, like the server's Python string sort (never localeCompare).
  return ra < rb ? -1 : ra > rb ? 1 : a.id - b.id;
};

/** Where `pending` lands among a lane's placed tiles: after `afterId` when that tile is placed there, else first. */
function insertPlaced(list: TeamTaskJson[], moved: TeamTaskJson, afterId: number | null): TeamTaskJson[] {
  const rest = list.filter((t) => t.id !== moved.id);
  const firstPlaced = rest.findIndex((t) => boardOf(t).placed);
  const at = afterId == null ? -1 : rest.findIndex((t) => t.id === afterId);
  if (at >= 0 && boardOf(rest[at]).placed) return [...rest.slice(0, at + 1), moved, ...rest.slice(at + 1)];
  // First among the placed: after every tile without a placement.
  const from = firstPlaced < 0 ? rest.length : firstPlaced;
  return [...rest.slice(0, from), moved, ...rest.slice(from)];
}

/** The three lanes' tiles in display order. `tasks` is the server's list (or the local fallback's). */
export function layoutDay(tasks: readonly TeamTaskJson[], pending: PendingMove | null = null): Record<DayLane, TeamTaskJson[]> {
  const lanes: Record<DayLane, TeamTaskJson[]> = { today: [], next: [], done: [] };
  const moved = pending ? tasks.find((t) => t.id === pending.id) : undefined;
  for (const t of tasks) {
    if (moved && t.id === moved.id) continue;
    lanes[boardOf(t).lane].push(t);
  }
  for (const key of ["today", "next"] as const) {
    const loose = lanes[key].filter((t) => !boardOf(t).placed);
    const placed = lanes[key].filter((t) => boardOf(t).placed).sort(byRank);
    lanes[key] = [...loose, ...placed];
  }
  if (moved && pending) {
    if (pending.lane === "done") lanes.done = [moved, ...lanes.done];
    else lanes[pending.lane] = insertPlaced(lanes[pending.lane], moved, pending.afterId);
  }
  return lanes;
}

/** The server's answer to a move, applied to the held list: the board (with its rank), and the task when an action ran. */
export function applyPlaced(tasks: readonly TeamTaskJson[], id: number, board: TaskBoardJson, task?: TeamTaskJson): TeamTaskJson[] {
  return tasks.map((t) => (t.id === id ? { ...(task ?? t), board } : t));
}

/** Which tile a drop lands under: dropping on a tile's upper half puts it before that tile, the lower half after it. */
export function afterIdFor(laneIds: readonly number[], movedId: number, overId: number | null, upperHalf: boolean): number | null {
  const ids = laneIds.filter((i) => i !== movedId);
  if (overId == null) return null;
  const at = ids.indexOf(overId);
  if (at < 0) return null;
  return upperHalf ? (at === 0 ? null : ids[at - 1]) : ids[at];
}

/**
 * Seconds left on the owner's undo. A REST answer counts down from `seconds_left` (the server's clock when it
 * answered) by the time since it arrived here (`seen_at`), so a PC with a wrong clock still shows the right time
 * (tasks §5). Without them (an older answer) it falls back to `until` against the PC clock.
 */
export function undoSecondsLeft(t: Pick<TeamTaskJson, "my_undo">, now: number): number {
  const u = t.my_undo;
  if (!u) return 0;
  if (typeof u.seconds_left === "number" && Number.isFinite(u.seconds_left) && typeof u.seen_at === "number") {
    return Math.max(0, Math.ceil(u.seconds_left - (now - u.seen_at) / 1000));
  }
  const until = u.until ? Date.parse(u.until) : NaN;
  if (!Number.isFinite(until)) return 0;
  return Math.max(0, Math.ceil((until - now) / 1000));
}

/** "4:32" for the Undo chip. */
export function undoClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * The caps the board's "left out" line names. They are the server's (tasks C34/C35, backend DAY_BOARD_MAX /
 * DAY_BOARD_DONE_MAX; tests/v17-day-files.test.ts pins them to the contract): change both together.
 */
export const BOARD_OPEN_CAP = 500;
export const BOARD_DONE_CAP = 100;

/** The "left out" line under a board the server cut short (`truncated`, tasks C34/C35). */
export const MORE_LINE = `More tasks are not shown here: the board holds the newest ${BOARD_OPEN_CAP} open and the latest ${BOARD_DONE_CAP} done today. Use List to see every task.`;

/** "25 tasks on your day. ..." The phone has no drag: it says to use the Move button. */
export function dayHint(n: number, phone = false): string {
  const count = `${n} ${n === 1 ? "task" : "tasks"} on your day.`;
  // Board words (DashTasks / DashPhoneTasks hint, int17 review 11): "tile", not "task", after the count. The phone keeps
  // only the Move button (no drag on a phone, F4/F5 review 7), so its hint drops the drag clause.
  const how = phone ? "Use a tile’s Move button to plan it." : "Drag a tile to plan it, or use its Move button.";
  return `${count} ${how} Done approves it. Moving a tile never changes its due date.`;
}

/**
 * Where a drop on a lane's empty area, or a Move-menu choice, puts the tile: at the END of the lane, i.e. after the
 * last placed tile (null when the lane has none, which the server reads as first). Done takes no position.
 */
export function endAfterId(lane: DayLane, laneTasks: readonly TeamTaskJson[], movedId: number): number | null {
  if (lane === "done") return null;
  const placed = laneTasks.filter((t) => t.id !== movedId && boardOf(t).placed);
  return placed.length ? placed[placed.length - 1].id : null;
}

/** What a failed move says: the server's own words, else one plain line. */
export function moveFailure(err: unknown): string {
  const msg = err instanceof Error ? err.message : "";
  return msg || "Couldn’t move that task. Try again.";
}

// ---- Fallback for a backend without the day board (older than v1.7) -------------------------------------------

/** What the fallback needs of a task: a TTask has all of it. */
export interface LaneInput {
  status: string;
  dueAt: number | null;
  approvedAt: number | null;
  cancelledAt: number | null;
  updatedAt: number;
}

const startOfDay = (ms: number): number => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/**
 * The computed lane (tasks §6.3, owner column) for a backend that sends no `board`: Done = approved or cancelled
 * today; Today = due today or earlier, or needs you (review / help / can't do it); Next = every other open task.
 * `null` = closed before today: not on today's board.
 */
export function computedLane(t: LaneInput, now: number): DayLane | null {
  const start = startOfDay(now);
  if (t.status === "approved" || t.status === "cancelled") {
    const at = (t.status === "approved" ? t.approvedAt : t.cancelledAt) ?? t.updatedAt;
    return at >= start ? "done" : null;
  }
  if (t.status === "review" || t.status === "help" || t.status === "cantdo") return "today";
  return t.dueAt != null && t.dueAt < start + 86_400_000 ? "today" : "next";
}

/**
 * The live topics the Day board reloads on (int17 review 6): the same `tasks` topic as the task list (useTeamTasks),
 * so `task.placed` (this owner's other session), `task.upsert` and `task.removed` reach the board at once; the 15 s
 * poll stays as the safety net (stretched while live is healthy, like the list).
 */
export const DAY_BOARD_TOPICS: readonly string[] = [TOPIC_TASKS];
