import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import { cx } from "../../lib/cx";
import { fileTypeOf, type ChatFile, type FileType } from "../../lib/chatFileModel";
import { askCopy, chipQuery, pickerChips, pickerMeta, PICKER_COPY, type PickerChip, type SearchRow, type StateLine } from "../../lib/driveModel";
import { searchDriveFiles, type FileRoute } from "../../lib/api/driveFiles";
import { useIsPhone } from "../../hooks/useIsPhone";
import { Modal } from "../components/Modal";
import "../../styles/dash13/drive.css";

/**
 * CHAT-05 / FILE-05 (U5a, U5b, U6): the one Drive picker every composer and task sheet shares (boards c-2, c-3,
 * pc-2, t-drivepick, mc-2, mt-2). "From Google Drive", a search box, kind chips (no Videos on a task, L38), rows with
 * "Add", "No Drive files yet", and the foot line. Desktop: a popover above the composer; phone: a bottom sheet.
 * Rows come from `GET {P}search/` (only files the caller can already open; never a direct chat or private task place
 * for the owner). Picked rows go back as FileJSON; the composer posts them with `file_ref`.
 */


export function DriveIcon({ size = 16 }: { size?: number }): ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
      <path d="M8.5 3.5h7l6.5 11-3.5 6h-13L2 14.5z" />
      <path d="M8.5 3.5 15 14.5H2M15.5 3.5 9 14.5l-3.5 6M22 14.5h-7l3.5 6" />
    </svg>
  );
}

const ROW_GLYPH: Record<FileType, string> = {
  pdf: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h4",
  doc: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h6",
  sheet: "M4 4h16v16H4zM4 10h16M4 15h16M10 4v16",
  slide: "M3 5h18v12H3zM12 17v4M8 21h8",
  zip: "M6 3h12v18H6zM11 3v2h2v2h-2v2h2v2h-2",
  image: "M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M9 9.5h.01",
  video: "M3 6h12v12H3zM15 10l6-3v10l-6-3",
  audio: "M9 18V5l11-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z",
  other: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5",
};

function RowIcon({ file }: { file: ChatFile }): ReactElement {
  const type = fileTypeOf(file.name, file.mime);
  return (
    <span className={cx("dp-ico", `dp-ico--${type}`)} aria-hidden="true">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
        <path d={ROW_GLYPH[type]} />
      </svg>
    </span>
  );
}

export function DrivePicker({
  route,
  forTask = false,
  initialQ = "",
  member = false,
  onPick,
  onClose,
  inline = false,
  focus = true,
}: {
  route: FileRoute;
  forTask?: boolean;
  initialQ?: string;
  /** The member foot line ("the company's Google Drive"). */
  member?: boolean;
  onPick: (file: ChatFile) => void;
  onClose: () => void;
  /** Inside a sheet (the task sheet): no popover position, no scrim. */
  inline?: boolean;
  /** Focus the search box (not when `/drive …` is typed in the message box: the box keeps the focus). */
  focus?: boolean;
}): ReactElement {
  const phone = useIsPhone();
  const [q, setQ] = useState(initialQ);
  const [chip, setChip] = useState<PickerChip>("all");
  const [rows, setRows] = useState<SearchRow[] | null>(null);
  // "today, 10:12 AM" is worked out against the time the rows came in.
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState(false);
  const [again, setAgain] = useState(0);
  const box = useRef<HTMLInputElement>(null);
  const [lastInitial, setLastInitial] = useState(initialQ);
  if (initialQ !== lastInitial) {
    setLastInitial(initialQ);
    setQ(initialQ);
  }

  useEffect(() => {
    if (focus) box.current?.focus({ preventScroll: inline });
    // In a task sheet the picker opens under Files, often below the fold: bring the whole panel into view.
    if (inline) box.current?.closest(".dp")?.scrollIntoView?.({ block: "nearest" });
  }, [focus, inline]);

  useEffect(() => {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      searchDriveFiles(route, { q, kind: chipQuery(chip), forTask, signal: ctrl.signal })
        .then((found) => {
          setNow(Date.now());
          setRows(found);
          setError(false);
        })
        .catch(() => {
          if (ctrl.signal.aborted) return;
          setError(true);
          setRows([]);
        });
    }, 180);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [route, q, chip, forTask, again]);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };
  const sheet = phone && !inline;
  const empty = rows !== null && rows.length === 0 && !error;
  return (
    <>
      {inline || (!sheet && !focus) ? null : <button type="button" tabIndex={-1} aria-label="Close Drive files" className={cx("dp-scrim", sheet && "dp-scrim--dim")} onClick={onClose} />}
      <div className={cx("dp", sheet && "dp--sheet", inline && "dp--inline")} role="dialog" aria-label={PICKER_COPY.title} onKeyDown={onKey}>
        <div className="dp-head">
          <DriveIcon size={18} />
          <b>{PICKER_COPY.title}</b>
          <button type="button" className="dp-x" aria-label="Close" onClick={onClose}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
        <label className="dp-search">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input ref={box} type="search" value={q} placeholder={PICKER_COPY.search} aria-label={PICKER_COPY.search} onChange={(e) => setQ(e.target.value)} />
        </label>
        <div className="dp-chips" role="group" aria-label="Kind">
          {pickerChips(forTask).map(([k, label]) => (
            <button key={k} type="button" className="dp-chip" aria-pressed={chip === k} onClick={() => setChip(k)}>
              {label}
            </button>
          ))}
        </div>
        <div className="dp-list" aria-busy={rows === null} aria-live="polite">
          {rows === null ? (
            <p className="dp-wait">Loading…</p>
          ) : error ? (
            <p className="dp-empty">
              <span>{PICKER_COPY.failed}</span>
              <button type="button" className="dp-retry" onClick={() => setAgain((n) => n + 1)}>
                Try again
              </button>
            </p>
          ) : empty ? (
            q.trim() || chip !== "all" ? (
              <p className="dp-empty">
                <b>{PICKER_COPY.noMatch}</b>
                <span>Try another name or kind.</span>
              </p>
            ) : (
              <p className="dp-empty">
                <span className="dp-empty__ico">
                  <DriveIcon size={22} />
                </span>
                <b>{PICKER_COPY.empty}</b>
                <span>{PICKER_COPY.emptyHint}</span>
              </p>
            )
          ) : (
            rows.map((r) => (
              <div key={r.file.id} className="dp-row">
                <RowIcon file={r.file} />
                <span className="dp-row__t">
                  <b title={r.file.name}>{r.file.name}</b>
                  <small>{pickerMeta(r, now)}</small>
                </span>
                <button type="button" className="dp-add" aria-label={`Add ${r.file.name}`} onClick={() => onPick(r.file)}>
                  {PICKER_COPY.add}
                </button>
              </div>
            ))
          )}
        </div>
        <p className="dp-foot">{member ? PICKER_COPY.footMember : PICKER_COPY.foot}</p>
      </div>
    </>
  );
}

