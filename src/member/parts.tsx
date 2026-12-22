/** F9: pieces shared by the member pages — a task row, the toast ("Done · Undo", L2), the avatar. */
import { useEffect, type ReactElement } from "react";
import { checkState, initials, statePill, taskSub, type MemberTask } from "./model";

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

export function TaskRow({
  task,
  owner,
  now,
  home = false,
  busy = false,
  onTick,
}: {
  task: MemberTask;
  owner: string;
  now: Date;
  home?: boolean;
  busy?: boolean;
  onTick: (t: MemberTask) => void;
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
          {!home && task.files > 0 ? ` · ${task.files} ${task.files === 1 ? "file" : "files"}. Opens while ${owner}’s PC is on` : ""}
        </span>
      </div>
      <span className="mb-task__tags">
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
    const id = window.setTimeout(onClose, toast.onUndo ? 8000 : 4000);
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
