import { useEffect, useRef, useState, type ReactElement } from "react";
import { errorMessage, listMemberSessions, setMemberAppAccess, signOutMemberEverywhere, signOutMemberSession, type Member, type MemberSession } from "../../lib/api";
import { confirmAllText, confirmOffText, countOnly, countWords, offLine, offNote, sessionKind, sessionSub } from "./appAccessModel";
import { firstName } from "./format";

const PHONE = "M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM11 18h2";
const GLOBE = "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM3 12h18M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.5-3.5 9c-2.5-2.5-3.5-5.5-3.5-9s1-6.5 3.5-9Z";

/**
 * BE-03 (F8): "Phone and web app" on a person's Team card (v1.7 board DashTeam). The App access switch (turning it off
 * asks first, L41), and the phones and browsers they are signed in on, each with Sign out, plus Sign out everywhere.
 * Device name and last used only (L42). A backend without BE-03 leaves `app_access` out: nothing is drawn.
 */
export function AppAccess({ member, onUpdated, now }: { member: Member; onUpdated: (m: Member) => void; now: number }): ReactElement | null {
  const first = firstName(member.name);
  const on = member.app_access !== false;
  const count = member.app_sessions ?? 0;
  const [open, setOpen] = useState(false);
  const [sessions, setSessions] = useState<MemberSession[] | null>(null);
  const [asking, setAsking] = useState<"off" | "all" | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // The list is read when it is opened, and again when the count changes under it (another browser signed out).
  useEffect(() => {
    if (!open || !on) return;
    const ctl = new AbortController();
    listMemberSessions(member.id, ctl.signal)
      .then((rows) => setSessions(rows))
      .catch((e) => {
        if (!ctl.signal.aborted) setErr(errorMessage(e));
      });
    return () => ctl.abort();
  }, [open, on, member.id, count]);

  if (member.app_access === undefined) return null;

  const run = async (job: () => Promise<void>) => {
    setBusy(true);
    setErr("");
    try {
      await job();
    } catch (e) {
      if (alive.current) setErr(errorMessage(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const turnOff = () =>
    run(async () => {
      const saved = await setMemberAppAccess(member.id, false);
      setAsking(null);
      setOpen(false);
      setSessions(null);
      setNote(offNote(count));
      onUpdated({ ...saved, app_access: false, app_sessions: 0 });
    });
  const turnOn = () =>
    run(async () => {
      const saved = await setMemberAppAccess(member.id, true);
      setNote(`${first} can sign in again with a code sent to their email.`);
      onUpdated({ ...saved, app_access: true });
    });
  const signOut = (s: MemberSession) =>
    run(async () => {
      await signOutMemberSession(member.id, s.id);
      const rest = (sessions ?? []).filter((x) => x.id !== s.id);
      setSessions(rest);
      setNote(`Signed out of ${s.device_name || "that device"}.`);
      if (!rest.length) setOpen(false);
      onUpdated({ ...member, app_sessions: rest.length });
    });
  const signOutAll = () =>
    run(async () => {
      await signOutMemberEverywhere(member.id);
      setAsking(null);
      setOpen(false);
      setSessions([]);
      setNote(`Signed out of ${sessions?.length ? countWords(sessions) : countOnly(count)}.`);
      onUpdated({ ...member, app_sessions: 0 });
    });

  const summary = sessions?.length ? countWords(sessions) : countOnly(count);
  const id = `aa-${member.id}`;
  return (
    <section className="zt-app" aria-label={`Phone and web app for ${member.name}`}>
      <div className="zt-app__h">
        <span className="zt-k">Phone and web app</span>
        <button
          type="button"
          className="zt-app__sw"
          role="switch"
          aria-checked={on}
          aria-label={`App access for ${member.name}`}
          disabled={busy}
          onClick={() => (on ? setAsking(asking === "off" ? null : "off") : void turnOn())}
        >
          <span>App access</span>
          <span className="zt-app__knob" aria-hidden="true" />
        </button>
      </div>
      {asking === "off" ? (
        <div className="zt-app__ask" role="alertdialog" aria-label={`Turn off app access for ${member.name}`}>
          <p>{confirmOffText(member.name)}</p>
          <div>
            <button type="button" className="zt-app__btn" disabled={busy} onClick={() => setAsking(null)}>
              Cancel
            </button>
            <button type="button" className="zt-app__btn solid" disabled={busy} onClick={() => void turnOff()}>
              {busy ? "Turning off…" : "Turn off"}
            </button>
          </div>
        </div>
      ) : null}
      {note ? (
        <p className="zt-app__note" role="status">
          {note}
        </p>
      ) : null}
      {err ? (
        <p className="zt-app__err" role="alert">
          {err}
        </p>
      ) : null}
      {!on ? <p className="zt-app__m">{offLine(first)}</p> : null}
      {on && count === 0 ? <p className="zt-app__m">Not signed in on a phone or browser yet.</p> : null}
      {on && count > 0 ? (
        <button type="button" className="zt-app__sum" aria-expanded={open} aria-controls={id} onClick={() => (setOpen((o) => !o), setAsking(null))}>
          <span>{`Signed in on ${summary}`}</span>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
      ) : null}
      {on && open && count > 0 ? (
        <div id={id}>
          {sessions === null ? (
            <p className="zt-app__m">Loading…</p>
          ) : (
            <ul className="zt-app__list" aria-label="Signed-in phones and browsers">
              {sessions.map((s) => (
                <li key={s.id} className="zt-app__row">
                  <span className="zt-app__ic" aria-hidden="true">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                      <path d={sessionKind(s) === "app" ? PHONE : GLOBE} />
                    </svg>
                  </span>
                  <span className="zt-app__t">
                    <b>{s.device_name || "Unnamed device"}</b>
                    <small>{sessionSub(s, now)}</small>
                  </span>
                  <button type="button" className="zt-app__btn" disabled={busy} aria-label={`Sign ${first} out of ${s.device_name || "this device"}`} onClick={() => void signOut(s)}>
                    Sign out
                  </button>
                </li>
              ))}
            </ul>
          )}
          {sessions?.length && asking !== "all" ? (
            <button type="button" className="zt-app__btn red zt-app__all" disabled={busy} onClick={() => setAsking("all")}>
              Sign out everywhere
            </button>
          ) : null}
          {asking === "all" ? (
            <div className="zt-app__ask" role="alertdialog" aria-label="Sign out everywhere">
              <p>{confirmAllText(first, summary)}</p>
              <div>
                <button type="button" className="zt-app__btn" disabled={busy} onClick={() => setAsking(null)}>
                  Cancel
                </button>
                <button type="button" className="zt-app__btn solid" disabled={busy} onClick={() => void signOutAll()}>
                  {busy ? "Signing out…" : "Sign out everywhere"}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
