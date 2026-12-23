import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../../auth/authContext";
import { usePageMeta } from "../../hooks/usePageMeta";
import { errorCode, errorDetail, errorMessage, fetchThumb, getFileTicket, nativeDownload } from "../../lib/api";
import {
  alsoInText,
  appendPage,
  attachEach,
  attachImported,
  bulkMoveText,
  canMoveRow,
  canTrashRow,
  countText,
  EMPTY_FILTERS,
  importFromDrive,
  initialsOf,
  isFiltered,
  listStorageFiles,
  loadStorageSummary,
  moveManyToDrive,
  moveToDrive,
  onConnectedDrive,
  placeText,
  quotaText,
  sameTarget,
  shareDriveFile,
  sizeText,
  startDriveConnect,
  stopStorageFile,
  storageQuery,
  takePending,
  trashInDrive,
  whenText,
  whereKept,
  type DriveStatus,
  type PageDrive,
  type ShareTarget,
  type StorageFilters,
  type StorageRow,
  type StorageSummary,
} from "../../lib/api/drive";
import { PageHead } from "../shell/PageHead";
import { useShell } from "../shell/shellContext";
import { useNow } from "../time";
import { ErrorBlock, Sk, SkRows, SkTiles, Spinner, ZToast } from "../ui/States";
import { ZIcon, type IconName } from "../ui/ZIcon";
import { useResource } from "../useResource";
import { ConnectErrorCardView, DoneCard, FinishCard } from "./ConnectCards";
import { useDriveStatus, useDriveStatusPoll } from "./driveStore";
import { leftOutText, pickDriveFiles, preparePicker } from "./googlePicker";
import { StModal } from "./StModal";
import { TargetSheet, type TargetMode } from "./TargetSheet";
import "../../styles/dash13/storage.css";

const LEDE = "Every file your team shared in group chats and on tasks. Files from direct chats and private tasks are never listed here.";
const KIND_ICON: Record<string, IconName> = { image: "image", video: "video", audio: "audio", document: "doc", file: "zip" };

