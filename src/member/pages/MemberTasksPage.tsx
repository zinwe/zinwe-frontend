/**
 * TASK-06 (F9; board MemberTasks): one list, tasks from the owner and the member's own, with a filter
 * (All · From {owner} · My own). Tick = `done` (an assigned task then waits for the owner's OK); "Done · Undo" toast (L2).
 * "+ Add task" opens the one add sheet, member side: Who is fixed to "Me · private" (D3, L39), no files (L36).
 */
import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { usePageMeta } from "../../hooks/usePageMeta";
import { errorMessage } from "../../lib/api/http";
import { useMember } from "../memberContext";
import {
  DUE_CHOICES,
  SHEET_COPY,
  TOAST,
  filterCounts,
  filterTasks,
  personalTaskBody,
  tasksSub,
  type DueChoice,
  type MemberTask,
  type TaskFilter,
} from "../model";
import { TaskRow, Toast, type ToastMsg } from "../parts";
import { useNow } from "../useNow";
import { AttachButton, SendTray } from "../../dashboard/chat/ChatFiles";
import { useAttach } from "../../dashboard/chat/useAttach";
import { MENU_COPY } from "../../lib/driveModel";
import { useMemberTasks } from "../useMemberData";

function newClientId(): string {
  const raw = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().replace(/-/g, "") : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  return `web_${raw}`.slice(0, 40);
}

const X = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
    <path d="M6 6l12 12M18 6 6 18" />
  </svg>
);

function AddSheet({ owner, filesSend, onClose, onAdd }: { owner: string; filesSend: string; onClose: () => void; onAdd: (body: Record<string, unknown>) => Promise<void> }): ReactElement {
  // v1.8 (U8, DR7): a member's new task is personal and private, so its files come "From Drive" only (`attachment_refs`).
  const attach = useAttach({ route: "member", target: filesSend === "drive" ? { kind: "new_task", personal: true } : null, forTask: true, maxFiles: 20 });
  const [title, setTitle] = useState("");
  const [due, setDue] = useState<DueChoice>("Today");
  const [high, setHigh] = useState(false);
  const [steps, setSteps] = useState<string[]>([]);
  const [step, setStep] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const clientId = useRef(newClientId());
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    titleRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const addStep = () => {
    const s = step.trim();
    if (!s) return;
    if (steps.length >= 50) {
      setError(SHEET_COPY.tooManySteps);
      return;
    }
    setSteps((list) => [...list, s]);
    setStep("");
  };

  const submit = async () => {
    const made = personalTaskBody({ title, due, high, steps: step.trim() ? [...steps, step] : steps, note, clientId: clientId.current }, new Date());
    if (!made.ok) {
      setError(made.error);
      if (made.error === SHEET_COPY.needTitle) titleRef.current?.focus();
      return;
    }
    setPending(true);
    setError("");
    const refs = attach.items.filter((it) => it.ref).map((it) => it.ref?.id as string);
    try {
      await onAdd(refs.length ? { ...made.body, attachment_refs: refs } : made.body);
    } catch (e) {
      setError(errorMessage(e));
      setPending(false);
    }
  };

  return (
    <div className="mb-sheet-wrap" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="mb-sheet" role="dialog" aria-modal="true" aria-labelledby="mb-sheet-h">
        <header className="mb-sheet__head">
          <h2 id="mb-sheet-h">New task</h2>
          <button type="button" className="mb-icon-btn" aria-label="Close" onClick={onClose}>
            {X}
          </button>
        </header>
        <div className="mb-sheet__body">
          <input
            ref={titleRef}
            className="mb-sheet__title"
            aria-label="Task name"
            placeholder="What needs doing?"
            maxLength={200}
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              if (error) setError("");
            }}
            onKeyDown={(e) => e.key === "Enter" && void submit()}
          />
          <div className="mb-sheet__sec">
            <span className="mb-lab">Who</span>
            <div className="mb-who">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="5" y="11" width="14" height="10" rx="2" />
                <path d="M8 11V7a4 4 0 0 1 8 0v4" />
              </svg>
              <span>
                <b>Me · private</b>
                <span>{SHEET_COPY.privacy(owner)}</span>
              </span>
            </div>
          </div>
          <div className="mb-sheet__sec">
            <span className="mb-lab" id="mb-due-l">
              Due
            </span>
            <div className="mb-chips" role="radiogroup" aria-labelledby="mb-due-l">
              {DUE_CHOICES.map((d) => (
                <button key={d} type="button" role="radio" aria-checked={due === d} className={`mb-chip${due === d ? " on" : ""}`} onClick={() => setDue(d)}>
                  {d}
                </button>
              ))}
            </div>
          </div>
          <div className="mb-sheet__sec">
            <span className="mb-lab" id="mb-pri-l">
              Priority
            </span>
            <div className="mb-chips" role="radiogroup" aria-labelledby="mb-pri-l">
              <button type="button" role="radio" aria-checked={!high} className={`mb-chip${!high ? " on" : ""}`} onClick={() => setHigh(false)}>
                Normal
              </button>
              <button type="button" role="radio" aria-checked={high} className={`mb-chip${high ? " on" : ""}`} onClick={() => setHigh(true)}>
                High
              </button>
            </div>
          </div>
          <div className="mb-sheet__sec">
            <span className="mb-lab">
              Checklist <small>(optional)</small>
            </span>
            {steps.map((s, i) => (
              <div key={`${i}-${s}`} className="mb-step">
                <span>{s}</span>
                <button type="button" className="mb-icon-btn" aria-label={`Remove step “${s}”`} onClick={() => setSteps((list) => list.filter((_, j) => j !== i))}>
                  {X}
                </button>
              </div>
            ))}
            <div className="mb-step-add">
              <input
                className="mb-inp"
                aria-label="Add a step"
                placeholder="Add a step"
                maxLength={200}
                value={step}
                onChange={(e) => setStep(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addStep();
                  }
                }}
              />
              <button type="button" className="mb-btn" onClick={addStep}>
                Add
              </button>
            </div>
          </div>
          <div className="mb-sheet__sec">
            <span className="mb-lab">
              Files <small>(optional)</small>
            </span>
            {attach.driveOn ? (
              <div className="mb-files-drive">
                <SendTray attach={attach} onRetry={() => undefined} />
                {attach.items.length < 20 ? <AttachButton attach={attach} className="mb-btn mb-files-add" label={attach.items.length ? "Add more" : "Add files"} size={16} /> : null}
              </div>
            ) : (
              <div className="mb-files-note">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m21 11-8.5 8.5a5 5 0 0 1-7-7L14 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L15 7" />
                </svg>
                <span>{filesSend === "drive" ? SHEET_COPY.files : MENU_COPY.driveOff}</span>
              </div>
            )}
          </div>
          <div className="mb-sheet__sec">
            <label className="mb-lab" htmlFor="mb-note">
              Note <small>(optional)</small>
            </label>
            <textarea id="mb-note" className="mb-inp mb-ta" rows={3} maxLength={1000} placeholder="Links, notes, anything that helps" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          {error ? (
            <p className="mb-err" role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <footer className="mb-sheet__foot">
          <span className="mb-muted">{SHEET_COPY.foot(due, high)}</span>
          <span className="mb-help__acts">
            <button type="button" className="mb-btn" onClick={onClose} disabled={pending}>
              Cancel
            </button>
            <button type="button" className="mb-btn pri" onClick={() => void submit()} disabled={pending}>
              {pending ? "Adding…" : "Add task"}
            </button>
          </span>
        </footer>
      </aside>
    </div>
  );
}

