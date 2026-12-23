import { useEffect, useState, type ReactElement } from "react";
import { ApiError } from "../../lib/api";
import { listOwnTasks } from "../../lib/api/tasksV2";
import { EmptyBlock, SkRows } from "../ui/States";
import { dueOf, personIn, type Directory } from "./engine";
import { OWN_COPY, ownRows, type OwnRow } from "./ownTasksModel";

/**
 * L83 (5): "Their own tasks" on the Tasks page (the scope select). A read-only list of the team's own tasks the owner may
 * read (D3 `owner_can_read`); private tasks never show. A server without the owner scope says so.
 */
export function OwnTasks({ dir, now, match }: { dir: Directory; now: number; match: (who: string, title: string) => boolean }): ReactElement {
  const [rows, setRows] = useState<OwnRow[] | null>(null);
  const [state, setState] = useState<"ok" | "unsupported" | "error">("ok");
  const [more, setMore] = useState(false);
  useEffect(() => {
    const ctrl = new AbortController();
    listOwnTasks(ctrl.signal)
      .then((page) => {
        setRows(ownRows(page.tasks));
        setMore(page.more);
        setState("ok");
      })
      .catch((e: unknown) => {
        if (ctrl.signal.aborted) return;
        setRows([]);
        const status = e instanceof ApiError ? e.status : Number((e as { status?: unknown } | null)?.status);
        setState(status === 400 || status === 404 ? "unsupported" : "error");
      });
    return () => ctrl.abort();
  }, []);
  if (rows === null) {
    return (
      <div className="tv-table">
        <SkRows label="Loading their own tasks" rows={4} />
      </div>
    );
  }
  const shown = rows.filter((r) => match(r.memberId != null ? `m${r.memberId}` : "", r.title));
  if (state !== "ok" || !shown.length) {
    return (
      <div className="z-card">
        <EmptyBlock icon="tasks" title={state === "unsupported" ? OWN_COPY.unsupported : state === "error" ? "Couldn’t load their own tasks." : OWN_COPY.empty}>
          {state === "ok" ? OWN_COPY.emptyHint : null}
        </EmptyBlock>
      </div>
    );
  }
  return (
    <div className="tv-table zt-own" aria-label="Their own tasks">
      <p className="tf-hint" style={{ margin: "0 0 8px" }}>
        {OWN_COPY.readOnly}
      </p>
      {shown.map((r) => {
        const p = r.memberId != null ? personIn(dir, `m${r.memberId}`) : null;
        const due = r.dueAt !== null ? dueOf({ dueAt: r.dueAt, anyTime: r.anyTime, status: r.done ? "approved" : "sent" }, now) : null;
        return (
          <div key={r.id} className="tv-grid zt-own__row" data-done={r.done ? "true" : "false"}>
            <span>
              <b>{r.title}</b>
            </span>
            <span>{p?.name && p.name !== "Anyone" ? p.name : r.who}</span>
            <span>{r.done ? "Done" : "Open"}</span>
            <span>{due ? due.chip : "No due date"}</span>
          </div>
        );
      })}
      {more ? <p className="tf-hint zt-own__more">{OWN_COPY.more}</p> : null}
    </div>
  );
}
