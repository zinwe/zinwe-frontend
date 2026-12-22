import { useEffect, useRef, useState, type ChangeEvent, type FormEvent, type ReactElement } from "react";
import { Link } from "react-router-dom";
import { browserContext, errorMessage, openSupportTicket, prepareScreenshot, sendIssue } from "../../lib/api";
import { FAQS, GUIDE_STEPS } from "../../content/help";
import { Modal } from "../components/Modal";
import { Spinner } from "../ui/States";
import { ZIcon } from "../ui/ZIcon";
import { canCaptureTab, captureTab } from "./captureTab";
import { closeHelpSheet, useHelpSheetOpen } from "./helpSheetStore";
import { SUPPORT_ROWS, searchHelp, ticketFor, type SupportRow } from "./support";
import "../../styles/dash13/overview.css";

const CAPTURING = "zn-capturing";

/** "Chrome 131 · Windows · 1366×768": the details a problem report carries, in one line. */
function detailsLine(): string {
  const c = browserContext();
  return [c.browser, c.platform, c.viewport?.replace("x", "×")].filter(Boolean).join(" · ");
}

/**
 * The Home "Help and support" sheet (v1.6 HOME-01, board DashHome): five rows and a step each. A popover under the Support
 * button on desktop (top right, like the board), a bottom sheet on a phone (the shared Modal). Opened from the Home header Help button and the phone Create sheet.
 * Report a problem sends an issue report with a screenshot and the device line; Ask support, Request a feature and
 * Billing send support tickets; Search help looks through the guide and the common questions.
 */
export function SupportSheet(): ReactElement | null {
  const open = useHelpSheetOpen();
  return (
    <Modal open={open} onClose={closeHelpSheet} className="zh-support-pop" title="Help and support" sub="We usually reply within a working day.">
      <SheetBody />
    </Modal>
  );
}

type Step = { kind: "menu" } | { kind: "row"; row: SupportRow } | { kind: "sent"; row: SupportRow };

function SheetBody(): ReactElement {
  const [step, setStep] = useState<Step>({ kind: "menu" });
  const back = () => setStep({ kind: "menu" });

  if (step.kind === "menu") {
    return (
      <ul className="zh-sup-list">
        {SUPPORT_ROWS.map((row) => (
          <li key={row.id}>
            <button type="button" className="zh-sup-row" onClick={() => setStep({ kind: "row", row })}>
              <span className="zh-sup-ic" aria-hidden="true">
                <ZIcon name={row.id === "search" ? "search" : row.id === "report" ? "issue" : row.id === "billing" ? "payment" : row.id === "idea" ? "feedback" : "chat"} size={18} />
              </span>
              <span className="zh-sup-tx">
                <b>{row.label}</b>
                <small>{row.sub}</small>
              </span>
              <span aria-hidden="true">›</span>
            </button>
          </li>
        ))}
      </ul>
    );
  }
  if (step.kind === "sent") {
    const report = step.row.id === "report";
    return (
      <div className="zh-sup-step" role="status">
        <p>
          <b>Sent.</b> We reply by email and in Help &amp; support.
        </p>
        <Link className="z-btn sm" to={report ? "/app/help#tab=issue" : "/app/help#tab=support"} onClick={closeHelpSheet}>
          {report ? "Your reports and their status" : "Your conversations with us"}
        </Link>
        <button type="button" className="zp-linkbtn" onClick={closeHelpSheet}>
          Done
        </button>
      </div>
    );
  }
  if (step.row.id === "search") return <SearchStep onBack={back} />;
  return <SendStep row={step.row} onBack={back} onSent={() => setStep({ kind: "sent", row: step.row })} />;
}

