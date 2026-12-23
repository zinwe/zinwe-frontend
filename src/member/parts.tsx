/**
 * F9: pieces shared by the member pages — a task row (with "Undo m:ss" while the undo is open, D1), the toast
 * ("Done · Undo" for 3 s, L2 / D1), the avatar.
 */
import { useEffect, useState, type ReactElement } from "react";
import { TOAST_MS, TOAST_UNDO_MS, checkState, filesText, initials, statePill, taskSub, undoLeft, undoText, type MemberTask } from "./model";

export function Avatar({ name, dark = false, size = 36 }: { name: string; dark?: boolean; size?: number }): ReactElement {
  return (
    <span className={`mb-av${dark ? " dark" : ""}`} style={{ width: size, height: size }} aria-hidden="true">
      {initials(name)}
    </span>
  );
}

const Lock = (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="5" y="11" width="14" height="10" rx="2" />
    <path d="M8 11V7a4 4 0 0 1 8 0v4" />
  </svg>
);

/** D1: "Undo 4:12" on the row until the 5-minute window closes (the server checks the lock too). Its own 1 s clock. */
function UndoButton({ task, busy, onUndo }: { task: MemberTask; busy: boolean; onUndo: (t: MemberTask) => void }): ReactElement | null {
  const [now, setNow] = useState(() => Date.now());
  const left = undoLeft(task, now);
  useEffect(() => {
    if (left <= 0) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [left]);
  if (left <= 0) return null;
  return (
    <button type="button" className="mb-undo" disabled={busy} aria-label={`Undo “${task.title}”, ${undoText(left).slice(5)} left`} onClick={() => onUndo(task)}>
      {undoText(left)}
    </button>
  );
}

export function TaskRow({
  task,
  owner,
  now,
  home = false,
  busy = false,
  onTick,
  onUndo,
}: {
  task: MemberTask;
  owner: string;
  now: Date;
  home?: boolean;
  busy?: boolean;
  onTick: (t: MemberTask) => void;
  onUndo?: (t: MemberTask) => void;
}): ReactElement {
  const sub = taskSub(task, owner, now, { home });
  const state = checkState(task);
  const pill = statePill(task);
  const canTick = state === "false" && !busy;
  return (
    <li className={`mb-task${task.done && !task.waiting ? " done" : ""}${task.waiting ? " wait" : ""}`}>
      <button
        type="button"
        role="checkbox"
        aria-checked={state}
        aria-label={state === "false" ? `Mark “${task.title}” done` : state === "mixed" ? `“${task.title}” is waiting for ${owner}’s OK` : `“${task.title}” is done`}
        className={`mb-check ${state === "true" ? "on" : state === "mixed" ? "mixed" : ""}`}
        disabled={!canTick}
        onClick={() => onTick(task)}
      >
        {state === "true" ? (
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M20 6 9 17l-5-5" />
          </svg>
        ) : state === "mixed" ? (
          <span className="mb-check__dash" aria-hidden="true" />
        ) : null}
      </button>
      <div className="mb-task__txt">
        <span className="mb-task__title">{task.title}</span>
        <span className={`mb-task__sub${sub.over ? " over" : ""}`}>
          {sub.text}
          {!home && task.files > 0 ? ` · ${filesText(task, owner)}` : ""}
          {!home && task.filesOnDrive > 0 ? (
            <span className="tf-drive mb-task__drive">
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M9 4h6l6 10-3 5H6l-3-5zM9 4l6 10M15 4 9 14M3 14h18" />
              </svg>
              Drive
            </span>
          ) : null}
        </span>
      </div>
      <span className="mb-task__tags">
        {onUndo && task.undo ? <UndoButton task={task} busy={busy} onUndo={onUndo} /> : null}
        {pill ? <span className={`mb-pill ${pill.tone}`}>{pill.text}</span> : null}
        {task.high && !task.done ? <span className="mb-pill high">High</span> : null}
        {task.own ? (
          <span className="mb-pill lock">
            {Lock}
            Only you
          </span>
        ) : null}
      </span>
    </li>
  );
}

export interface ToastMsg {
  id: number;
  text: string;
  onUndo?: () => void;
}

export function Toast({ toast, onClose }: { toast: ToastMsg | null; onClose: () => void }): ReactElement {
  const shown = toast;
  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(onClose, toast.onUndo ? TOAST_UNDO_MS : TOAST_MS);
    return () => window.clearTimeout(id);
  }, [toast, onClose]);
  return (
    <div className="mb-toast-slot" aria-live="polite">
      {shown ? (
        <div className="mb-toast">
          <span>{shown.text}</span>
          {shown.onUndo ? (
            <>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={() => {
                  shown.onUndo?.();
                  onClose();
                }}
              >
                Undo
              </button>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
