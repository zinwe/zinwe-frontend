/**
 * HOME-01 / TASK-06 (F9; board MemberHome): greeting, My tasks (open, overdue and today first), Unread chats, and Help
 * (Home only, D4 / L4): Report a problem · Ask a question (goes to the Zinwe team, "For a quick answer, ask {owner}") ·
 * Search help · Request a feature. Sends go to `POST /api/member/issues/` (P6). Unread chats and My tasks reload on a
 * live event (L86, memberLive.ts); an old backend without the member chat routes keeps "Chat isn't on the web yet".
 */
import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { Link, useLocation } from "react-router-dom";
import { usePageMeta } from "../../hooks/usePageMeta";
import { routeMissing, sendMemberIssue } from "../../lib/api/member";
import { errorMessage } from "../../lib/api/http";
import { useMember } from "../memberContext";
import {
  HELP_FORMS,
  HELP_ROWS,
  adminText,
  adminUnread,
  askTip,
  chatList,
  chatUnread,
  deviceName,
  dueTodayCount,
  firstName,
  greeting,
  homeSub,
  homeTasks,
  issueBody,
  searchHelp,
  sentText,
  TOAST,
  type HelpId,
  type MemberTask,
} from "../model";
import { Avatar, TaskRow, Toast, type ToastMsg } from "../parts";
import { CHAT_COPY } from "../liveRules";
import { useMemberChats, useMemberTasks } from "../useMemberData";
import { useNow } from "../useNow";

const HELP_ICONS: Record<HelpId, ReactElement> = {
  bug: (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="8" y="6" width="8" height="14" rx="4" />
      <path d="M12 6V4M4 13h4M16 13h4M5 8l3 2M19 8l-3 2M5 19l3-2M19 19l-3-2" />
    </svg>
  ),
  ask: (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17.5h.01" />
    </svg>
  ),
  search: (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-4-4" />
    </svg>
  ),
  idea: (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3Z" />
    </svg>
  ),
};

