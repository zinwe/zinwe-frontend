import { useEffect, useState, type ReactElement } from "react";
import { errorMessage, listAssignedTasks } from "../../lib/api";
import type { ShareTarget } from "../../lib/api/drive";
import { useShell } from "../shell/shellContext";
import { Sheet, SkRows } from "../ui/States";
import { ZIcon } from "../ui/ZIcon";

export type TargetMode = "chat" | "task" | "any";

interface TaskLite {
  id: number;
  title: string;
}

/**
 * The chat/task picker for "Share" and "Add from Google Drive" (v18 §3.8, §3.6): group chats, the owner's chats with
 * each member, and the owner's team tasks. Never a direct chat between members or a private task (those never reach
 * Drive, L76): the owner can't post there anyway.
 */
export function TargetSheet({
  open,
  mode,
  title,
  sub,
  busy,
  error,
  onPick,
  onClose,
}: {
  open: boolean;
  mode: TargetMode;
  title: string;
  sub?: string;
  busy: boolean;
  error: string;
  onPick: (target: ShareTarget) => void;
  onClose: () => void;
}): ReactElement | null {
  const { members, groups } = useShell();
  const [q, setQ] = useState("");
  const [tasks, setTasks] = useState<TaskLite[] | null>(null);
  const [taskError, setTaskError] = useState("");
  const wantTasks = open && mode !== "chat";

  useEffect(() => {
    if (!wantTasks || tasks !== null) return;
    const ctl = new AbortController();
    listAssignedTasks(ctl.signal).then(
      (list) => setTasks(list.filter((t) => t.status !== "approved" && t.status !== "cancelled").map((t) => ({ id: t.id, title: t.title }))),
      (e: unknown) => {
        if (!ctl.signal.aborted) {
          setTaskError(errorMessage(e));
          setTasks([]);
        }
      },
    );
    return () => ctl.abort();
  }, [wantTasks, tasks]);

  const needle = q.trim().toLowerCase();
  const fits = (s: string) => !needle || s.toLowerCase().includes(needle);
  const groupRows = mode === "task" ? [] : (groups ?? []).filter((g) => fits(g.name));
  const memberRows = mode === "task" ? [] : (members ?? []).filter((m) => m.is_active && fits(m.name));
  const taskRows = (tasks ?? []).filter((t) => fits(t.title));

  return (
    <Sheet open={open} title={title} sub={sub} onClose={onClose}>
      <div className="zst zst-ov" style={{ display: "contents" }}>
        <label className="st-search">
          <span className="st-sr">Search</span>
          <ZIcon name="search" size={16} stroke={2} />
          <input className="z-in" type="search" placeholder={mode === "task" ? "Search tasks" : "Search chats"} value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        {error ? (
          <p className="dc-err" role="alert" style={{ margin: "12px 0 0", color: "#B02E18", fontSize: 13.5 }}>
            {error}
          </p>
        ) : null}
        <div className="st-pick" aria-busy={busy}>
          {groupRows.length ? <h3>Group chats</h3> : null}
          {groupRows.map((g) => (
            <button key={`g${g.id}`} type="button" disabled={busy} onClick={() => onPick({ kind: "group", id: g.id, name: g.name })}>
              <ZIcon name="chat" size={16} />
              {g.name}
              <small>Group chat</small>
            </button>
          ))}
          {memberRows.length ? <h3>Your chats with members</h3> : null}
          {memberRows.map((m) => (
            <button key={`a${m.id}`} type="button" disabled={busy} onClick={() => onPick({ kind: "admin", id: m.id, name: m.name })}>
              <ZIcon name="person" size={16} />
              {m.name}
              <small>Your chat</small>
            </button>
          ))}
          {mode !== "chat" ? (
            tasks === null ? (
              <SkRows label="Loading tasks" rows={3} avatar={false} />
            ) : (
              <>
                {taskRows.length ? <h3>Tasks</h3> : null}
                {taskRows.map((t) => (
                  <button key={`t${t.id}`} type="button" disabled={busy} onClick={() => onPick({ kind: "task", id: t.id, name: t.title })}>
                    <ZIcon name="tasks" size={16} />
                    {t.title}
                    <small>Task</small>
                  </button>
                ))}
                {taskError ? <p style={{ fontSize: 13, color: "#6B6B6B", margin: "6px 0 0" }}>{taskError}</p> : null}
              </>
            )
          ) : null}
          {!groupRows.length && !memberRows.length && (mode === "chat" || (tasks !== null && !taskRows.length)) ? (
            <p style={{ fontSize: 14, color: "#6B6B6B", margin: "8px 0" }}>{needle ? "Nothing matches that name." : "There’s nowhere to send it yet."}</p>
          ) : null}
        </div>
      </div>
    </Sheet>
  );
}