function SearchStep({ onBack }: { onBack: () => void }): ReactElement {
  const [q, setQ] = useState("");
  const hits = searchHelp(q, GUIDE_STEPS, FAQS);
  return (
    <div className="zh-sup-step">
      <button type="button" className="zp-linkbtn" onClick={onBack}>
        ‹ Back
      </button>
      <label htmlFor="zh-sup-q" className="zh-sup-lab">
        Search help
      </label>
      <input id="zh-sup-q" type="search" className="zh-sup-input" value={q} autoFocus onChange={(e) => setQ(e.target.value)} placeholder="For example: offline" />
      {q.trim() && hits.length === 0 ? <p className="zh-sup-none">Nothing found. Try another word, or ask support.</p> : null}
      <ul className="zh-sup-hits">
        {hits.map((h) => (
          <li key={`${h.kind}-${h.title}`}>
            <Link to={h.to} onClick={closeHelpSheet}>
              <b>{h.title}</b>
              <small>{h.body}</small>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function SendStep({ row, onBack, onSent }: { row: SupportRow; onBack: () => void; onSent: () => void }): ReactElement {
  const report = row.id === "report";
  const [text, setText] = useState("");
  const [shot, setShot] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const shotUrl = useRef<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const empty = !text.trim();

  useEffect(
    () => () => {
      document.documentElement.classList.remove(CAPTURING);
      if (shotUrl.current) URL.revokeObjectURL(shotUrl.current);
    },
    [],
  );

  const keep = async (file: File) => {
    const ready = await prepareScreenshot(file);
    if (typeof ready === "string") {
      setError(ready);
      return;
    }
    setError(null);
    setShot(ready);
    if (shotUrl.current) URL.revokeObjectURL(shotUrl.current);
    shotUrl.current = URL.createObjectURL(ready);
    setPreview(shotUrl.current);
  };
  const capture = async () => {
    setCapturing(true);
    const file = await captureTab(
      () => document.documentElement.classList.add(CAPTURING),
      () => document.documentElement.classList.remove(CAPTURING),
    );
    setCapturing(false);
    if (file) await keep(file);
  };
  const picked = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) void keep(file);
  };

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (empty || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (report) await sendIssue({ description: text.trim(), page: "/app", contact_ok: true, context: browserContext(), screenshot: shot });
      else {
        const ticket = ticketFor(row, text);
        if (ticket) await openSupportTicket(ticket);
      }
      onSent();
    } catch (err) {
      // The text stays in the box; the server's words (a 429's "try again in…") are shown as they are.
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="zh-sup-step" onSubmit={(e) => void send(e)} noValidate>
      <button type="button" className="zp-linkbtn" onClick={onBack}>
        ‹ Back
      </button>
      <label htmlFor="zh-sup-t" className="zh-sup-lab">
        {report ? "What went wrong?" : row.id === "idea" ? "What should Zinwe do?" : row.id === "billing" ? "What is your billing question?" : "What do you need help with?"}
      </label>
      <textarea id="zh-sup-t" className="zh-sup-input" rows={5} maxLength={4000} value={text} autoFocus onChange={(e) => setText(e.target.value)} />
      {report ? (
        <div className="zh-sup-shot">
          {preview ? <img src={preview} alt="Screenshot to send" /> : null}
          <span className="zh-sup-btns">
            {canCaptureTab() ? (
              <button type="button" className="z-btn sm" onClick={() => void capture()} disabled={capturing}>
                {shot ? "Take it again" : "Add a screenshot of this page"}
              </button>
            ) : null}
            <button type="button" className="z-btn sm" onClick={() => fileInput.current?.click()}>
              Attach an image instead
            </button>
            {shot ? (
              <button
                type="button"
                className="zp-linkbtn"
                onClick={() => {
                  setShot(null);
                  setPreview(null);
                }}
              >
                Remove
              </button>
            ) : null}
          </span>
          <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={picked} />
          <small className="zh-sup-k">We add: {detailsLine()}</small>
        </div>
      ) : null}
      {error ? (
        <span className="zp-err" role="alert">
          {error}
        </span>
      ) : null}
      <button type="submit" className="z-btn pri" disabled={busy || empty}>
        {busy ? <Spinner size={16} tone="on-orange" /> : null}
        {busy ? "Sending…" : "Send"}
      </button>
    </form>
  );
}