export default function MemberTasksPage(): ReactElement {
  usePageMeta({ title: "Tasks — Zinwe", description: "Your tasks.", noindex: true });
  const { me } = useMember();
  const owner = me.company.owner_first_name;
  const tasks = useMemberTasks(me.member.id);
  const [filter, setFilter] = useState<TaskFilter>("all");
  const [adding, setAdding] = useState(false);
  const [toast, setToast] = useState<ToastMsg | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const now = useNow();
  const counts = filterCounts(tasks.tasks);
  const shown = filterTasks(tasks.tasks, filter);
  const closeToast = useCallback(() => setToast(null), []);
  const closeSheet = useCallback(() => setAdding(false), []);

  const onTick = async (t: MemberTask) => {
    setBusy(t.id);
    try {
      const out = await tasks.tick(t);
      setToast({ id: Date.now(), text: TOAST.done, onUndo: out?.undo ? () => void tasks.undo(out).catch((e) => setToast({ id: Date.now(), text: errorMessage(e) })) : undefined });
    } catch (e) {
      setToast({ id: Date.now(), text: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  };

  // D1: "Undo m:ss" on the row, for 5 minutes after the tick.
  const onUndo = async (t: MemberTask) => {
    setBusy(t.id);
    try {
      await tasks.undo(t);
    } catch (e) {
      setToast({ id: Date.now(), text: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  };

  const FILTERS: Array<{ key: TaskFilter; label: string }> = [
    { key: "all", label: "All" },
    { key: "from", label: `From ${owner || "your owner"}` },
    { key: "own", label: "My own" },
  ];

  return (
    <div className="mb-page">
      <header className="mb-hello mb-hello--row">
        <div>
          <h1>Tasks</h1>
          <p>{tasksSub(tasks.tasks, now)}</p>
        </div>
        <button type="button" className="mb-btn pri" onClick={() => setAdding(true)}>
          + Add task
        </button>
      </header>
      <div className="mb-filters" role="tablist" aria-label="Show">
        {FILTERS.map((f) => (
          <button key={f.key} type="button" role="tab" aria-selected={filter === f.key} className={`mb-chip${filter === f.key ? " on" : ""}`} onClick={() => setFilter(f.key)}>
            {f.label} <span className="mb-chip__n">{counts[f.key]}</span>
          </button>
        ))}
      </div>
      <section className="mb-card mb-card--list">
        {tasks.loading ? (
          <p className="mb-muted mb-pad">Loading…</p>
        ) : tasks.error && !tasks.tasks.length ? (
          <div className="mb-pad">
            <p className="mb-err">{tasks.error}</p>
            <button type="button" className="mb-btn" onClick={tasks.reload}>
              Try again
            </button>
          </div>
        ) : shown.length ? (
          <ul className="mb-tasks">
            {shown.map((t) => (
              <TaskRow key={t.id} task={t} owner={owner} now={now} busy={busy === t.id} onTick={(x) => void onTick(x)} onUndo={(x) => void onUndo(x)} />
            ))}
          </ul>
        ) : (
          <p className="mb-muted mb-pad">{SHEET_COPY.empty}</p>
        )}
      </section>
      <p className="mb-foot">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="5" y="11" width="14" height="10" rx="2" />
          <path d="M8 11V7a4 4 0 0 1 8 0v4" />
        </svg>
        {SHEET_COPY.listNote(owner)}
      </p>
      {adding ? (
        <AddSheet
          owner={owner}
          filesSend={me.files_send}
          onClose={closeSheet}
          onAdd={async (body) => {
            await tasks.add(body);
            setAdding(false);
            setToast({ id: Date.now(), text: TOAST.added });
          }}
        />
      ) : null}
      <Toast toast={toast} onClose={closeToast} />
    </div>
  );
}
