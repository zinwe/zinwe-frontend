import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type ReactElement } from "react";
import { errorMessage, loadDayBoard, placeTask, type DayBoardAnswer, type TeamTaskJson } from "../../lib/api";
import { EmptyBlock, ErrorBlock, Sk } from "../ui/States";
import { useResource } from "../useResource";
import {
  afterIdFor,
  applyPlaced,
  boardOf,
  computedLane,
  DAY_BOARD_TOPICS,
  dayHint,
  endAfterId,
  DAY_LANES,
  layoutDay,
  MORE_LINE,
  moveFailure,
  type DayLane,
  type PendingMove,
} from "./dayBoardModel";
import { dayWords, dueOf, happen, monoNow, toTask, undoLabel, undoOf, undoSecondsShared, type TTask } from "./engine";
import { Avs, type OpenOpts, type Say } from "./parts";
import { FileCount } from "./TaskCard";
import { TEAM_TASKS_CHANGED, teamTasksChanged, type TeamTasks } from "./useTeamTasks";

/** How often the board asks again while it is on screen (a teammate's tap moves a tile). */
export const DAY_BOARD_POLL_MS = 15_000;

/** The PC clock, read outside render (the countdown ticks and the move handler). */
const wallClock = (): number => Date.now();

const GRIP = "M9 5h.01M9 12h.01M9 19h.01M15 5h.01M15 12h.01M15 19h.01";
const MOVE = "M7 8 3 12l4 4M17 8l4 4-4 4M3 12h18";

function Glyph({ d, size = 14, sw = 2 }: { d: string; size?: number; sw?: number }): ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

/** The short due word on a tile: "5:30 PM" today, "Tomorrow", the day, or "1 day late". Done tiles show none. */
function whenOf(t: TTask, now: number): { text: string; kind: "" | "today" | "over" } {
  const due = dueOf(t, now);
  if (due.d === null) return { text: "", kind: "" };
  if (due.late) return { text: due.short, kind: "over" };
  if (due.d === 0) return { text: due.time ? due.time.replace(":00", "") : "Today", kind: "today" };
  if (due.d === 1) return { text: "Tomorrow", kind: "" };
  return { text: dayWords(due.d, now).label, kind: "" };
}

interface Tile {
  raw: TeamTaskJson;
  task: TTask;
  lane: DayLane;
}

/**
 * The Day board (TASK-05, board DashTasks "Day" and DashPhoneTasks): Today · Next · Done as lanes of tiles. Drag a
 * tile (or press its Move button) to plan it: Today ↔ Next only changes this owner's plan, never the due date;
 * dropping on Done approves it ("Approved", Undo for 5 minutes); dragging out of Done undoes it, or reopens it once the
 * window has passed. 20+ tiles fit: a tile is one 50 px row. The owner's board holds assigned tasks only. A server
 * that cut the board short (`truncated`) says so under the lanes. A backend without the day board (older than v1.7)
 * gets the same board worked out here from the task list, with the plan kept on this page only.
 * Phone: List / Day switch above, and the three lanes become tabs.
 */
