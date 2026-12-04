import { useState, type MouseEvent, type ReactElement } from "react";
import { undoLabel, type TTask } from "./engine";
import { useUndoLeft } from "./useUndoLeft";
import type { Say } from "./parts";
import type { TeamTasks } from "./useTeamTasks";

/** "Undo 4:12" next to Reopen while your undo window is open; nothing after it (or on a backend without it). */
export function UndoButton({ t, team, say, className = "tv-btn sm", note = false }: { t: TTask; team: TeamTasks; say?: Say; className?: string; note?: boolean }): ReactElement | null {
  const left = useUndoLeft(t);
  const [busy, setBusy] = useState(false);
  if (left <= 0) return null;
  const go = async (e: MouseEvent) => {
    e.stopPropagation();
    if (busy) return;
    setBusy(true);
    const failed = await team.act.undo(t);
    setBusy(false);
    (say ?? (() => undefined))(failed ?? "Undone.");
  };
  return (
    <>
      <button type="button" className={`${className} tv-undo`} disabled={busy} onClick={(e) => void go(e)}>
        {undoLabel(left)}
      </button>
      {note ? <span className="tv-hap__s">Undo works for 5 minutes, then it locks. Reopen still works.</span> : null}
    </>
  );
}