function session(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

type Flow = { kind: "done"; status: DriveStatus } | { kind: "error"; code: string } | null;

/** /app/storage (FILE-03, boards DashStorage + DashPhoneStorage; the return from Google: DashDriveConnect). */
export default function StoragePage(): ReactElement {
  usePageMeta({ title: "Storage — Zinwe", description: LEDE, noindex: true });
  const { status, error: statusError, reload: reloadStatus } = useDriveStatus();
  useDriveStatusPoll(60_000);
  const { account } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const finishing = params.get("drive") === "finish";
  const cbError = params.get("drive_error");
  const [flow, setFlow] = useState<Flow>(null);
  const [starting, setStarting] = useState(false);
  const [toast, setToast] = useState("");
  // The pending id main.tsx took out of the address bar (this tab, 10 minutes).
  const [pending] = useState(() => (finishing ? takePending(session()) : null));

  const startConnect = useCallback(async () => {
    setStarting(true);
    try {
      const url = await startDriveConnect();
      window.location.assign(url);
    } catch (e) {
      setStarting(false);
      const code = errorCode(e);
      if (code === "drive_off") setFlow({ kind: "error", code: "off" });
      else setToast(errorMessage(e));
    }
  }, []);

  const backToStorage = useCallback(() => {
    setFlow(null);
    navigate("/app/storage", { replace: true });
  }, [navigate]);
  const onFinishError = useCallback((code: string) => setFlow({ kind: "error", code }), []);
  const onDone = useCallback((s: DriveStatus) => setFlow({ kind: "done", status: s }), []);

  if (status === null) return <Navigate to="/app" replace />;

  const companyName = account?.company?.name || "your company";
  const connectView = flow ?? (finishing ? { kind: "finish" as const } : cbError ? { kind: "error" as const, code: cbError } : null);

  const toastEl = toast ? <ZToast text={toast} onDone={() => setToast("")} ms={6000} /> : null;

  if (connectView) {
    return (
      <div className="zst zst-ov" style={{ display: "contents" }}>
        <PageHead
          label={
            <Link className="st-crumb" to="/app/storage" replace onClick={() => setFlow(null)}>
              <ZIcon name="chevronLeft" size={14} stroke={2.2} />
              Storage
            </Link>
          }
          title="Connect Google Drive"
        />
        <div className="dc-stage">
          {connectView.kind === "finish" ? (
            pending ? (
              <FinishCard pending={pending} companyName={companyName} onError={onFinishError} onDone={onDone} />
            ) : (
              <ConnectErrorCardView code="expired" busy={starting} onRetry={() => void startConnect()} onBack={backToStorage} />
            )
          ) : connectView.kind === "done" ? (
            <DoneCard status={connectView.status} onClose={backToStorage} />
          ) : (
            <ConnectErrorCardView code={connectView.code} busy={starting} onRetry={() => void startConnect()} onBack={backToStorage} />
          )}
        </div>
        {toastEl}
      </div>
    );
  }

  return (
    <div className="zst zst-ov" style={{ display: "contents" }}>
      {status === undefined ? (
        <>
          <PageHead title="Storage" lede={LEDE} />
          {statusError !== undefined ? (
            <div className="z-card">
              <ErrorBlock title="We couldn't load Storage" message={errorMessage(statusError)} onRetry={() => void reloadStatus()} />
            </div>
          ) : (
            <SkTiles count={3} label="Loading storage" />
          )}
        </>
      ) : (
        <StorageMain status={status} starting={starting} onConnect={() => void startConnect()} setToast={setToast} />
      )}
      {toastEl}
    </div>
  );
}

interface ListState {
  /** The query and reload tick these rows answer (a different one = still loading). */
  key: string;
  tick: number;
  rows: StorageRow[];
  next: string | null;
  error: unknown;
  loadingMore: boolean;
}

function StorageMain({
  status,
  starting,
  onConnect,
  setToast,
}: {
  status: DriveStatus;
  starting: boolean;
  onConnect: () => void;
  setToast: (t: string) => void;
}): ReactElement {
  const { account } = useAuth();
  const { members, groups } = useShell();
  const ownerFirst = (account?.user?.full_name ?? "").trim().split(/\s+/)[0] ?? "";
  const drive: PageDrive = useMemo(
    () => ({ state: status.state, email: status.google_email, otherEmail: status.unreachable.files > 0 ? status.unreachable.google_email : null }),
    [status],
  );
  const connected = status.state === "connected";

  const summaryLoad = useCallback((signal: AbortSignal) => loadStorageSummary(signal), []);
  const summary = useResource<StorageSummary>(summaryLoad, { pollMs: 60_000 });

  // --- filters (search waits 300 ms after typing) ---
  const [filters, setFilters] = useState<StorageFilters>(EMPTY_FILTERS);
  const [qInput, setQInput] = useState("");
  useEffect(() => {
    const id = window.setTimeout(() => setFilters((f) => (f.q === qInput ? f : { ...f, q: qInput })), 300);
    return () => window.clearTimeout(id);
  }, [qInput]);
  const setF = <K extends keyof StorageFilters>(k: K, v: StorageFilters[K]) => setFilters((f) => ({ ...f, [k]: v }));
  const clear = () => {
    setQInput("");
    setFilters(EMPTY_FILTERS);
  };
  const filtered = isFiltered({ ...filters, q: qInput });

  // --- the keyset list ---
  const now = useNow(60_000);
  const queryKey = JSON.stringify(storageQuery(filters, new Date(now)));
  const [tick, setTick] = useState(0);
  const [loaded, setList] = useState<ListState>({ key: "", tick: -1, rows: [], next: null, error: undefined, loadingMore: false });
  useEffect(() => {
    const ctl = new AbortController();
    listStorageFiles(JSON.parse(queryKey) as Record<string, string>, ctl.signal).then(
      (page) => {
        if (!ctl.signal.aborted) setList({ key: queryKey, tick, rows: page.results, next: page.next_cursor, error: undefined, loadingMore: false });
      },
      (e: unknown) => {
        if (!ctl.signal.aborted) setList((l) => ({ ...l, key: queryKey, tick, rows: l.key === queryKey ? l.rows : [], next: l.key === queryKey ? l.next : null, error: e }));
      },
    );
    return () => ctl.abort();
  }, [queryKey, tick]);
  // Rows of another filter never show while the new ones load; a reload of the same filter keeps them on screen.
  const sameQuery = loaded.key === queryKey;
  const list = {
    ...loaded,
    rows: sameQuery ? loaded.rows : [],
    next: sameQuery ? loaded.next : null,
    error: sameQuery ? loaded.error : undefined,
    loading: !sameQuery || loaded.tick !== tick,
  };
  const reloadAll = () => {
    setTick((t) => t + 1);
    summary.reload();
  };
  const loadMore = async () => {
    if (!list.next) return;
    // The page answers this query only: if the filters change while it loads, it is dropped (appendPage).
    const forKey = queryKey;
    const cursor = list.next;
    setList((l) => ({ ...l, loadingMore: true }));
    try {
      const page = await listStorageFiles({ ...(JSON.parse(forKey) as Record<string, string>), cursor });
      setList((l) => appendPage(l, forKey, page));
    } catch (e) {
      setList((l) => (l.key === forKey ? { ...l, loadingMore: false } : l));
      setToast(errorMessage(e));
    }
  };
  const patchRow = (row: StorageRow) => setList((l) => ({ ...l, rows: l.rows.map((r) => (r.file.id === row.file.id ? row : r)) }));

  // --- imports (U9) and Drive refusals (C50) hide "Delete from Drive" ---
  const [imported, setImported] = useState<ReadonlySet<string>>(() => new Set());
  const [refused, setRefused] = useState<ReadonlyMap<string, string>>(() => new Map());

  // --- selection + bulk ---
  // The selection belongs to one filter: changing the filters drops it.
  const [selState, setSelState] = useState<{ key: string; ids: ReadonlySet<string> }>(() => ({ key: "", ids: new Set() }));
  const sel: ReadonlySet<string> = selState.key === queryKey ? selState.ids : new Set();
  const setSel = (ids: ReadonlySet<string>) => setSelState({ key: queryKey, ids });
  const toggle = (id: string) => {
    const n = new Set(sel);
    if (n.has(id)) n.delete(id);
    else if (n.size < 200) n.add(id);
    setSel(n);
  };
  const selRows = list.rows.filter((r) => sel.has(r.file.id));
  const canBulkMove = selRows.some((r) => canMoveRow(r, drive));
  const [bulkBusy, setBulkBusy] = useState(false);

  const bulkMove = async () => {
    setBulkBusy(true);
    try {
      const answer = await moveManyToDrive([...sel]);
      setToast(bulkMoveText(answer));
      setSel(new Set());
      reloadAll();
    } catch (e) {
      setToast(errorMessage(e));
    } finally {
      setBulkBusy(false);
    }
  };

  // --- drawer + confirm ---
  const [openId, setOpenId] = useState<string | null>(null);
  const openRow = list.rows.find((r) => r.file.id === openId) ?? null;
  const [confirm, setConfirm] = useState<null | "stop" | "trash" | "bulkstop">(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmErr, setConfirmErr] = useState("");
  const closeConfirm = () => {
    if (confirmBusy) return;
    setConfirm(null);
    setConfirmErr("");
  };

  const doConfirm = async () => {
    setConfirmBusy(true);
    setConfirmErr("");
    try {
      if (confirm === "bulkstop") {
        const ids = selRows.filter((r) => r.file.state === "ok").map((r) => r.file.id);
        let failed = 0;
        for (const id of ids) {
          try {
            patchRow(await stopStorageFile(id));
          } catch {
            failed++;
          }
        }
        setSel(new Set());
        setToast(failed ? `Sharing stopped for ${ids.length - failed} of ${ids.length} files. Try the others again.` : "Sharing stopped.");
        summary.reload();
      } else if (confirm === "stop" && openRow) {
        patchRow(await stopStorageFile(openRow.file.id));
        setToast("Sharing stopped.");
        summary.reload();
      } else if (confirm === "trash" && openRow) {
        try {
          patchRow(await trashInDrive(openRow.file.id));
          setToast("Deleted from Drive. Google keeps it in the bin for 30 days.");
          summary.reload();
        } catch (e) {
          const code = errorCode(e);
          if (code === "not_ours" || code === "drive_file_shared") {
            const words =
              errorDetail(e) ||
              (code === "not_ours"
                ? "Zinwe didn't put this file in your Google Drive, so it stays there. Stop sharing it instead."
                : "Another file in Zinwe uses this Google Drive file. Stop sharing it instead.");
            const id = openRow.file.id;
            setRefused((m) => new Map(m).set(id, words));
            setConfirm(null);
            setConfirmBusy(false);
            return;
          }
          throw e;
        }
      }
      setConfirm(null);
    } catch (e) {
      setConfirmErr(errorDetail(e) || errorMessage(e));
    } finally {
      setConfirmBusy(false);
    }
  };

  const moveOne = async (row: StorageRow) => {
    try {
      const next = await moveToDrive(row.file.id);
      patchRow(next);
      const pc = next.move?.holder || row.move?.holder || (row.sender.kind === "owner" ? "your computer" : `${row.sender.name.split(/\s+/)[0]}’s PC`);
      setToast(`${row.file.name} moves to Drive when ${pc} is on.`);
      summary.reload();
    } catch (e) {
      setToast(errorDetail(e) || errorMessage(e));
    }
  };

  // --- share / import target sheet ---
  const [target, setTarget] = useState<null | { mode: TargetMode; purpose: "share" | "import" }>(null);
  // Imported files not attached yet after a failure part way (L38 cap, network): tapping the same place again
  // attaches only these, without a second import (which would add copies of the ones already attached).
  const [leftover, setLeftover] = useState<null | { target: ShareTarget; ids: string[]; total: number }>(null);
  const [targetBusy, setTargetBusy] = useState(false);
  const [targetErr, setTargetErr] = useState("");
  const openTarget = (mode: TargetMode, purpose: "share" | "import") => {
    setTargetErr("");
    setLeftover(null);
    setTarget({ mode, purpose });
    if (purpose === "import") void preparePicker().catch(() => undefined);
  };
  const onPickTarget = async (t: ShareTarget) => {
    if (!target) return;
    setTargetBusy(true);
    setTargetErr("");
    try {
      if (target.purpose === "share" && openRow) {
        await shareDriveFile(t, openRow.file.id);
        setTarget(null);
        setToast(`Sent to ${t.kind === "admin" ? `your chat with ${t.name}` : t.name}.`);
        reloadAll();
      } else if (target.purpose === "import") {
        const where = t.kind === "admin" ? `your chat with ${t.name}` : t.name;
        let ids: string[];
        let total: number;
        let left: string[] = [];
        if (leftover && sameTarget(leftover.target, t)) {
          ids = leftover.ids;
          total = leftover.total;
        } else {
          setLeftover(null);
          const picked = await pickDriveFiles(status.picker, status.google_email);
          left = picked.left;
          if (!picked.ids.length) {
            if (left.length) setTargetErr(`Nothing was added. ${leftOutText(left)}`);
            else setTarget(null);
            return;
          }
          ids = await importFromDrive(picked.ids, t);
          total = ids.length;
          setImported((s) => new Set([...s, ...ids]));
        }
        const res = await attachEach(ids, (id) => attachImported(t, id));
        if (res.left.length) {
          const added = total - res.left.length;
          setLeftover({ target: t, ids: res.left, total });
          if (added > 0) reloadAll();
          setTargetErr(
            `${added} of ${total} ${total === 1 ? "file was" : "files were"} added to ${where}. ${errorDetail(res.error) || errorMessage(res.error)} Tap ${t.name} again to add the other ${res.left.length}.`,
          );
          return;
        }
        setLeftover(null);
        setTarget(null);
        setToast(`${total} ${total === 1 ? "file" : "files"} added to ${where}.${left.length ? ` ${leftOutText(left)}` : ""}`);
        reloadAll();
      }
    } catch (e) {
      setTargetErr(errorDetail(e) || (e instanceof Error && !("kind" in e) ? e.message : errorMessage(e)));
    } finally {
      setTargetBusy(false);
    }
  };

  const s = summary.data;
  const onDriveCount = s?.on_drive.files ?? null;
  const firstLoad = list.loading && list.rows.length === 0 && !list.error;
  const empty = !firstLoad && !list.error && list.rows.length === 0 && !filtered && !list.next;
  const noMatch = !firstLoad && !list.error && list.rows.length === 0 && filtered;
  const showPicker = connected && status.picker.enabled;

  return (
    <>
      <PageHead
        title="Storage"
        lede={LEDE}
        actions={
          <>
            {showPicker ? (
              <button type="button" className="z-btn" onClick={() => openTarget("any", "import")}>
                <ZIcon name="cloudUp" size={16} />
                Add from Google Drive
              </button>
            ) : null}
            {status.state !== "never" ? (
              <Link className="z-btn" to="/app/storage/drive">
                <ZIcon name="cloud" size={16} />
                Google Drive and rules
              </Link>
            ) : null}
          </>
        }
      />

      {status.state === "never" ? <Intro enabled={status.enabled} starting={starting} onConnect={onConnect} /> : null}
      <Banners status={status} onDriveCount={onDriveCount} starting={starting} onConnect={onConnect} />

      {s ? <Tiles s={s} status={status} empty={empty} /> : summary.error ? null : <SkTiles count={3} label="Loading the numbers" />}

      {empty ? (
        <div className="z-card st-empty">
          <span className="ic" aria-hidden="true">
            <ZIcon name="storage" size={26} />
          </span>
          <h2>No files yet</h2>
          <p>When someone shares a file in a group chat or on a task, it shows up here. You can search it, see where it is kept, and stop sharing it.</p>
          <Link className="z-btn" to="/app/chat">
            <ZIcon name="chat" size={16} />
            Open Chat
          </Link>
        </div>
      ) : (
        <>
          <div className="z-card st-bar" role="search">
            <label className="st-search">
              <span className="st-sr">Search files by name</span>
              <ZIcon name="search" size={16} stroke={2} />
              <input className="z-in" type="search" placeholder="Search by file name" value={qInput} maxLength={200} onChange={(e) => setQInput(e.target.value)} />
            </label>
            <select className="z-in st-sel" aria-label="Person" value={filters.person} onChange={(e) => setF("person", e.target.value)}>
              <option value="">Everyone</option>
              <option value="owner">You</option>
              {(members ?? [])
                .slice()
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((m) => (
                  <option key={m.id} value={`m${m.id}`}>
                    {m.name}
                  </option>
                ))}
            </select>
            <select className="z-in st-sel" aria-label="Chat or task" value={filters.place} onChange={(e) => setF("place", e.target.value)}>
              <option value="">Any chat or task</option>
              {(groups ?? []).length ? (
                <optgroup label="Group chats">
                  {(groups ?? []).map((g) => (
                    <option key={g.id} value={`g${g.id}`}>
                      {g.name}
                    </option>
                  ))}
                </optgroup>
              ) : null}
              {(members ?? []).length ? (
                <optgroup label="Your chats with members">
                  {(members ?? []).map((m) => (
                    <option key={m.id} value={`a${m.id}`}>
                      You and {m.name}
                    </option>
                  ))}
                </optgroup>
              ) : null}
              {filters.place.startsWith("t") ? <option value={filters.place}>This task</option> : null}
            </select>
            <select className="z-in st-sel" aria-label="Type" value={filters.kind} onChange={(e) => setF("kind", e.target.value as StorageFilters["kind"])}>
              <option value="">Any type</option>
              <option value="document">Documents</option>
              <option value="image">Photos</option>
              <option value="video">Videos</option>
              <option value="audio">Audio</option>
              <option value="file">Other files</option>
            </select>
            <select className="z-in st-sel" aria-label="Where it is kept" value={filters.store} onChange={(e) => setF("store", e.target.value as StorageFilters["store"])}>
              <option value="">Drive and PCs</option>
              <option value="drive">On Google Drive</option>
              <option value="pc">On a PC</option>
            </select>
            <select className="z-in st-sel" aria-label="State" value={filters.state} onChange={(e) => setF("state", e.target.value as StorageFilters["state"])}>
              <option value="">Any state</option>
              <option value="ok">Shared now</option>
              <option value="stopped">Stopped</option>
              <option value="old">Past 30 days</option>
              <option value="gone">Gone</option>
            </select>
            <select className="z-in st-sel" aria-label="Dates" value={filters.when} onChange={(e) => setF("when", e.target.value)}>
              <option value="">Any date</option>
              <option value="7">Last 7 days</option>
              <option value="30">Last 30 days</option>
              <option value="custom">Pick dates…</option>
            </select>
            {filters.when === "custom" ? (
              <div className="st-dates">
                <label>
                  From{" "}
                  <input className="z-in" type="date" value={filters.from} max={filters.to || undefined} onChange={(e) => setF("from", e.target.value)} />
                </label>
                <label>
                  To <input className="z-in" type="date" value={filters.to} min={filters.from || undefined} onChange={(e) => setF("to", e.target.value)} />
                </label>
              </div>
            ) : null}
          </div>

          <div className="st-meta">
            <span aria-live="polite">{firstLoad ? "" : countText(list.rows.length, filtered, !!list.next)}</span>
            {filtered ? (
              <button type="button" className="st-link" onClick={clear}>
                Clear search and filters
              </button>
            ) : null}
            {list.loading && !firstLoad ? <Spinner size={16} /> : null}
          </div>

          {sel.size > 0 ? (
            <div className="st-bulk" role="region" aria-label="Selected files">
              <b>{sel.size} selected</b>
              {canBulkMove ? (
                <button type="button" className="z-btn sm pri" onClick={() => void bulkMove()} disabled={bulkBusy}>
                  {bulkBusy ? <Spinner size={16} tone="on-orange" /> : <ZIcon name="cloudUp" size={16} />}
                  Move to Drive
                </button>
              ) : null}
              <button type="button" className="z-btn sm" onClick={() => setConfirm("bulkstop")} disabled={!selRows.some((r) => r.file.state === "ok")}>
                <ZIcon name="stop" size={16} />
                Stop sharing
              </button>
              <button type="button" className="z-btn sm ghost st-bulk-x" onClick={() => setSel(new Set())}>
                Clear
              </button>
            </div>
          ) : null}

          {list.error && list.rows.length === 0 ? (
            <div className="z-card">
              <ErrorBlock title="We couldn't load your files" message={errorMessage(list.error)} onRetry={() => setTick((t) => t + 1)} />
            </div>
          ) : firstLoad ? (
            <div className="z-card st-table">
              <SkRows label="Loading files" rows={6} />
            </div>
          ) : noMatch ? (
            <div className="z-card st-empty">
              <span className="ic" aria-hidden="true">
                <ZIcon name="search" size={26} />
              </span>
              <h2>No file matches</h2>
              <p>Try a shorter name, or clear the filters. Files from direct chats and private tasks are never listed here.</p>
              <button type="button" className="z-btn" onClick={clear}>
                Clear search and filters
              </button>
            </div>
          ) : (
            <div className="z-card st-table">
              <div className="st-row st-hd" aria-hidden="true">
                <span />
                <span>File</span>
                <span className="st-c-by">From</span>
                <span>Shared in</span>
                <span>Where it is kept</span>
                <span>When</span>
                <span />
              </div>
              <ul className="st-list" aria-label="Files">
                {list.rows.map((r) => (
                  <FileRow
                    key={r.file.id}
                    row={r}
                    drive={drive}
                    ownerFirst={ownerFirst}
                    now={now}
                    selected={sel.has(r.file.id)}
                    onToggle={() => toggle(r.file.id)}
                    onOpen={() => setOpenId(r.file.id)}
                    onMove={() => void moveOne(r)}
                  />
                ))}
              </ul>
              {list.next ? (
                <div className="st-more">
                  <button type="button" className="z-btn" onClick={() => void loadMore()} disabled={list.loadingMore}>
                    {list.loadingMore ? <Spinner size={16} /> : null}
                    Show 50 more
                  </button>
                </div>
              ) : null}
            </div>
          )}
        </>
      )}

      {openRow ? (
        <FileDrawer
          row={openRow}
          drive={drive}
          ownerFirst={ownerFirst}
          now={now}
          trashable={canTrashRow(openRow, drive, imported, refused)}
          refusedText={refused.get(openRow.file.id) ?? (openRow.file.imported || imported.has(openRow.file.id) ? "You picked this file from your own Google Drive, so Zinwe won’t delete it there. Stop sharing it instead." : "")}
          onClose={() => setOpenId(null)}
          onShare={(mode) => openTarget(mode, "share")}
          onMove={() => void moveOne(openRow)}
          onStop={() => setConfirm("stop")}
          onTrash={() => setConfirm("trash")}
          setToast={setToast}
        />
      ) : null}

      {confirm ? (
        <StModal labelledBy="st-cf-h" onClose={closeConfirm}>
          {confirm === "stop" && openRow ? (
            <>
              <h2 id="st-cf-h">Stop sharing {openRow.file.name}?</h2>
              <p className="p">
                Nobody can open it in Zinwe any more, in every chat and task it was sent to.{" "}
                {openRow.sender.kind === "owner" ? "" : `${openRow.sender.name} sees “Stopped by ${ownerFirst || "you"}”. `}A file on Drive stays in your Google Drive.
              </p>
            </>
          ) : confirm === "trash" && openRow ? (
            <>
              <h2 id="st-cf-h">Delete {openRow.file.name} from Google Drive?</h2>
              <p className="p">Sharing stops for everyone and the file moves to the bin in your Google Drive. Google keeps it there for 30 days, then deletes it.</p>
            </>
          ) : (
            <>
              <h2 id="st-cf-h">Stop sharing {sel.size === 1 ? "1 file" : `${sel.size} files`}?</h2>
              <p className="p">Nobody can open them in Zinwe any more. The people who sent them see “Stopped by {ownerFirst || "you"}”. Files on Drive stay in your Google Drive.</p>
            </>
          )}
          {confirmErr ? (
            <p className="err" role="alert">
              {confirmErr}
            </p>
          ) : null}
          <div className="f">
            <button type="button" className="z-btn" onClick={closeConfirm} disabled={confirmBusy}>
              {confirm === "trash" ? "Keep the file" : "Keep sharing"}
            </button>
            <button type="button" className="z-btn red" onClick={() => void doConfirm()} disabled={confirmBusy}>
              {confirmBusy ? <Spinner size={16} tone="on-dark" /> : null}
              {confirm === "trash" ? "Delete from Drive" : "Stop sharing"}
            </button>
          </div>
        </StModal>
      ) : null}

      {target ? (
      <TargetSheet
        open
        mode={target.mode}
        title={target.purpose === "import" ? "Add from Google Drive" : target.mode === "task" ? "Add to a task" : "Send in a chat"}
        sub={target.purpose === "import" ? "Pick where the files go. Then pick them in your Google Drive (up to 20)." : openRow ? openRow.file.name : undefined}
        busy={targetBusy}
        error={targetErr}
        onPick={(t) => void onPickTarget(t)}
        onClose={() => {
          if (targetBusy) return;
          setTarget(null);
          setLeftover(null);
        }}
      />
      ) : null}
    </>
  );
}

function Intro({ enabled, starting, onConnect }: { enabled: boolean; starting: boolean; onConnect: () => void }): ReactElement {
  return (
    <section className="z-card st-intro" aria-labelledby="st-intro-h">
      <div className="st-intro-top">
        <span className="st-intro-ic" aria-hidden="true">
          <ZIcon name="cloudUp" size={26} />
        </span>
        <div className="t">
          <h2 id="st-intro-h">Connect Google Drive</h2>
          <p>Files your team shares then open on any device, even when the sender’s PC is off. Without Drive a file opens only while that PC is on.</p>
        </div>
        <button type="button" className="z-btn pri" onClick={onConnect} disabled={!enabled || starting}>
          {starting ? <Spinner size={16} tone="on-orange" /> : <ZIcon name="cloud" size={16} />}
          Connect Google Drive
        </button>
      </div>
      {!enabled ? <p className="st-intro-foot" role="note">Connecting Google Drive is switched off in Zinwe for the moment. Your files keep opening from the senders’ PCs.</p> : null}
      <div className="st-intro-cols">
        <div className="st-see">
          <h3>
            <ZIcon name="eye" size={16} />
            What Zinwe can see
          </h3>
          <ul>
            <li>Only the files Zinwe saves in your Drive, and files you pick yourself.</li>
            <li>One folder called “Zinwe”, with “Chat files” and “Task files” inside.</li>
            <li>Your Google email, so this page can show which account is connected.</li>
          </ul>
        </div>
        <div className="st-see">
          <h3>
            <ZIcon name="eyeOff" size={16} />
            What Zinwe can’t see
          </h3>
          <ul>
            <li>The rest of your Drive. Zinwe never lists, opens or changes it.</li>
            <li>Zinwe never shares a file with a Google account and never makes a share link.</li>
            <li>Files from direct chats and private tasks never go to Drive. They stay on the sender’s PC.</li>
          </ul>
        </div>
      </div>
      <p className="st-intro-foot">
        Only you, the owner, can connect. Google asks you to allow “See, edit, create and delete only the specific Google Drive files you use with this app”. You
        can disconnect any time. Files already in Drive stay yours.
      </p>
    </section>
  );
}

function Banners({ status, onDriveCount, starting, onConnect }: { status: DriveStatus; onDriveCount: number | null; starting: boolean; onConnect: () => void }): ReactElement | null {
  const email = status.google_email;
  const n = (count: number | null, one: string, many: string) => (count === null ? many.replace("{n} ", "") : (count === 1 ? one : many).replace("{n}", String(count)));
  const btn = (label: string, dark = true) => (
    <button type="button" className={`z-btn${dark ? " dark" : ""}`} onClick={onConnect} disabled={starting || !status.enabled}>
      {starting ? <Spinner size={16} tone={dark ? "on-dark" : undefined} /> : null}
      {label}
    </button>
  );
  if (status.state === "broken") {
    return (
      <div className="st-ban" data-tone="red" role="alert">
        <ZIcon name="cloudOff" size={20} />
        <div className="t">
          <b>Google Drive got disconnected</b>
          <span>
            Google stopped Zinwe’s access{email ? ` to ${email}` : ""}. {n(onDriveCount, "1 file on Drive can’t", "{n} files on Drive can’t")} be opened until you connect
            again. New files stay on the sender’s PC for now.
          </span>
        </div>
        <div className="a">{btn("Connect again")}</div>
      </div>
    );
  }
  if (status.state === "disconnected") {
    const count = onDriveCount ?? status.unreachable.files;
    return (
      <div className="st-ban" data-tone="grey">
        <ZIcon name="cloudOff" size={20} />
        <div className="t">
          <b>Google Drive isn’t connected</b>
          <span>
            {count > 0 ? `${count} ${count === 1 ? "file is" : "files are"} still in the Google Drive${email ? ` of ${email}` : ""}. Connect that account again to open them. ` : ""}
            New files stay on the sender’s PC.
          </span>
        </div>
        <div className="a">{btn("Connect Google Drive")}</div>
      </div>
    );
  }
  if (status.state === "connected" && status.unreachable.files > 0 && status.unreachable.google_email) {
    const u = status.unreachable;
    return (
      <div className="st-ban">
        <ZIcon name="info" size={20} />
        <div className="t">
          <b>
            {u.files} {u.files === 1 ? "file is" : "files are"} in the Google Drive of {u.google_email}
          </b>
          <span>
            Zinwe is now connected to {email ?? "another account"}. Connect {u.google_email} again to open the older files. Nothing was deleted.
          </span>
        </div>
        <div className="a">{btn("Connect that account", false)}</div>
      </div>
    );
  }
  return null;
}

function Tiles({ s, status, empty }: { s: StorageSummary; status: DriveStatus; empty: boolean }): ReactElement {
  const connected = status.state === "connected";
  const tiles: Array<[string, string, string]> = [];
  if (empty || s.totals.files === 0) {
    tiles.push(["All files", "0", "Nothing shared yet"], ["On Google Drive", status.state === "never" ? "Not connected" : "0", "Open anywhere"], ["On PCs", "0", "Open while that PC is on"]);
  } else {
    tiles.push(["All files", String(s.totals.files), sizeText(s.totals.bytes)]);
    if (status.state === "never") tiles.push(["On Google Drive", "Not connected", "Files can open anywhere once you connect"]);
    else tiles.push(["On Google Drive", String(s.on_drive.files), `${sizeText(s.on_drive.bytes)} · ${connected ? "open anywhere" : "can’t be opened now"}`]);
    const moving = connected && s.on_pcs.moving > 0 ? `${s.on_pcs.moving} moving to Drive` : "open while that PC is on";
    tiles.push(["On PCs", String(s.on_pcs.files), `${sizeText(s.on_pcs.bytes)} · ${moving}`]);
  }
  const quota = connected && s.google_quota && !empty ? quotaText(s.google_quota) : null;
  return (
    <div className="st-tiles">
      {tiles.map(([k, v, sub]) => (
        <div key={k} className="z-card st-tile">
          <span className="k">{k}</span>
          <b className={v.length > 4 ? "sm" : undefined}>{v}</b>
          <span className="s">{sub}</span>
        </div>
      ))}
      {quota ? (
        <div className="z-card st-tile st-quota">
          <span className="k">Space in Google Drive</span>
          {quota.pct !== null ? (
            <div className="st-meter" role="img" aria-label={quota.text}>
              <i style={{ width: `${quota.pct}%` }} />
            </div>
          ) : null}
          <span className="s">
            {quota.text}
            {status.google_email ? ` · ${status.google_email}` : ""}
          </span>
        </div>
      ) : null}
    </div>
  );
}

function FileRow({
  row,
  drive,
  ownerFirst,
  now,
  selected,
  onToggle,
  onOpen,
  onMove,
}: {
  row: StorageRow;
  drive: PageDrive;
  ownerFirst: string;
  now: number;
  selected: boolean;
  onToggle: () => void;
  onOpen: () => void;
  onMove: () => void;
}): ReactElement {
  const f = row.file;
  const kept = whereKept(row, drive, ownerFirst);
  const place = placeText(row.place);
  const also = alsoInText(row);
  const by = row.sender.kind === "owner" ? "You" : row.sender.name || f.sender_first || "Someone";
  return (
    <li className={`st-row${f.state === "ok" ? "" : " dim"}`} data-file={f.id}>
      <button type="button" className="z-box st-c-box" role="checkbox" aria-checked={selected} aria-label={`Select ${f.name}`} onClick={onToggle}>
        <ZIcon name="check" size={14} stroke={3} />
      </button>
      <button type="button" className="st-file st-c-file" aria-label={`Open ${f.name}`} onClick={onOpen}>
        <span className="st-fic" data-kind={f.kind} aria-hidden="true">
          <ZIcon name={KIND_ICON[f.kind] ?? "doc"} />
        </span>
        <span className="t">
          <b>{f.name}</b>
          <small>{sizeText(f.size)}</small>
        </span>
      </button>
      <span className="st-by st-c-by">
        <span className="z-av" aria-hidden="true">
          {row.sender.kind === "owner" ? initialsOf(row.sender.name || ownerFirst || "You") : initialsOf(by)}
        </span>
        <span>{by}</span>
      </span>
      <span className="st-place st-c-place">
        <b>{place.name}</b>
        <small>{place.kind}</small>
        {also ? <small>{also}</small> : null}
      </span>
      <span className="st-where st-c-where">
        <span className="st-pill" data-tone={kept.tone}>
          {kept.pill}
        </span>
        <small>{kept.sub}</small>
      </span>
      <span className="st-when st-c-when">{whenText(f.created_at, new Date(now))}</span>
      <span className="st-act st-c-act">
        {canMoveRow(row, drive) ? (
          <button type="button" className="z-btn sm" onClick={onMove}>
            Move to Drive
          </button>
        ) : null}
        <button type="button" className="z-ib" aria-label={`Open ${f.name}`} onClick={onOpen}>
          <ZIcon name="chevronRight" size={18} stroke={2} />
        </button>
      </span>
    </li>
  );
}

function FileDrawer({
  row,
  drive,
  ownerFirst,
  now,
  trashable,
  refusedText,
  onClose,
  onShare,
  onMove,
  onStop,
  onTrash,
  setToast,
}: {
  row: StorageRow;
  drive: PageDrive;
  ownerFirst: string;
  now: number;
  trashable: boolean;
  refusedText: string;
  onClose: () => void;
  onShare: (mode: TargetMode) => void;
  onMove: () => void;
  onStop: () => void;
  onTrash: () => void;
  setToast: (t: string) => void;
}): ReactElement {
  const f = row.file;
  const kept = whereKept(row, drive, ownerFirst);
  const place = placeText(row.place);
  const also = alsoInText(row);
  const by = row.sender.kind === "owner" ? "You" : row.sender.name || f.sender_first || "Someone";
  const live = f.state === "ok";
  const onDrive = onConnectedDrive(row, drive);
  const [menu, setMenu] = useState(false);
  const [thumb, setThumb] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>("button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (document.querySelector(".zn-sheet-wrap, .st-modal")) return; // a sheet or confirm on top closes first
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      back?.focus?.();
    };
  }, [onClose]);

  useEffect(() => {
    if (!f.thumb_url || f.kind !== "image" || f.state !== "ok") return;
    const ctl = new AbortController();
    let url: string | null = null;
    fetchThumb(f.thumb_url, ctl.signal).then(
      (blob) => {
        url = URL.createObjectURL(blob);
        setThumb(url);
      },
      () => undefined,
    );
    return () => {
      ctl.abort();
      if (url) URL.revokeObjectURL(url);
      setThumb(null);
    };
  }, [f.thumb_url, f.kind, f.state]);

  const download = async () => {
    setDownloading(true);
    try {
      const t = await getFileTicket(f.id, { fresh: true });
      nativeDownload(t.url, f.name);
    } catch (e) {
      setToast(errorDetail(e) || errorMessage(e));
    } finally {
      setDownloading(false);
    }
  };

  return (
    <>
      <button type="button" className="st-scrim" aria-label="Close the preview" tabIndex={-1} onClick={onClose} />
      <aside ref={ref} className="st-drawer" role="dialog" aria-modal="true" aria-labelledby="st-dr-h">
        <div className="dh">
          <h2 id="st-dr-h">{f.name}</h2>
          <button type="button" className="z-ib" aria-label="Close" onClick={onClose}>
            <ZIcon name="close" size={20} stroke={2} />
          </button>
        </div>
        <div className="db">
          <div className="st-prev" role="img" aria-label={thumb ? `Preview of ${f.name}` : `${f.name}, no preview`}>
            {thumb ? (
              <img src={thumb} alt="" />
            ) : (
              <>
                <ZIcon name={KIND_ICON[f.kind] ?? "doc"} size={30} />
                <small>{f.kind === "image" && f.state === "ok" && f.thumb_url ? <Sk w={80} h={10} /> : "No preview"}</small>
              </>
            )}
          </div>
          <dl className="st-dl">
            <div>
              <dt>Size</dt>
              <dd>{sizeText(f.size)}</dd>
            </div>
            <div>
              <dt>From</dt>
              <dd>
                {by}
                {f.created_at ? ` · ${whenText(f.created_at, new Date(now))}` : ""}
              </dd>
            </div>
            <div>
              <dt>Shared in</dt>
              <dd>
                {place.name} <small>{place.kind}</small>
                {also ? <small className="blk">{also}</small> : null}
              </dd>
            </div>
            <div>
              <dt>Kept</dt>
              <dd>
                <span className="st-pill" data-tone={kept.tone}>
                  {kept.pill}
                </span>
                <small className="blk">{kept.sub}</small>
              </dd>
            </div>
          </dl>
          {onDrive && f.drive_url ? (
            <a className="st-ext" href={f.drive_url} target="_blank" rel="noopener noreferrer">
              <ZIcon name="external" size={16} />
              Open in Google Drive
            </a>
          ) : null}
        </div>
        <div className="df">
          {live ? (
            <>
              {f.opens !== "no" ? (
                <button type="button" className="z-btn dark" onClick={() => void download()} disabled={downloading}>
                  {downloading ? <Spinner size={16} tone="on-dark" /> : <ZIcon name="download" size={16} />}
                  Download
                </button>
              ) : null}
              {onDrive ? (
                <span className="st-sharewrap">
                  <button type="button" className="z-btn" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)}>
                    <ZIcon name="share" size={16} />
                    Share
                  </button>
                  {menu ? (
                    <div className="st-menu" role="menu">
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMenu(false);
                          onShare("chat");
                        }}
                      >
                        <ZIcon name="chat" />
                        Send in a chat
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMenu(false);
                          onShare("task");
                        }}
                      >
                        <ZIcon name="tasks" />
                        Add to a task
                      </button>
                    </div>
                  ) : null}
                </span>
              ) : null}
              {canMoveRow(row, drive) ? (
                <button type="button" className="z-btn" onClick={onMove}>
                  <ZIcon name="cloudUp" size={16} />
                  Move to Drive
                </button>
              ) : null}
              <button type="button" className="z-btn danger" onClick={onStop}>
                <ZIcon name="stop" size={16} />
                Stop sharing
              </button>
            </>
          ) : null}
          {trashable ? (
            <button type="button" className="z-btn danger" onClick={onTrash}>
              <ZIcon name="trash" size={16} />
              Delete from Drive
            </button>
          ) : null}
          {onDrive && !trashable && refusedText ? (
            <p className="st-note" role="note">
              {refusedText}
            </p>
          ) : null}
        </div>
      </aside>
    </>
  );
}