export function DayBoard({ team, onOpen, say, phone, match }: { team: TeamTasks; onOpen: (id: number, opts?: OpenOpts) => void; say: Say; phone: boolean; match: (t: TTask) => boolean }): ReactElement {
  const { dir, now } = team;
  const load = useCallback((signal: AbortSignal): Promise<DayBoardAnswer | null> => loadDayBoard(signal), []);
  // int17 review 6: on the F2 live channel like useTeamTasks, so task.placed (the owner's other tab) and task.upsert
  // (a member finished) reload the board at once, not at the next poll.
  const res = useResource(load, { pollMs: DAY_BOARD_POLL_MS, live: DAY_BOARD_TOPICS });
  const { reload, setData } = res;
  useEffect(() => {
    window.addEventListener(TEAM_TASKS_CHANGED, reload);
    return () => window.removeEventListener(TEAM_TASKS_CHANGED, reload);
  }, [reload]);

  const [pending, setPending] = useState<PendingMove | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<DayLane | null>(null);
  const [menu, setMenu] = useState<number | null>(null);
  const [tab, setTab] = useState<DayLane>("today");
  /** Fallback only (no day board on the server): this page's own plan. */
  const [plan, setPlan] = useState<Record<number, { lane: DayLane; rank: string }>>({});
  const busy = useRef(false);

  // The countdown on a Done tile's Undo chip: the clock only runs while a chip is counting. L83 (4): the chip reads the
  // same shared undo deadline as the task list (engine `undoOf`, monotonic), so both always show the same time.
  const [tick, setTick] = useState(() => Date.now());
  const clock = Math.max(tick, now);
  const [, setMonoTick] = useState(0);

  const server = res.data;
  const fallback = server === null;
  const rawTasks: TeamTaskJson[] | undefined = useMemo(() => {
    if (server) return server.tasks;
    if (server === undefined) return undefined;
    const out: TeamTaskJson[] = [];
    for (const t of team.tasks ?? []) {
      const lane = computedLane(t, now);
      if (lane === null) continue;
      const set = plan[t.id];
      const own = set && lane !== "done" && set.lane !== "done" ? set : null;
      out.push({ ...t.raw, board: own ? { lane: own.lane, rank: own.rank, placed: true } : { lane, rank: null, placed: false } });
    }
    return out;
  }, [server, team.tasks, now, plan]);

  /** When the last Undo chip runs out, on the shared monotonic clock. 0 = none counting. */
  const undoUntil = useMemo(
    () => (rawTasks ?? []).reduce((m, r) => (boardOf(r).lane === "done" ? Math.max(m, undoOf(r)?.deadline ?? 0) : m), 0),
    [rawTasks],
  );
  useEffect(() => {
    if (undoUntil <= monoNow()) return;
    const refresh = () => {
      setTick(wallClock());
      setMonoTick((n) => n + 1);
    };
    const first = window.setTimeout(refresh, 0);
    const id = window.setInterval(() => {
      refresh();
      if (monoNow() >= undoUntil) window.clearInterval(id);
    }, 1000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
    };
  }, [undoUntil]);

  const tiles = useMemo(() => {
    const byId = new Map<number, Tile>();
    for (const raw of rawTasks ?? []) byId.set(raw.id, { raw, task: toTask(raw, dir, now), lane: boardOf(raw).lane });
    return byId;
  }, [rawTasks, dir, now]);
  const lanes = useMemo(() => layoutDay(rawTasks ?? [], pending), [rawTasks, pending]);

  const shown = (lane: DayLane): Tile[] =>
    lanes[lane].map((r) => tiles.get(r.id)).filter((x): x is Tile => !!x && match(x.task));
  const counts = { today: shown("today").length, next: shown("next").length, done: shown("done").length };
  const total = counts.today + counts.next + counts.done;

  const laneOf = (id: number): DayLane => {
    const hit = (["today", "next", "done"] as const).find((k) => lanes[k].some((r) => r.id === id));
    return hit ?? "next";
  };

  const undo = async (t: TTask) => {
    // One undo for every screen (v1.6 TASK-03 + v1.7 TASK-05): a refusal comes back as words ("Too late to undo…").
    const failed = await team.act.undo(t);
    say(failed ?? "Undone. It is back on your board.");
    reload();
  };

  const move = async (id: number, lane: DayLane, afterId: number | null) => {
    const tile = tiles.get(id);
    if (!tile || busy.current) return;
    const from = laneOf(id);
    setDrag(null);
    setOver(null);
    setMenu(null);
    if (from === lane && lane === "done") return;
    busy.current = true;
    const left = undoSecondsShared(tile.raw);
    setPending({ id, lane, afterId });
    try {
      if (fallback) {
        // No day board on this server: Done / out of Done are the task actions; the plan stays on this page.
        if (lane === "done") {
          await team.act.action(id, { action: "approve" });
          say("Approved");
        } else if (from === "done") {
          await team.act.action(id, tile.task.status === "cancelled" ? { action: "restore" } : { action: "reopen", note: "Please take another look." });
          say("Reopened. It is back with the team.");
        } else {
          const next = layoutDay(rawTasks ?? [], { id, lane, afterId })[lane];
          setPlan((p) => {
            const q = { ...p };
            next.forEach((r, i) => {
              q[r.id] = { lane, rank: String(i).padStart(6, "0") };
            });
            return q;
          });
          say(`Moved to ${lane === "today" ? "Today" : "Next"}. The due date stays ${dueOf(tile.task, now).text}.`);
        }
        return;
      }
      const answer = await placeTask(id, lane, afterId);
      if (server) setData({ ...server, tasks: applyPlaced(server.tasks, id, answer.board, answer.task) });
      if (lane === "done") {
        const settled = answer.task ? toTask(answer.task, dir, clock) : tile.task;
        say("Approved", () => void undo({ ...settled, raw: answer.task ?? tile.raw }), { day: true });
      } else if (from === "done") {
        say(left > 0 ? `Moved to ${lane === "today" ? "Today" : "Next"}. The approval is undone.` : `Reopened and moved to ${lane === "today" ? "Today" : "Next"}. It is back with the team.`);
      } else {
        say(`Moved to ${lane === "today" ? "Today" : "Next"}. The due date stays ${dueOf(tile.task, now).text}.`);
      }
      teamTasksChanged();
    } catch (err) {
      say(moveFailure(err));
      reload();
    } finally {
      busy.current = false;
      setPending(null);
    }
  };

  /** Close the Move menu; `refocus` hands the focus back to its Move button (keyboard use). */
  const closeMenu = (id: number, refocus: boolean) => {
    setMenu(null);
    if (refocus) window.requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-mv="${id}"]`)?.focus());
  };
  const menuKey = (e: KeyboardEvent<HTMLElement>, id: number) => {
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => {
      e.preventDefault();
      items[(i + items.length) % items.length]?.focus();
    };
    if (e.key === "ArrowDown") go(at + 1);
    else if (e.key === "ArrowUp") go(at < 0 ? items.length - 1 : at - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(items.length - 1);
    else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeMenu(id, true);
    } else if (e.key === "Tab") closeMenu(id, false);
  };
  // The Move menu takes the focus when it opens, so the arrow keys and Escape reach it.
  useEffect(() => {
    if (menu != null) document.querySelector<HTMLElement>(`[data-menu="${menu}"] [role="menuitem"]`)?.focus();
  }, [menu]);
  /** After a move from the menu: the focus goes to the tile where it landed (or its Move button when it is hidden). */
  const landOn = (id: number) =>
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => (document.querySelector<HTMLElement>(`[data-tile="${id}"] .t7-tile__b`) ?? document.querySelector<HTMLElement>(`[data-lane] button`))?.focus()));

  const dropOn = (e: DragEvent<HTMLElement>, lane: DayLane, overId: number | null) => {
    e.preventDefault();
    e.stopPropagation();
    const id = drag ?? Number.parseInt(e.dataTransfer.getData("text/plain"), 10);
    if (!Number.isFinite(id) || id <= 0) return;
    let upper = false;
    if (overId != null) {
      const box = e.currentTarget.getBoundingClientRect();
      upper = e.clientY < box.top + box.height / 2;
    }
    const ids = lanes[lane].map((r) => r.id);
    // A drop on the lane's empty area lands at the end of the lane; on a tile, above or below it.
    void move(id, lane, lane === "done" ? null : overId == null ? endAfterId(lane, lanes[lane], id) : afterIdFor(ids, id, overId, upper));
  };

  if (res.error && server === undefined) {
    return (
      <div className="z-card">
        <ErrorBlock message={errorMessage(res.error)} onRetry={reload} />
      </div>
    );
  }
  if (rawTasks === undefined) {
    return (
      <div className="t7-day" aria-busy="true">
        <span className="tv-sr" role="status">
          Loading the day board
        </span>
        {[0, 1, 2].map((i) => (
          <div key={i} className="t7-lane">
            <Sk w="60%" h={20} />
            <Sk h={50} />
            <Sk h={50} />
            <Sk h={50} />
          </div>
        ))}
      </div>
    );
  }
  if (rawTasks.length === 0) {
    return (
      <div className="z-card">
        <EmptyBlock icon="tasks" title="Nothing on your day">
          Open tasks and tasks approved today show here, in Today, Next and Done.
        </EmptyBlock>
      </div>
    );
  }

  /** Phone lane tabs: Left / Right / Home / End move between them (roving focus). */
  const tabKey = (e: KeyboardEvent<HTMLElement>) => {
    const keys = DAY_LANES.map((l) => l.key);
    const at = keys.indexOf(tab);
    const to = e.key === "ArrowRight" ? (at + 1) % keys.length : e.key === "ArrowLeft" ? (at + keys.length - 1) % keys.length : e.key === "Home" ? 0 : e.key === "End" ? keys.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    setTab(keys[to]);
    window.requestAnimationFrame(() => document.getElementById(`t7-tab-${keys[to]}`)?.focus());
  };

  const tile = (x: Tile, lane: DayLane): ReactElement => {
    const t = x.task;
    const h = happen(t, dir, now);
    const w = lane === "done" ? { text: "", kind: "" as const } : whenOf(t, now);
    const left = lane === "done" ? undoSecondsShared(x.raw) : 0;
    const others = DAY_LANES.filter((l) => l.key !== lane);
    const open = menu === t.id;
    return (
      <div
        key={t.id}
        className="t7-tile"
        data-tile={t.id}
        data-drag={drag === t.id ? "true" : "false"}
        data-tone={h.tone === "red" || h.tone === "needs" || h.tone === "ok" ? h.tone : "none"}
        draggable={!phone}
        onDragStart={(e) => {
          try {
            e.dataTransfer.setData("text/plain", String(t.id));
            e.dataTransfer.effectAllowed = "move";
          } catch {
            /* a browser that refuses dataTransfer here still drags: the state below has the id */
          }
          setDrag(t.id);
        }}
        onDragEnd={() => {
          setDrag(null);
          setOver(null);
        }}
        onDragOver={(e) => {
          if (drag == null) return;
          e.preventDefault();
          e.stopPropagation();
          if (over !== lane) setOver(lane);
        }}
        onDrop={(e) => dropOn(e, lane, t.id)}
      >
        <span className="t7-grip" aria-hidden="true">
          <Glyph d={GRIP} size={14} sw={2.6} />
        </span>
        <button type="button" className="t7-tile__b" aria-label={`${t.title}. ${h.short || h.text}`} onClick={() => onOpen(t.id)}>
          <b>{t.title}</b>
          <small data-tone={h.tone}>
            <em>{h.short || h.text}</em>
          </small>
        </button>
        {t.high ? <i className="t7-hi" title="High" /> : null}
        <FileCount t={t} />
        <Avs dir={dir} keys={t.people} max={2} />
        {w.text ? (
          <span className="t7-when" data-kind={w.kind}>
            {w.text}
          </span>
        ) : null}
        {left > 0 ? (
          <button type="button" className="t7-undo" aria-label={`Undo the approval of ${t.title}`} onClick={() => void undo(t)}>
            {undoLabel(left * 1000)}
          </button>
        ) : null}
        <button type="button" className="t7-mv" data-mv={t.id} aria-label={`Move ${t.title}`} aria-haspopup="menu" aria-expanded={open} onClick={() => (open ? closeMenu(t.id, true) : setMenu(t.id))}>
          <Glyph d={MOVE} size={15} />
        </button>
        {open ? (
          <>
            <button type="button" className="t7-scrim" tabIndex={-1} aria-label="Close menu" onClick={() => setMenu(null)} />
            <div className="tv-menu" role="menu" aria-label={`Move ${t.title}`} data-menu={t.id} onKeyDown={(e) => menuKey(e, t.id)}>
              <span className="tv-menu__h">Move to</span>
              {others.map((l) => (
                <button
                  key={l.key}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    void move(t.id, l.key, endAfterId(l.key, lanes[l.key], t.id));
                    landOn(t.id);
                  }}
                >
                  <span>
                    <b>{l.label}</b>
                    <small>{l.key === "done" ? "Approve it. You can undo for 5 minutes" : lane === "done" ? (left > 0 ? "Undo the approval" : "Reopen it") : "Your plan only. The due date stays"}</small>
                  </span>
                </button>
              ))}
            </div>
          </>
        ) : null}
      </div>
    );
  };

  return (
    <div className="t7-board">
      <p className="t7-dayhint">{dayHint(total, phone)}</p>
      {phone ? (
        <div className="t7-tabs" role="tablist" aria-label="Day lanes" onKeyDown={tabKey}>
          {DAY_LANES.map((l) => (
            <button
              key={l.key}
              type="button"
              role="tab"
              id={`t7-tab-${l.key}`}
              aria-controls="t7-lanes"
              aria-selected={tab === l.key}
              tabIndex={tab === l.key ? 0 : -1}
              onClick={() => setTab(l.key)}
            >
              {l.label} <small>{counts[l.key]}</small>
            </button>
          ))}
        </div>
      ) : null}
      <div className="t7-day" id="t7-lanes" {...(phone ? { role: "tabpanel", "aria-labelledby": `t7-tab-${tab}` } : {})}>
        {DAY_LANES.filter((l) => !phone || l.key === tab).map((l) => {
          const rows = shown(l.key);
          const target = over === l.key && drag != null && laneOf(drag) !== l.key;
          return (
            <section
              key={l.key}
              className="t7-lane"
              data-lane={l.key}
              data-over={target ? "true" : "false"}
              aria-label={l.label}
              onDragOver={(e) => {
                if (drag == null) return;
                e.preventDefault();
                if (over !== l.key) setOver(l.key);
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null) && over === l.key) setOver(null);
              }}
              onDrop={(e) => dropOn(e, l.key, null)}
            >
              <div className="t7-laneh">
                <span className="tv-dot" style={{ background: l.dot }} />
                {l.label}
                <small>{l.hint}</small>
                <b>{counts[l.key]}</b>
              </div>
              {target ? (
                <div className="t7-drop">{l.key === "done" ? "Drop here to approve" : `Drop here to plan it for ${l.key === "today" ? "today" : "later"}`}</div>
              ) : null}
              {rows.map((x) => tile(x, l.key))}
              {rows.length === 0 && !target ? <p className="t7-none">{l.none}</p> : null}
            </section>
          );
        })}
      </div>
      {server?.truncated ? (
        <p className="t7-more" role="status">
          {MORE_LINE}
        </p>
      ) : null}
    </div>
  );
}
