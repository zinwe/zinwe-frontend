/**
 * F9 (TASK-06, HOME-01, BE-03): the member web's frame (boards MemberHome / MemberTasks / MemberChat).
 *
 * - No member token → /member/sign-in. The owner's token is never read here (memberSession.ts vs session.ts).
 * - Loads `GET /api/member/me/`; a 401 (revoked, expired, app off, inactive) sends the member back to sign in with
 *   the server's sentence; `needs_acceptance` (L49) shows the notice step before anything else.
 * - Top bar: logo · company · Home / Chat (unread badge) / Tasks · avatar + name · Sign out. Phones: a bottom tab bar.
 * - Any member call that meets 403 `consent_required` mid-session (the notice changed while the tab was open, core
 *   §4.5) brings the notice step back ("We updated our terms"); a 426 `update_required` (core §6) asks for a reload.
 * - Another tab signing in to a different team swaps the token: the frame shows Loading until /me answers for the
 *   new token, and the pages remount (their lists are per token).
 * - L86: runs the live channel (memberLive.ts) with the member token while signed in and the notice is accepted.
 * - Private: kept out of search and Microsoft Clarity (`/member` in NOINDEX_PREFIXES) and masked (data-clarity-mask).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import { Navigate, NavLink, Outlet, useNavigate } from "react-router-dom";
import { Brand } from "../components/ui/Brand";
import { useAuthFonts } from "../portal/v13/authFonts";
import { acceptMemberNotice, getMemberMe, memberLogout, MemberApiError, subscribeMemberGate, UPDATE_COPY } from "../lib/api/member";
import { getMemberToken, subscribeMemberToken } from "../lib/memberSession";
import { consentCopy, consentVersion, forToken, initials, needsConsent, noticeLink, normaliseConsent, trapFocus, type MeJSON } from "./model";
import { MemberContext, type MemberCtx } from "./memberContext";
import { useMemberLive } from "./memberLive";
import "../styles/dash13.css";
import "./member.css";

type Load = ({ s: "loading" } | { s: "ready"; me: MeJSON } | { s: "error"; text: string } | { s: "out"; text: string } | { s: "update" }) & { token: string | null };

const Icon = {
  home: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 10.5 12 3l9 7.5" />
      <path d="M5 9.5V21h14V9.5" />
      <path d="M10 21v-6h4v6" />
    </svg>
  ),
  chat: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.9A8 8 0 1 1 21 12Z" />
    </svg>
  ),
  tasks: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="m8.5 12 2.5 2.5 4.5-5" />
    </svg>
  ),
  out: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M15 4h4v16h-4" />
      <path d="M10 8 6 12l4 4" />
      <path d="M6 12h10" />
    </svg>
  ),
};

function ConsentStep({ me, onDone, onDecline }: { me: MeJSON; onDone: (me: MeJSON) => void; onDecline: () => void }): ReactElement {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const card = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const copy = consentCopy(me.consent, me.company.name, me.company.owner_first_name);
  const notice = noticeLink(me.consent.notice_url);

  // A keyboard or screen-reader user starts on the card, not behind it.
  useEffect(() => {
    heading.current?.focus();
  }, []);

  const keepFocus = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab" || !card.current) return;
    const controls = [...card.current.querySelectorAll<HTMLElement>("a[href], button:not([disabled])")];
    const active = document.activeElement;
    const at = active === heading.current ? -1 : controls.indexOf(active as HTMLElement);
    const next = trapFocus(at < 0 && active !== heading.current ? -2 : at, controls.length, e.shiftKey);
    if (next === null) return;
    e.preventDefault();
    controls[next]?.focus();
  };

  const accept = async () => {
    setPending(true);
    setError("");
    try {
      const out = (await acceptMemberNotice(consentVersion(me.consent))) as { consent?: unknown } | null;
      onDone({ ...me, consent: normaliseConsent(out?.consent ?? { ...me.consent, version: consentVersion(me.consent), needs_acceptance: false }) });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong on our side. Try again in a moment.");
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="za mb-consent" data-clarity-mask="true">
      <div ref={card} className="mb-consent__card" role="dialog" aria-modal="true" aria-labelledby="mb-consent-title" onKeyDown={keepFocus}>
        <h1 id="mb-consent-title" ref={heading} tabIndex={-1}>
          {copy.title}
        </h1>
        <p>
          {copy.body} Chats with a teammate are private: your company owner cannot read them.
        </p>
        <p>
          <a href={notice.href} target="_blank" rel="noreferrer">
            {notice.label}
          </a>
        </p>
        {error ? (
          <p className="mb-err" role="alert">
            {error}
          </p>
        ) : null}
        <div className="mb-consent__acts">
          <button type="button" className="mb-btn" onClick={onDecline} disabled={pending}>
            {copy.decline}
          </button>
          <button type="button" className="mb-btn pri" onClick={() => void accept()} disabled={pending}>
            {pending ? "Saving…" : copy.accept}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function MemberLayout(): ReactElement {
  useAuthFonts();
  const navigate = useNavigate();
  const [token, setToken] = useState(getMemberToken);
  const [held, setLoad] = useState<Load>({ s: "loading", token: getMemberToken() });
  const [meRev, setMeRev] = useState(0);
  const [unread, setUnread] = useState(0);
  // What was loaded for another token (another tab signed in to a different team) counts as loading.
  const load = useMemo<Load>(() => forToken(held, token) ?? { s: "loading", token }, [held, token]);

  useEffect(() => subscribeMemberToken(setToken), []);

  // Mid-session gates met by any member call (core §4.5, §6).
  useEffect(
    () =>
      subscribeMemberGate((gate) => {
        if (gate === "update_required") {
          setLoad((l) => ({ s: "update", token: l.token }));
          return;
        }
        setLoad((l) => (l.s === "ready" ? { ...l, me: { ...l.me, consent: { ...l.me.consent, needs_acceptance: true } } } : l));
        setMeRev((n) => n + 1); // read the current notice version again
      }),
    [],
  );

  useEffect(() => {
    if (!token) return;
    const ac = new AbortController();
    getMemberMe(ac.signal)
      .then((raw) => setLoad({ s: "ready", me: { ...raw, consent: normaliseConsent(raw.consent) }, token }))
      .catch((e: unknown) => {
        if (ac.signal.aborted) return;
        if (e instanceof MemberApiError && e.kind === "unauthorized") setLoad({ s: "out", text: e.message, token });
        else if (e instanceof MemberApiError && e.code === "update_required") setLoad({ s: "update", token });
        else setLoad((l) => (l.s === "ready" && l.token === token ? l : { s: "error", text: e instanceof Error ? e.message : "Something went wrong on our side.", token }));
      });
    return () => ac.abort();
  }, [token, meRev]);

  const signOut = useCallback(async () => {
    await memberLogout();
    navigate("/member/sign-in", { replace: true });
  }, [navigate]);

  const ctx = useMemo<MemberCtx | null>(() => (load.s === "ready" ? { me: load.me, unread, setUnread, signOut } : null), [load, unread, signOut]);
  // L86: the live channel with the member's token, only once the notice is accepted (a ticket without it is 403).
  useMemberLive(token, load.s === "ready" && !needsConsent(load.me.consent));

  if (!token || load.s === "out") {
    return <Navigate to="/member/sign-in" replace state={load.s === "out" && load.text ? { ended: load.text } : undefined} />;
  }
  if (load.s === "loading") {
    return (
      <div className="za mb-boot" role="status" aria-live="polite">
        Loading…
      </div>
    );
  }
  if (load.s === "update") {
    return (
      <div className="za mb-boot" role="alert">
        <p>{UPDATE_COPY}</p>
        <button type="button" className="mb-btn pri" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    );
  }
  if (load.s === "error" || !ctx) {
    return (
      <div className="za mb-boot" role="alert">
        <p>{load.s === "error" ? load.text : ""}</p>
        <button type="button" className="mb-btn" onClick={() => window.location.reload()}>
          Try again
        </button>
      </div>
    );
  }
  const me = ctx.me;
  if (needsConsent(me.consent)) {
    return <ConsentStep key={me.consent.current_version ?? ""} me={me} onDone={(next) => setLoad({ s: "ready", me: next, token })} onDecline={() => void signOut()} />;
  }

  const tabs = [
    { to: "/member", end: true, label: "Home", icon: Icon.home, badge: 0 },
    { to: "/member/chat", end: false, label: "Chat", icon: Icon.chat, badge: unread },
    { to: "/member/tasks", end: false, label: "Tasks", icon: Icon.tasks, badge: 0 },
  ];

  return (
    <MemberContext.Provider value={ctx}>
      <div className="za mb" data-clarity-mask="true">
        <header className="mb-top">
          <Brand to="/member" ariaLabel="Zinwe home" height={22} className="mb-top__brand" />
          <span className="mb-top__co">{me.company.name}</span>
          <nav className="mb-top__nav" aria-label="Member">
            {tabs.map((t) => (
              <NavLink key={t.to} to={t.to} end={t.end} className={({ isActive }) => `mb-tab${isActive ? " on" : ""}`}>
                {t.icon}
                <span>{t.label}</span>
                {t.badge > 0 ? (
                  <span className="mb-tab__badge" aria-label={`${t.badge} unread`}>
                    {t.badge > 99 ? "99+" : t.badge}
                  </span>
                ) : null}
              </NavLink>
            ))}
          </nav>
          <span className="mb-top__me">
            <span className="mb-av" aria-hidden="true">
              {initials(me.member.name)}
            </span>
            <span className="mb-top__name">{me.member.name}</span>
          </span>
          <button type="button" className="mb-top__out" onClick={() => void signOut()}>
            {Icon.out}
            <span>Sign out</span>
          </button>
        </header>
        <main className="mb-main">
          {/* Per token: the pages' lists and polls start again for another team (finding 17). */}
          <Outlet key={token} />
        </main>
        <nav className="mb-bar" aria-label="Member">
          {tabs.map((t) => (
            <NavLink key={t.to} to={t.to} end={t.end} className={({ isActive }) => `mb-bar__tab${isActive ? " on" : ""}`}>
              <span className="mb-bar__ic">
                {t.icon}
                {t.badge > 0 ? <span className="mb-tab__badge">{t.badge > 99 ? "99+" : t.badge}</span> : null}
              </span>
              <span>{t.label}</span>
            </NavLink>
          ))}
        </nav>
      </div>
    </MemberContext.Provider>
  );
}
