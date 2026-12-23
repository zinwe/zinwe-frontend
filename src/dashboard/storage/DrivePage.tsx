import { useCallback, useState, type ReactElement } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { usePageMeta } from "../../hooks/usePageMeta";
import { ApiError, errorCode, errorMessage } from "../../lib/api";
import {
  dayText,
  disconnectDrive,
  loadStorageSummary,
  MAX_OVER_MB,
  MAX_RULES,
  mbProblem,
  MODE_COPY,
  newRuleRow,
  RULE_KIND_LABEL,
  ruleErrors,
  rulesFromRows,
  ruleSentence,
  rowsFromRules,
  sameRules,
  saveDriveRules,
  sizeText,
  startDriveConnect,
  type DriveRules,
  type DriveStatus,
  type RuleKind,
  type RuleRow,
  type RuleThen,
  type StorageSummary,
} from "../../lib/api/drive";
import { PageHead } from "../shell/PageHead";
import { ErrorBlock, SkTiles, Spinner, ZToast } from "../ui/States";
import { ZIcon } from "../ui/ZIcon";
import { useResource } from "../useResource";
import { setDriveStatus, useDriveStatus, useDriveStatusPoll } from "./driveStore";
import { StModal } from "./StModal";
import "../../styles/dash13/storage.css";

const KIND_OPTIONS: Array<RuleKind | "any"> = ["any", "video", "image", "document", "audio", "file"];
const THEN_LABEL: Record<RuleThen, string> = { pc: "stay on the PC", drive: "go to Google Drive", ask: "ask each time" };
const STATE_PILL: Record<DriveStatus["state"], { tone: string; text: string }> = {
  connected: { tone: "ok", text: "Connected" },
  broken: { tone: "red", text: "Disconnected by Google" },
  disconnected: { tone: "", text: "Not connected" },
  never: { tone: "", text: "Not connected" },
};

/** /app/storage/drive (FILE-02 + FILE-01 disconnect; board DashStorageDrive). */
export default function DrivePage(): ReactElement {
  usePageMeta({ title: "Google Drive and upload rules — Zinwe", description: "Which Google Drive holds your team’s files, and which new files go there.", noindex: true });
  const { status, error: statusError, reload: reloadStatus } = useDriveStatus();
  useDriveStatusPoll(60_000);
  const summaryLoad = useCallback((signal: AbortSignal) => loadStorageSummary(signal), []);
  const summary = useResource<StorageSummary>(summaryLoad);
  const [toast, setToast] = useState("");

  if (status === null) return <Navigate to="/app" replace />;
  return (
    <div className="zst zst-ov" style={{ display: "contents" }}>
      <PageHead
        label={
          <Link className="st-crumb" to="/app/storage">
            <ZIcon name="chevronLeft" size={14} stroke={2.2} />
            Storage
          </Link>
        }
        title="Google Drive and upload rules"
        lede="Which Google Drive holds your team’s files, and which new files go there."
      />
      {status === undefined ? (
        statusError !== undefined ? (
          <div className="z-card">
            <ErrorBlock title="We couldn't load Google Drive" message={errorMessage(statusError)} onRetry={() => void reloadStatus()} />
          </div>
        ) : (
          <SkTiles count={2} label="Loading Google Drive" />
        )
      ) : status.state === "never" ? (
        <Navigate to="/app/storage" replace />
      ) : (
        <div className="sd-wrap">
          <AccountCard status={status} summary={summary.data} setToast={setToast} />
          <RulesCard rules={status.rules} onSaved={(rules) => setDriveStatus({ ...status, rules })} />
        </div>
      )}
      {toast ? <ZToast text={toast} onDone={() => setToast("")} ms={6000} /> : null}
    </div>
  );
}

