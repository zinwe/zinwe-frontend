import { useState, type ReactElement } from "react";
import { errorMessage, fileTypeOf, formatSize, previewOf } from "../../lib/api";
import { AttachButton, SendTray, TypeIcon, useDownload } from "../chat/ChatFiles";
import { useFileSharing } from "../chat/fileSharing";
import { useAttach, type Attach } from "../chat/useAttach";
import { DriveIcon } from "../chat/DrivePicker";
import { useFileState, useUpload } from "../chat/driveStore";
import { personIn, type Directory, type TTask } from "./engine";
import { IcClose, type Say } from "./parts";
import { FILES_ADD_HINT, FILES_EMPTY_HINT, FILES_FULL, FILES_HINT, FILES_HINT_DRIVE, fileLine, fileOpenable, filesHead, onDrive, roomForFiles, taskFilesOf, TASK_FILES_MAX, type TaskFile } from "./taskFileModel";
import type { TeamTasks } from "./useTeamTasks";

/** The person who added a member's file: their first name, and whether their PC is known to be off. */
function adderOf(f: TaskFile, dir: Directory): { first: string; off: boolean } {
  if (f.addedBy === "owner") return { first: "", off: false };
  const p = f.byMemberId != null ? personIn(dir, `m${f.byMemberId}`) : null;
  const known = p && p.memberId != null;
  return { first: known ? p.first : (f.sender?.first_name ?? ""), off: known ? p.pc === "offline" : false };
}

/**
 * One file of a task: icon, name, "2.4 MB · from you · Opens while Zinwe is open here", Open and ✕. Open asks the
 * relay for a ticket and checks the holder is there (the v1.5 download); a PC that is off shows "Waiting for Priya's
 * PC…" and Open carries on by itself when it is back.
 */
function FileRow({ f: held, dir, canRemove, busy, onRemove, onGone }: { f: TaskFile; dir: Directory; canRemove: boolean; busy: boolean; onRemove: () => void; onGone: () => void }): ReactElement {
  // v1.8 (U7): a newer file state from a live event wins (`state_at`); this browser's own Drive upload shows its %.
  const live = useFileState(held);
  const f: TaskFile = live === held ? held : { ...held, ...live };
  const up = useUpload(f.id);
  const who = adderOf(f, dir);
  const dl = useDownload(f, who.first, false, onGone);
  const open = fileOpenable(f);
  const type = fileTypeOf(f.name, f.mime);
  const inline = previewOf(f) !== null;
  const press = () => (inline ? dl.openTab() : void dl.download());
  return (
    <div className="tf-file" data-state={f.state}>
      <TypeIcon type={type} size={34} />
      <span className="tf-file__t">
        <b title={f.name}>
          {onDrive(f) ? (
            <span className="tf-drive">
              <DriveIcon size={11} />
              Drive
            </span>
          ) : null}{" "}
          {f.name}
        </b>
        <small data-off={who.off || !open ? "true" : "false"}>
          {open ? <i aria-hidden="true" /> : null}
          {fileLine(f, who)}
        </small>
        {up?.s === "uploading" ? (
          <small className="tf-file__note" role="status">
            Uploading to Drive {Math.round(up.progress * 100)}%
            <span className="fs-bar">
              <i style={{ width: `${Math.round(up.progress * 100)}%` }} />
            </span>
          </small>
        ) : null}
        {dl.view.note ? (
          <small className="tf-file__note" data-kind={dl.view.noteKind} role={dl.view.noteKind === "error" ? "alert" : "status"}>
            {dl.view.note}
          </small>
        ) : null}
      </span>
      <button type="button" className="tv-btn sm tf-open" disabled={!open || dl.view.disabled} aria-label={`Open ${f.name}`} onClick={press}>
        {dl.view.ring !== null ? "Opening…" : "Open"}
      </button>
      {canRemove ? (
        <button type="button" className="tf-x" aria-label={`Remove ${f.name}`} title="Remove" disabled={busy} onClick={onRemove}>
          <IcClose size={14} sw={2.2} />
        </button>
      ) : null}
    </div>
  );
}

/** The picks, limited to the room a task has left (20 files). */
function limited(attach: Attach, room: number, say: Say): Attach {
  return {
    ...attach,
    add: (files) => {
      const free = Math.max(0, room - attach.items.length);
      if (files.length > free) say(FILES_FULL);
      if (free > 0) attach.add(files.slice(0, free));
    },
  };
}

/**
 * The panel's "Files · n" strip (board DashTasks files): the files with their Open and ✕, "Add files" (the v1.5 attach
 * menu and send tray; each file is kept in this browser, registered, then attached), and the line that says where
 * files live. A finished task shows the strip without Add and ✕.
 */
