/**
 * The pure parts of the one task API's client (tasksV2.ts, teamTasks.ts): the list walk, the day-board answer, the
 * 404 fallback, the undo stamp and the by-id tasks kept beside the list. Type imports only apart from isMissingRoute,
 * so `node --test` runs them with a stubbed request (tests/v17-tasks-api.test.ts).
 */
import { isMissingRoute } from "./taskCreateBody.ts";
import type { TeamTaskJson } from "./teamTasks.ts";

/** One page of GET /api/tasks/. */
export interface PageJson {
  results?: TeamTaskJson[];
  next_cursor?: string | null;
  server_time?: string;
  truncated?: boolean;
}

/** GET /api/tasks/?view=day: the whole board in one answer (no cursor). */
export interface DayBoardAnswer {
  /** Today, Next, then Done (the server's order). Each task carries `board`. */
  tasks: TeamTaskJson[];
  /** True when a cap (500 open, 100 done today) left tiles out (tasks C34/C35, DECISIONS L71/L72). */
  truncated: boolean;
  serverTime: string | null;
}

/** One page's request: the query goes to GET /api/tasks/. */
export type PageRequest = (query: Record<string, string>) => Promise<PageJson>;

/** The most pages one full list walks (300 each = 30 000 tasks), so a runaway cursor can't loop. */
export const MAX_PAGES = 100;

/**
 * Mark `my_undo` with the PC time the answer arrived. A REST answer counts down from `seconds_left` (tasks §5), which
 * is the server's clock at serialisation, so the PC's own clock never decides how long an undo has left.
 */
export function stampUndo(t: TeamTaskJson, at: number): TeamTaskJson {
  return t.my_undo ? { ...t, my_undo: { ...t.my_undo, seen_at: at } } : t;
}

/**
 * Every assigned task, any status, newest activity first, 300 a page, following `next_cursor`. A 200 without
 * `results` is not the task API: it throws a 404 so the caller falls back. A cursor that repeats ends the walk.
 */
export async function walkAssigned(request: PageRequest, now: () => number = Date.now, maxPages: number = MAX_PAGES): Promise<TeamTaskJson[]> {
  return (await walkPages(request, { scope: "assigned", status: "all", order: "updated", limit: "300" }, now, maxPages)).tasks;
}

/**
 * Every page of one GET /api/tasks/ query, following `next_cursor`. `more` = the walk stopped at `maxPages` with a
 * cursor still to go (the list shown is cut: say so). A 200 without `results` throws a 404 (not the task API).
 */
export async function walkPages(request: PageRequest, base: Record<string, string>, now: () => number = Date.now, maxPages: number = MAX_PAGES): Promise<{ tasks: TeamTaskJson[]; more: boolean }> {
  const out: TeamTaskJson[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < maxPages; page += 1) {
    const query: Record<string, string> = { ...base };
    if (cursor) query.cursor = cursor;
    const body: PageJson = await request(query);
    if (!body || !Array.isArray(body.results)) throw Object.assign(new Error("not the task API"), { status: 404 });
    const at = now();
    out.push(...body.results.map((t) => stampUndo(t, at)));
    const next: string | null = body.next_cursor ?? null;
    if (!next || next === cursor) return { tasks: out, more: false };
    cursor = next;
  }
  return { tasks: out, more: cursor !== null };
}

/** The day board's answer, or null = this backend has no day board (no results, or tasks that carry no `board`). */
export function parseDayBoard(body: PageJson | null | undefined, now: number): DayBoardAnswer | null {
  const results = Array.isArray(body?.results) ? body.results : null;
  if (!results || !body) return null;
  if (results.length > 0 && results.every((t) => !t.board)) return null;
  return { tasks: results.map((t) => stampUndo(t, now)), truncated: body.truncated === true, serverTime: body.server_time ?? null };
}

/** The day board request: 404 = no day board here. */
export async function loadDay(request: PageRequest, now: () => number = Date.now): Promise<DayBoardAnswer | null> {
  try {
    return parseDayBoard(await request({ view: "day", scope: "assigned" }), now());
  } catch (err) {
    if (isMissingRoute(err)) return null;
    throw err;
  }
}

/** The one list first; a backend older than v1.7 (404) answers from the v1.4 list. */
export async function listWithFallback(primary: () => Promise<TeamTaskJson[]>, legacy: () => Promise<TeamTaskJson[]>): Promise<TeamTaskJson[]> {
  try {
    return await primary();
  } catch (err) {
    if (!isMissingRoute(err)) throw err;
    return legacy();
  }
}

// ---- Tasks opened by id (L73(3)) -----------------------------------------------------------------------------

/**
 * What an opened-by-id task may be: the owner reads a personal task of a member only on the server's `owner_can_read`
 * switch, and it is not the owner's to act on, so it never enters the owner's lists or the panel (null).
 */
export function acceptFetched(one: TeamTaskJson | null | undefined): TeamTaskJson | null {
  if (!one || one.kind === "personal") return null;
  return one;
}

/**
 * After a list load: drop the held by-id tasks the list now holds, and ask again for the rest, so a task that was
 * deleted, turned personal or closed to the owner leaves with the next load. A failed ask keeps the old copy.
 */
export async function refreshFetched(held: Map<number, TeamTaskJson>, listed: readonly TeamTaskJson[], ask: (id: number) => Promise<TeamTaskJson>): Promise<void> {
  const inList = new Set(listed.map((t) => t.id));
  await Promise.all(
    [...held.keys()].map(async (id) => {
      if (inList.has(id)) {
        held.delete(id);
        return;
      }
      try {
        const one = acceptFetched(await ask(id));
        if (one) held.set(id, one);
        else held.delete(id);
      } catch (err) {
        const status = (err as { status?: unknown } | null)?.status;
        const kind = (err as { kind?: unknown } | null)?.kind;
        if (status === 404 || status === 403 || kind === "not_found" || kind === "forbidden") held.delete(id);
      }
    }),
  );
}