function AccountCard({ status, summary, setToast }: { status: DriveStatus; summary: StorageSummary | undefined; setToast: (t: string) => void }): ReactElement {
  const navigate = useNavigate();
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [starting, setStarting] = useState(false);
  const pill = STATE_PILL[status.state];
  const files = summary?.on_drive.files ?? null;
  const line = [
    status.connected_by && status.connected_at ? `Connected by ${status.connected_by.name} on ${dayText(status.connected_at)}` : "",
    files !== null ? `${files} ${files === 1 ? "file" : "files"}` : "",
    summary ? sizeText(summary.on_drive.bytes) : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const disconnect = async () => {
    setBusy(true);
    setErr("");
    try {
      setDriveStatus(await disconnectDrive());
      setAsk(false);
      navigate("/app/storage");
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const reconnect = async () => {
    setStarting(true);
    try {
      window.location.assign(await startDriveConnect());
    } catch (e) {
      setStarting(false);
      setToast(errorCode(e) === "drive_off" ? "Connecting Google Drive is switched off in Zinwe for the moment. Please try again later." : errorMessage(e));
    }
  };

  return (
    <section className="z-card sd-card" aria-labelledby="sd-acc-h">
      <div className="sd-acc">
        <span className="sd-acc-ic" aria-hidden="true">
          <ZIcon name="cloud" size={24} />
        </span>
        <div className="t">
          <h2 id="sd-acc-h">
            {status.google_email ?? "Google Drive"}{" "}
            <span className="st-pill" data-tone={pill.tone}>
              {status.state === "connected" ? <ZIcon name="check" size={12} stroke={3} /> : null}
              {pill.text}
            </span>
          </h2>
          {line ? <p>{line}</p> : null}
        </div>
        {status.state === "connected" ? (
          <button type="button" className="z-btn danger" onClick={() => setAsk(true)}>
            Disconnect
          </button>
        ) : (
          <button type="button" className="z-btn dark" onClick={() => void reconnect()} disabled={starting || !status.enabled}>
            {starting ? <Spinner size={16} tone="on-dark" /> : null}
            {status.state === "broken" ? "Connect again" : "Connect Google Drive"}
          </button>
        )}
      </div>
      <dl className="sd-dl">
        {status.folder ? (
          <div>
            <dt>Folder</dt>
            <dd>
              <a className="sd-ext" href={status.folder.url} target="_blank" rel="noopener noreferrer">
                <ZIcon name="storage" size={16} />
                {status.folder.name}
                <ZIcon name="external" size={14} />
              </a>
              <small>Opens in Google Drive. Inside: “Chat files” and “Task files”.</small>
            </dd>
          </div>
        ) : null}
        <div>
          <dt>What Zinwe sees</dt>
          <dd>Only the files it saved in this folder, and files you picked yourself. Never the rest of your Drive.</dd>
        </div>
        <div>
          <dt>Who can open a file</dt>
          <dd>The same people who can open it in Zinwe. Zinwe never shares a file with a Google account and never makes a share link.</dd>
        </div>
      </dl>
      {ask ? (
        <StModal labelledBy="sd-dc-h" onClose={() => (busy ? undefined : setAsk(false))}>
          <h2 id="sd-dc-h">Disconnect Google Drive?</h2>
          <p className="p">Zinwe gives up its access{status.google_email ? ` to ${status.google_email}` : ""}.</p>
          <ul className="sd-list">
            <li>{files !== null ? `${files} ${files === 1 ? "file stays" : "files stay"}` : "Your files stay"} in your Google Drive. They are yours.</li>
            <li>Nobody can open them in Zinwe until you connect this same account again.</li>
            <li>New files stay on the sender’s PC. Phones and the web app for members can’t send files.</li>
            <li>Your upload rules are kept.</li>
          </ul>
          {err ? (
            <p className="err" role="alert">
              {err}
            </p>
          ) : null}
          <div className="f">
            <button type="button" className="z-btn" onClick={() => setAsk(false)} disabled={busy}>
              Keep connected
            </button>
            <button type="button" className="z-btn red" onClick={() => void disconnect()} disabled={busy}>
              {busy ? <Spinner size={16} tone="on-dark" /> : null}
              Disconnect
            </button>
          </div>
        </StModal>
      ) : null}
    </section>
  );
}

function RulesCard({ rules, onSaved }: { rules: DriveRules; onSaved: (r: DriveRules) => void }): ReactElement {
  const [mode, setMode] = useState<RuleThen>(rules.mode);
  const [rows, setRows] = useState<RuleRow[]>(() => rowsFromRules(rules.rules));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [formErr, setFormErr] = useState<string[]>([]);
  const [rowErr, setRowErr] = useState<Record<number, string>>({});

  // A newer copy from the server (another tab, a save) replaces an untouched editor.
  const [base, setBase] = useState(rules);
  const [seen, setSeen] = useState(rules);
  if (rules !== seen) {
    setSeen(rules);
    if (rules.version !== base.version || rules.mode !== base.mode) {
      if (sameRules(base, mode, rows)) {
        setMode(rules.mode);
        setRows(rowsFromRules(rules.rules));
      }
      setBase(rules);
    }
  }

  const clean = sameRules(base, mode, rows);
  const invalid = rulesFromRows(rows) === null;
  const touch = () => {
    setSaved(false);
    setFormErr([]);
  };
  const upd = (key: number, patch: Partial<RuleRow>) => {
    touch();
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
    setRowErr({});
  };
  const reset = () => {
    setMode(base.mode);
    setRows(rowsFromRules(base.rules));
    setFormErr([]);
    setRowErr({});
    setSaved(false);
  };
  const save = async () => {
    const list = rulesFromRows(rows);
    if (!list) return;
    setSaving(true);
    setFormErr([]);
    setRowErr({});
    try {
      const next = await saveDriveRules(mode, list);
      setBase(next);
      setMode(next.mode);
      setRows(rowsFromRules(next.rules));
      setSaved(true);
      onSaved(next);
    } catch (e) {
      if (e instanceof ApiError && e.kind === "validation") {
        const r = ruleErrors(e.fieldErrors);
        setRowErr(r.rows);
        setFormErr(r.form.length ? r.form : Object.keys(r.rows).length ? [] : [e.message]);
      } else setFormErr([errorMessage(e)]);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="z-card sd-card" aria-labelledby="sd-rules-h">
      <h2 id="sd-rules-h" className="sd-h2">
        Upload rules
      </h2>
      <p className="sd-p">Where a new file goes when someone shares it in a group chat or on a task.</p>
      <div className="sd-modes" role="radiogroup" aria-label="Where new files go">
        {MODE_COPY.map((m) => (
          <button
            key={m.mode}
            type="button"
            className="sd-mode"
            role="radio"
            aria-checked={mode === m.mode}
            onClick={() => {
              touch();
              setMode(m.mode);
            }}
          >
            <span className="z-radio" aria-hidden="true" />
            <span className="t">
              <b>{m.label}</b>
              <small>{m.sub}</small>
            </span>
          </button>
        ))}
      </div>

      <h3 className="sd-h3">
        Exceptions <small>The first rule that fits a file wins. Up to {MAX_RULES} rules.</small>
      </h3>
      {rows.length ? (
        <ul className="sd-rules">
          {rows.map((r, i) => {
            const n = i + 1;
            const problem = mbProblem(r.mb) || rowErr[i] || "";
            return (
              <li key={r.key} className="sd-rule" data-rule={n}>
                <span className="sd-n" aria-hidden="true">
                  {n}
                </span>
                <select
                  className="z-in sd-s1"
                  aria-label={`Rule ${n}: type of file`}
                  value={r.kind}
                  onChange={(e) => {
                    const v = e.target.value as RuleRow["kind"];
                    upd(r.key, { kind: v, kinds: v === "any" || v === "several" ? r.kinds : [v] });
                  }}
                >
                  {r.kind === "several" ? <option value="several">{r.kinds.map((k) => RULE_KIND_LABEL[k]).join(", ")}</option> : null}
                  {KIND_OPTIONS.map((k) => (
                    <option key={k} value={k}>
                      {RULE_KIND_LABEL[k]}
                    </option>
                  ))}
                </select>
                <span className="sd-w">over</span>
                <span className="sd-mb">
                  <input
                    className="z-in"
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    maxLength={6}
                    aria-label={`Rule ${n}: size in MB`}
                    aria-invalid={problem ? true : undefined}
                    placeholder="Any size"
                    value={r.mb}
                    onChange={(e) => upd(r.key, { mb: e.target.value.replace(/[^\d]/g, "") })}
                  />
                  <span aria-hidden="true">MB</span>
                </span>
                <select className="z-in sd-s2" aria-label={`Rule ${n}: what happens`} value={r.then} onChange={(e) => upd(r.key, { then: e.target.value as RuleThen })}>
                  {(["pc", "drive", "ask"] as const).map((t) => (
                    <option key={t} value={t}>
                      {THEN_LABEL[t]}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="z-ib"
                  aria-label={`Remove rule ${n}`}
                  onClick={() => {
                    touch();
                    setRowErr({});
                    setRows((rs) => rs.filter((x) => x.key !== r.key));
                  }}
                >
                  <ZIcon name="trash" />
                </button>
                <p className={`sd-say${problem ? " err" : ""}`} role={problem ? "alert" : undefined}>
                  {problem || ruleSentence(r)}
                </p>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="sd-p" style={{ margin: "0 0 12px" }}>
          No exceptions. Every new file follows the choice above.
        </p>
      )}
      {rows.length < MAX_RULES ? (
        <button
          type="button"
          className="z-btn sm"
          onClick={() => {
            touch();
            setRows((rs) => [...rs, newRuleRow(rs)]);
          }}
        >
          <ZIcon name="plus" size={16} stroke={2.2} />
          Add a rule
        </button>
      ) : (
        <p className="sd-p">That’s the most rules there can be ({MAX_RULES}). Remove one to add another.</p>
      )}

      <div className="sd-fixed">
        <p>
          <ZIcon name="lock" size={16} />
          <span>
            <b>Always on the sender’s PC:</b> files in direct chats and on private tasks. You can never reach those, so they never go to your Drive.
          </span>
        </p>
        <p>
          <ZIcon name="mic" size={16} />
          <span>
            <b>Voice notes never ask.</b> They go to Drive, or stay on the PC when a rule says so.
          </span>
        </p>
        <p>
          <ZIcon name="info" size={16} />
          <span>
            <b>Phones and the web app for members can’t keep a file.</b> There “ask each time” sends to Drive, and a file that must stay on a PC has to be sent from the PC.
          </span>
        </p>
      </div>

      <div className="sd-save">
        {saved && clean ? (
          <span className="sd-ok" role="status">
            <ZIcon name="check" size={16} stroke={2.6} />
            Saved. New files follow these rules now.
          </span>
        ) : formErr.length ? (
          <span className="sd-bad" role="alert">
            {formErr.join(" ")}
          </span>
        ) : !clean ? (
          <span className="z-hint">{invalid ? `Fix the size: a whole number from 1 to ${MAX_OVER_MB.toLocaleString("en-US")} MB, or leave it empty.` : "You have changes that aren’t saved."}</span>
        ) : null}
        <button type="button" className="z-btn" onClick={reset} disabled={clean || saving}>
          Undo changes
        </button>
        <button type="button" className="z-btn pri" onClick={() => void save()} disabled={clean || invalid || saving}>
          {saving ? <Spinner size={16} tone="on-orange" /> : null}
          Save rules
        </button>
      </div>
    </section>
  );
}