export function TaskFilesSection({ task: t, team, say, closed }: { task: TTask; team: TeamTasks; say: Say; closed: boolean }): ReactElement | null {
  const files = taskFilesOf(t.raw);
  const sharing = useFileSharing();
  const room = roomForFiles(files);
  // v1.8 (U6): files for this task (`target` task); "From Drive" picks attach with `file_ref`. No videos (L38).
  const attach = useAttach({ route: "owner", target: { kind: "task", id: t.id }, forTask: true, maxFiles: Math.max(1, room) });
  const [busy, setBusy] = useState(false);
  const canAdd = !closed && sharing && room > 0;
  if (!files.length && !canAdd && !attach.has) return null;

  const attachAll = async () => {
    const done = await attach.send(async (fileId, _c, _l, _n, ref) => team.act.attach(t.id, fileId, ref), { caption: "", chat: `Task: ${t.title}` });
    if (done) say(done.length === 1 ? "Added 1 file." : `Added ${done.length} files.`);
  };
  const remove = async (f: TaskFile) => {
    if (busy) return;
    setBusy(true);
    try {
      await team.act.detach(t.id, f.id);
      say(`Removed ${f.name}.`);
    } catch (err) {
      say(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const gone = () => team.reload();

  return (
    <section className="tv-sec" aria-label="Files">
      <span className="tv-sec__h">{filesHead(files.length)}</span>
      {files.length ? (
        <div className="tf-files">
          {files.map((f) => (
            <FileRow key={f.id} f={f} dir={team.dir} canRemove={!closed} busy={busy} onRemove={() => void remove(f)} onGone={gone} />
          ))}
        </div>
      ) : null}
      {attach.has ? (
        <>
          <SendTray attach={attach} onRetry={() => void attachAll()} />
          <div className="tf-trayrow">
            <button type="button" className="tv-btn sm pri" disabled={attach.busy || attach.blocksSend} onClick={() => void attachAll()}>
              {attach.busy ? "Adding…" : attach.items.length === 1 ? "Add 1 file to the task" : `Add ${attach.items.length} files to the task`}
            </button>
            {!attach.busy ? (
              <button type="button" className="tv-btn sm" onClick={() => attach.items.forEach((it) => attach.remove(it.key))}>
                Cancel
              </button>
            ) : null}
          </div>
        </>
      ) : canAdd ? (
        <>
          <SendTray attach={attach} onRetry={() => void attachAll()} />
          <AttachButton attach={limited(attach, room, say)} className="tf-add" label="Add files" size={15} />
        </>
      ) : null}
      <p className="tf-hint">{attach.driveOn ? FILES_HINT_DRIVE : files.length ? FILES_HINT : FILES_EMPTY_HINT}</p>
      {!closed && room === 0 ? <p className="tf-hint">{FILES_FULL}</p> : null}
    </section>
  );
}

export interface ReadyFile {
  id: string;
  name: string;
  size: number;
  mime: string;
  /** v1.8: a Drive file picked "From Drive" (sent in `attachment_refs`). */
  ref?: boolean;
}

/**
 * The sheet's "Files (optional)" field: pick files, they wait in the tray; Send keeps each in this browser, registers it
 * and sends the task with `attachment_ids`. A file that was registered but whose task didn't go through stays in
 * `ready`, so a retry sends it again without picking twice.
 */
export function FilesField({ attach, ready, onUnready, onRetry, say }: { attach: Attach; ready: readonly ReadyFile[]; onUnready: (id: string) => void; onRetry: () => void; say: Say }): ReactElement | null {
  const sharing = useFileSharing();
  const room = Math.max(0, TASK_FILES_MAX - ready.length);
  if (!sharing && !attach.has && !ready.length) return null;
  const rows = ready.map((r) => ({ ...r, type: fileTypeOf(r.name, r.mime) }));
  return (
    <div className="tv-fld">
      <span className="tv-lab">
        Files <span style={{ fontWeight: 400, color: "#6B6B6B" }}>(optional)</span>
      </span>
      {rows.length ? (
        <div className="tf-files">
          {rows.map((r) => (
            <div key={r.id} className="tf-file">
              <TypeIcon type={r.type} size={34} />
              <span className="tf-file__t">
                <b title={r.name}>
                  {r.ref ? (
                    <span className="tf-drive">
                      <DriveIcon size={11} />
                      Drive
                    </span>
                  ) : null}{" "}
                  {r.name}
                </b>
                <small>{r.ref ? `${formatSize(r.size)} · Opens anywhere` : formatSize(r.size)}</small>
              </span>
              <button type="button" className="tf-x" aria-label={`Remove ${r.name}`} title="Remove" onClick={() => onUnready(r.id)}>
                <IcClose size={14} sw={2.2} />
              </button>
            </div>
          ))}
        </div>
      ) : null}
      <SendTray attach={attach} onRetry={onRetry} />
      {sharing && !attach.has && room > 0 ? <AttachButton attach={limited(attach, room, say)} className="tf-add" label={ready.length ? "Add more" : "Add files"} size={15} /> : null}
      <p className="tf-hint">{attach.driveOn ? FILES_HINT_DRIVE : FILES_ADD_HINT}</p>
    </div>
  );
}