function HelpCard({ owner, email }: { owner: string; email: string }): ReactElement {
  const location = useLocation();
  const [open, setOpen] = useState<HelpId | null>(null);
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [sent, setSent] = useState("");
  const [pending, setPending] = useState(false);

  const choose = (id: HelpId) => {
    setOpen((cur) => (cur === id ? null : id));
    setText("");
    setError("");
    setSent("");
  };

  const send = async () => {
    if (!open || open === "search") return;
    const made = issueBody(open, text, { path: location.pathname, browser: deviceName(navigator.userAgent), width: window.innerWidth });
    if (!made.ok) {
      setError(made.error);
      return;
    }
    setPending(true);
    setError("");
    try {
      await sendMemberIssue(made.body);
      setSent(sentText(open, email));
      setText("");
    } catch (e) {
      setError(routeMissing(e) ? "Help messages can't be sent from here yet. Try again later, or ask your company owner." : errorMessage(e));
    } finally {
      setPending(false);
    }
  };

  const form = open && open !== "search" ? HELP_FORMS[open] : null;
  const hits = searchHelp(query);

  return (
    <section className="mb-card mb-help" aria-labelledby="mb-help-h">
      <h2 id="mb-help-h" className="mb-card__h">
        Help
      </h2>
      <div className="mb-help__grid">
        {HELP_ROWS.map((row) => (
          <button key={row.id} type="button" className={`mb-help__tile${open === row.id ? " on" : ""}`} aria-expanded={open === row.id} onClick={() => choose(row.id)}>
            <span className="mb-help__ic">{HELP_ICONS[row.id]}</span>
            <b>{row.label}</b>
            <span>{row.sub}</span>
          </button>
        ))}
      </div>
      {open === "search" ? (
        <div className="mb-help__panel">
          <label className="mb-lab" htmlFor="mb-help-q">
            Search help
          </label>
          <input id="mb-help-q" className="mb-inp" type="search" placeholder="For example: undo, voice note, sign out" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
          {hits.length ? (
            <ul className="mb-help__hits">
              {hits.map((h) => (
                <li key={h.q}>
                  <b>{h.q}</b>
                  <span>{h.a}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mb-muted">Nothing found. Try Ask a question instead.</p>
          )}
        </div>
      ) : null}
      {form && open !== "search" ? (
        <div className="mb-help__panel">
          {sent ? (
            <p className="mb-help__sent" role="status">
              {sent}
            </p>
          ) : (
            <>
              <label className="mb-lab" htmlFor="mb-help-text">
                {form.label}
              </label>
              <textarea
                id="mb-help-text"
                className={`mb-inp mb-ta${error ? " err" : ""}`}
                rows={4}
                maxLength={2000}
                placeholder={form.placeholder}
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  if (error) setError("");
                }}
                autoFocus
              />
              {form.tip ? (
                <p className="mb-help__tip">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.9A8 8 0 1 1 21 12Z" />
                  </svg>
                  <span>
                    {askTip(owner)} <Link to="/member/chat?c=owner">Message {owner || "your owner"}</Link>
                  </span>
                </p>
              ) : null}
              {error ? (
                <p className="mb-err" role="alert">
                  {error}
                </p>
              ) : null}
              <div className="mb-help__foot">
                <span className="mb-muted">{form.note}</span>
                <span className="mb-help__acts">
                  <button type="button" className="mb-btn" onClick={() => setOpen(null)} disabled={pending}>
                    Cancel
                  </button>
                  <button type="button" className="mb-btn pri" onClick={() => void send()} disabled={pending}>
                    {pending ? "Sending…" : form.send}
                  </button>
                </span>
              </div>
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}

export default function MemberHomePage(): ReactElement {
  usePageMeta({ title: "Home — Zinwe", description: "Your tasks and team chat.", noindex: true });
  const { me, setUnread } = useMember();
  const owner = me.company.owner_first_name;
  const tasks = useMemberTasks(me.member.id);
  const chats = useMemberChats();
  const [toast, setToast] = useState<ToastMsg | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const now = useNow();

  const unread = chatUnread(chats.convs, chats.admin);
  useEffect(() => setUnread(unread), [unread, setUnread]);

  const closeToast = useCallback(() => setToast(null), []);
  const onTick = async (t: MemberTask) => {
    setBusy(t.id);
    try {
      const out = await tasks.tick(t);
      setToast({ id: Date.now(), text: TOAST.done, onUndo: out?.undo ? () => void tasks.undo(out).catch((e) => setToast({ id: Date.now(), text: errorMessage(e) })) : undefined });
    } catch (e) {
      setToast({ id: Date.now(), text: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  };

  // D1: "Undo m:ss" on the row, for 5 minutes after the tick.
  const onUndo = async (t: MemberTask) => {
    setBusy(t.id);
    try {
      await tasks.undo(t);
    } catch (e) {
      setToast({ id: Date.now(), text: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  };

  const top = homeTasks(tasks.tasks, now);
  const ownerUnread = adminUnread(chats.admin);
  const lastOwner = useMemo(() => [...chats.admin].filter((m) => m.sender === "owner").sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0], [chats.admin]);
  const unreadConvs = chatList(chats.convs).filter((c) => c.unread > 0);

  return (
    <div className="mb-page">
      <header className="mb-hello">
        <h1>
          {greeting(now.getHours())}, {firstName(me.member.name)}
        </h1>
        <p>{homeSub(now, dueTodayCount(tasks.tasks, now), unread)}</p>
      </header>

      <div className="mb-home__grid">
        <section className="mb-card" aria-labelledby="mb-tasks-h">
          <div className="mb-card__head">
            <h2 id="mb-tasks-h" className="mb-card__h">
              My tasks
            </h2>
            <Link to="/member/tasks" className="mb-card__link">
              All tasks
            </Link>
          </div>
          {tasks.loading ? (
            <p className="mb-muted mb-pad">Loading…</p>
          ) : tasks.error && !tasks.tasks.length ? (
            <p className="mb-err mb-pad">{tasks.error}</p>
          ) : top.length ? (
            <ul className="mb-tasks">
              {top.map((t) => (
                <TaskRow key={t.id} task={t} owner={owner} now={now} home busy={busy === t.id} onTick={(x) => void onTick(x)} onUndo={(x) => void onUndo(x)} />
              ))}
            </ul>
          ) : (
            <p className="mb-muted mb-pad">Nothing open. Well done.</p>
          )}
        </section>

        <section className="mb-card" aria-labelledby="mb-chats-h">
          <div className="mb-card__head">
            <h2 id="mb-chats-h" className="mb-card__h">
              Unread chats
            </h2>
            <Link to="/member/chat" className="mb-card__link">
              Open chat
            </Link>
          </div>
          {chats.loading ? (
            <p className="mb-muted mb-pad">Loading…</p>
          ) : chats.missing ? (
            <p className="mb-muted mb-pad">{CHAT_COPY.notOnWeb}</p>
          ) : ownerUnread === 0 && unreadConvs.length === 0 ? (
            <p className="mb-muted mb-pad">No unread messages.</p>
          ) : (
            <ul className="mb-chats">
              {ownerUnread > 0 ? (
                <li>
                  <Link to="/member/chat?c=owner" className="mb-chatrow">
                    <Avatar name={owner || "Owner"} dark />
                    <span className="mb-chatrow__txt">
                      <b>{owner || "Your owner"}</b>
                      <span>{lastOwner ? adminText(lastOwner) : ""}</span>
                    </span>
                    <span className="mb-count">{ownerUnread}</span>
                  </Link>
                </li>
              ) : null}
              {unreadConvs.map((c) => (
                <li key={c.id}>
                  <Link to={`/member/chat?c=${c.id}`} className="mb-chatrow">
                    <Avatar name={c.name} />
                    <span className="mb-chatrow__txt">
                      <b>{c.name}</b>
                      <span>{c.last ? (c.kind === "group" && c.last.by ? `${firstName(c.last.by)}: ${c.last.text}` : c.last.text) : ""}</span>
                    </span>
                    <span className="mb-count">{c.unread}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <HelpCard owner={owner} email={me.member.email} />
      <Toast toast={toast} onClose={closeToast} />
    </div>
  );
}
