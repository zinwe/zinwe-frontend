import { useEffect, useState, type ReactElement } from "react";
import { Link } from "react-router-dom";
import { errorCode, errorMessage } from "../../lib/api";
import {
  clearPending,
  connectErrorCard,
  finishDriveConnect,
  peekDriveConnect,
  peekFailure,
  rowsFromRules,
  ruleSentence,
  type DriveStatus,
} from "../../lib/api/drive";
import { Spinner } from "../ui/States";
import { ZIcon } from "../ui/ZIcon";
import { setDriveStatus } from "./driveStore";

function session(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** The finish refusals that end the step (everything else keeps the Connect button for another tap). */
const ENDING = new Set(["pending_expired", "not_your_pending", "drive_off", "off"]);


/**
 * Board DashDriveConnect "Confirm here" (C48(a), v18 §3.3 step 3): the Google account comes from `peek` (which
 * consumes nothing); only the owner's tap on Connect calls `finish`. Nothing is connected before that tap.
 */
export function FinishCard({
  pending,
  companyName,
  onError,
  onDone,
}: {
  pending: string;
  companyName: string;
  onError: (code: string) => void;
  onDone: (status: DriveStatus) => void;
}): ReactElement {
  // undefined = asking, string = the account to name, null = peek failed (see peekErr).
  const [email, setEmail] = useState<string | null | undefined>(undefined);
  const [peekErr, setPeekErr] = useState("");
  const [peekTry, setPeekTry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    const ctl = new AbortController();
    peekDriveConnect(pending, ctl.signal).then(
      (e) => {
        if (ctl.signal.aborted) return;
        if (e) setEmail(e);
        else {
          setEmail(null);
          setPeekErr("We couldn’t check which Google account this is.");
        }
      },
      (e: unknown) => {
        if (ctl.signal.aborted) return;
        const what = peekFailure(e);
        if ("end" in what) {
          clearPending(session());
          onError(what.end);
        } else {
          setEmail(null);
          setPeekErr(`We couldn’t check which Google account this is. ${errorMessage(e)}`);
        }
      },
    );
    return () => ctl.abort();
  }, [pending, onError, peekTry]);

  const retryPeek = () => {
    setEmail(undefined);
    setPeekErr("");
    setPeekTry((n) => n + 1);
  };

  const connect = async () => {
    setBusy(true);
    setErr("");
    try {
      const status = await finishDriveConnect(pending);
      clearPending(session());
      setDriveStatus(status);
      onDone(status);
    } catch (e) {
      const code = errorCode(e);
      if (ENDING.has(code) || (e as { status?: number }).status === 403) {
        clearPending(session());
        onError(code || "not_your_pending");
      } else setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const cancel = () => clearPending(session());

  return (
    <section className="z-card dc-card" aria-labelledby="dc-h" aria-busy={email === undefined}>
      <ol className="dc-steps" aria-label="Steps">
        <li data-done="true">
          <ZIcon name="check" size={14} stroke={3} />
          Allowed at Google
        </li>
        <li aria-current="step">
          <span>2</span>Confirm here
        </li>
      </ol>
      <span className="dc-ic" aria-hidden="true">
        <ZIcon name="cloud" size={28} />
      </span>
      {email === undefined ? (
        <h2 id="dc-h">
          <span className="st-sr">Checking the Google account…</span>
          <span className="dc-sk" aria-hidden="true" />
        </h2>
      ) : email ? (
        <h2 id="dc-h">{`Connect ${email} to ${companyName}?`}</h2>
      ) : (
        <h2 id="dc-h">{`Connect a Google account to ${companyName}`}</h2>
      )}
      <p className="dc-p">Check that this is the right Google account. Your team’s shared files will be saved in its Drive.</p>
      <ul className="dc-list">
        <li>
          <ZIcon name="storage" />
          <span>Zinwe makes one folder called “Zinwe” and saves files only there.</span>
        </li>
        <li>
          <ZIcon name="eyeOff" />
          <span>Zinwe can’t see, open or change anything else in this Drive.</span>
        </li>
        <li>
          <ZIcon name="lock" />
          <span>Files from direct chats and private tasks never go to Drive.</span>
        </li>
        <li>
          <ZIcon name="stop" />
          <span>You can disconnect any time. Files already in Drive stay yours.</span>
        </li>
      </ul>
      {peekErr ? (
        <div className="dc-peek" role="alert">
          <p className="dc-err">{peekErr} Nothing is connected until it can be checked.</p>
          <button type="button" className="z-btn sm" onClick={retryPeek}>
            Try again
          </button>
        </div>
      ) : null}
      {err ? (
        <p className="dc-err" role="alert">
          {err}
        </p>
      ) : null}
      <div className="dc-f">
        <Link className="z-btn" to="/app/storage" replace onClick={cancel}>
          Cancel
        </Link>
        <button type="button" className={`z-btn pri${busy ? " is-busy" : ""}`} onClick={() => void connect()} disabled={busy || !email}>
          {busy ? <Spinner size={16} tone="on-orange" /> : null}
          {busy ? "Connecting…" : "Connect"}
        </button>
      </div>
      <p className="dc-foot">Nothing is connected until you tap Connect. This step is open for 10 minutes.</p>
    </section>
  );
}

export function DoneCard({ status, onClose }: { status: DriveStatus; onClose: () => void }): ReactElement {
  const first = status.rules.rules.length ? ruleSentence(rowsFromRules(status.rules.rules)[0]) : "";
  return (
    <section className="z-card dc-card" aria-labelledby="dc-h" role="status">
      <span className="dc-ic" data-tone="ok" aria-hidden="true">
        <ZIcon name="check" size={28} stroke={2.4} />
      </span>
      <h2 id="dc-h">Google Drive is connected</h2>
      <p className="dc-p">
        New files in group chats and on tasks now go to the “Zinwe” folder{status.google_email ? ` of ${status.google_email}` : ""}.
        {first ? ` ${first} You can change that in the upload rules.` : ""}
      </p>
      <p className="dc-p">Older files stay on their PCs until you choose “Move to Drive” on the Storage page.</p>
      <div className="dc-f">
        <Link className="z-btn" to="/app/storage/drive">
          See upload rules
        </Link>
        <button type="button" className="z-btn pri" onClick={onClose}>
          Go to Storage
        </button>
      </div>
    </section>
  );
}

export function ConnectErrorCardView({
  code,
  busy,
  onRetry,
  onBack,
}: {
  code: string;
  busy: boolean;
  onRetry: () => void;
  onBack: () => void;
}): ReactElement {
  const e = connectErrorCard(code);
  return (
    <section className="z-card dc-card" aria-labelledby="dc-h" role="alert" data-code={e.key}>
      <span className="dc-ic" data-tone={e.tone} aria-hidden="true">
        <ZIcon name={e.tone === "red" ? "alerts" : "cloudOff"} size={28} />
      </span>
      <h2 id="dc-h">{e.title}</h2>
      <p className="dc-p">{e.text}</p>
      {e.tick ? (
        <div className="dc-tick" role="img" aria-label="On Google’s screen, the box that must be ticked">
          <span className="z-box" aria-hidden="true">
            <ZIcon name="check" size={14} stroke={3} />
          </span>
          <span>See, edit, create and delete only the specific Google Drive files you use with this app</span>
        </div>
      ) : null}
      <p className="dc-p dc-quiet">{e.quiet}</p>
      <div className="dc-f">
        <button type="button" className="z-btn" onClick={onBack}>
          Back to Storage
        </button>
        {e.retry ? (
          <button type="button" className={`z-btn pri${busy ? " is-busy" : ""}`} onClick={onRetry} disabled={busy}>
            {busy ? <Spinner size={16} tone="on-orange" /> : null}
            {e.retry}
          </button>
        ) : null}
      </div>
    </section>
  );
}