/** "Where should these 2 files go?" (board c-4): Send to Google Drive / Keep in this browser. Owner only. */
export function AskSheet({ count, keepDays, onAnswer }: { count: number; keepDays: number | null; onAnswer: (choice: "drive" | "pc" | null) => void }): ReactElement {
  const copy = askCopy(count, keepDays);
  const [pick, setPick] = useState<"drive" | "pc">("drive");
  return (
    <Modal open onClose={() => onAnswer(null)} title={copy.title} sub={copy.rule} size="sm" className="dp-ask">
      <div className="dp-askb" role="radiogroup" aria-label={copy.title}>
        {(["drive", "pc"] as const).map((k) => {
          const [head, hint] = k === "drive" ? copy.drive : copy.pc;
          return (
            <label key={k} className={cx("dp-opt", pick === k && "is-on")}>
              <input type="radio" name="dp-ask" value={k} checked={pick === k} onChange={() => setPick(k)} />
              <span>
                <b>{head}</b>
                <small>{hint}</small>
              </span>
            </label>
          );
        })}
        <p className="dp-note">{copy.note}</p>
        <div className="dp-askf">
          <button type="button" className="z-btn" onClick={() => onAnswer(null)}>
            Cancel
          </button>
          <button type="button" className="z-btn pri" onClick={() => onAnswer(pick)}>
            {copy.send}
          </button>
        </div>
      </div>
    </Modal>
  );
}

const MONITOR = "M3 4h18v12H3zM8 20h8M12 16v4";
const WARN = "M12 3 2 20h20zM12 10v4.5M12 17.5v.5";
const CLOUD = "M7 18a4.5 4.5 0 0 1-.6-9 6 6 0 0 1 11.6 1.5A3.8 3.8 0 0 1 17.5 18zM12 11v6M9.5 13.5 12 11l2.5 2.5";

/** The state line under a file card (board c-5 / c-6 / mc-4). */
export function FileStateLine({ line }: { line: StateLine }): ReactElement {
  const glyph = line.tone === "pc" || line.tone === "browser" ? MONITOR : line.tone === "warn" ? WARN : line.tone === "upload" ? CLOUD : null;
  return (
    <span className={cx("fs-line", `fs-line--${line.tone}`)} data-tone={line.tone}>
      <span className="fs-line__row">
        {line.tone === "drive" ? (
          <DriveIcon size={15} />
        ) : glyph ? (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={glyph} />
          </svg>
        ) : null}
        <span className="fs-line__t">{line.text}</span>
      </span>
      {line.progress !== null ? (
        <span className="fs-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(line.progress * 100)} aria-label={line.text}>
          <i style={{ width: `${Math.round(line.progress * 100)}%` }} />
        </span>
      ) : null}
      {line.sub ? <small className="fs-line__sub">{line.sub}</small> : null}
    </span>
  );
}
