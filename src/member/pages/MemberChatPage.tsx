/**
 * TASK-06 / CHAT (F9; board MemberChat): the member's chats in a browser — the owner chat first (A1–A3), then groups
 * and private chats (C1, C4, C5, C8). Text only from here; voice notes and files PLAY / download (F4 ticket, L36),
 * the mic says "Voice notes are recorded in the Zinwe app on your PC or phone. You can play them here."
 * A private chat shows "Private chat. Your company owner cannot read it."
 * L86: live (memberLive.ts, core §3): an event for the open chat reloads it at once, so a line shows within the 2 s
 * target; the typing line ("Ananya is typing…"), Seen ticks (read events) and the "Reconnecting…" line come from the
 * same channel. The 15 s poll stays as the fallback (stretched to 5 min while live is healthy). Reading a chat on
 * screen tells the server (C8 / A3), so the other side's "Seen" turns on. An old backend without the member chat
 * routes keeps "Chat isn't on the web yet"; a single chat that answers 404 says it isn't available any more.
 * Phones (≤ 760 px): the list, or one chat with a Back button.
 * A thread answer is used only for the chat still on screen (`stillWanted`); a line sent offline waits as
 * "Waiting to send" and goes out with the same `client_ref` when the browser is back online (chatLines.ts).
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { useSearchParams } from "react-router-dom";
import { usePageMeta } from "../../hooks/usePageMeta";
import { errorMessage } from "../../lib/api/http";
import { senderOnline } from "../../lib/api/chatFiles";
import {
  adminChat,
  conversationLines,
  memberFileTicket,
  postLine,
  readAdminChat,
  readConversation,
  replyToOwner,
  routeMissing,
} from "../../lib/api/member";
import { normaliseFile, type ChatFile } from "../../lib/chatFileModel";
import { VOICE_COPY, isVoiceNote, voicePreview } from "../../lib/voiceNote";
import { VoicePlayer } from "../../dashboard/chat/VoicePlayer";
import { useLiveRefresh, useReconnecting, useTypingLine, useTypingSender } from "../../dashboard/live/hub";
import { useMember } from "../memberContext";
import { CHAT_COPY, THREAD_POLL_MS, newestFromOthers, readDue, threadMissingText, threadRoom, threadTopic } from "../liveRules";
import { DIRECT_PRIVATE, type ConversationJSON, adminText, adminUnread, chatList, chatTime, chatUnread, convPreview, seenWord } from "../model";
import { adminRoom, groupRoom } from "../../dashboard/live/topics";
import {
  WAITING,
  chatKey,
  fromAdmin,
  fromLine,
  isOfflineFailure,
  newClientRef,
  queueLine,
  sentLine,
  stillWanted,
  waitingIn,
  type Line,
  type PendingLine,
} from "../chatLines";
import { Avatar } from "../parts";
import { useMemberChats } from "../useMemberData";
import { useNow } from "../useNow";

const ticket = (id: string) => memberFileTicket(id);

/** A chat row's last line, or a green "typing…" while someone types in that chat (board MemberChat). */
function ConvLast({ room, text }: { room: string; text: string }): ReactElement {
  const typing = useTypingLine(room) !== "";
  return (
    <span className="mb-convo__last" data-typing={typing ? "true" : "false"}>
      {typing ? "typing…" : text}
    </span>
  );
}

/** The owner chat always takes a reply; a group or direct chat unless it is read-only for this member. */
function canPostIn(sel: string | null, conv: ConversationJSON | null): boolean {
  return sel === "owner" || (conv ? conv.can_post !== false && !conv.read_only : false);
}

function FileLine({ file, first, mine }: { file: ChatFile; first: string; mine: boolean }): ReactElement {
  const [note, setNote] = useState("");
  if (isVoiceNote(file)) {
    return <VoicePlayer file={file} first={file.sender?.first_name || first} mine={mine} ownOffline={VOICE_COPY.memberOwnOffline} getTicket={ticket} isOnline={senderOnline} compact />;
  }
  if (!file.available) return <span className="mb-file gone">{file.state === "stopped" ? "Not shared any more." : "This file is no longer available."}</span>;
  const open = async () => {
    setNote("");
    try {
      const t = await memberFileTicket(file.id);
      if (!(await senderOnline(t))) {
        setNote(`${file.sender?.first_name || first}’s PC is off. This opens when it is on again.`);
        return;
      }
      window.open(t.url, "_blank", "noopener");
    } catch (e) {
      setNote(errorMessage(e));
    }
  };
  return (
    <span className="mb-file">
      <button type="button" className="mb-file__btn" onClick={() => void open()}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
          <path d="M14 3v5h5" />
        </svg>
        <span>{file.name}</span>
      </button>
      <small>{note || `Opens while ${file.sender?.first_name || first}’s PC is on`}</small>
    </span>
  );
}

export default function MemberChatPage(): ReactElement {
  usePageMeta({ title: "Chat — Zinwe", description: "Chat with your team.", noindex: true });
  const { me, setUnread } = useMember();
  const owner = me.company.owner_first_name || "Owner";
  const chats = useMemberChats();
  const [params, setParams] = useSearchParams();
  const picked = params.get("c");
  const convs = useMemo(() => chatList(chats.convs), [chats.convs]);
  const sel = picked ?? (convs.length || chats.admin.length ? "owner" : null);
  const conv = sel && sel !== "owner" ? (convs.find((c) => String(c.id) === sel) ?? null) : null;
  const [lines, setLines] = useState<Line[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [micNote, setMicNote] = useState(false);
  const [outbox, setOutbox] = useState<PendingLine[]>([]);
  const endRef = useRef<HTMLDivElement>(null);
  const now = useNow();
  const key = chatKey(sel, conv?.id);
  // The newest thread request and the chat it was for: an older answer, or one for another chat, is dropped.
  const latest = useRef({ seq: 0, key });
  useLayoutEffect(() => {
    latest.current.key = key;
  }, [key]);
  // One client_ref per draft, kept if the send has to be tried again (chatLines.ts).
  const draftRef = useRef<string | null>(null);
  // Per chat: the newest line from someone else this tab told the server it read (C8).
  const readMark = useRef(new Map<string, number>());
  const topic = threadTopic(sel, conv?.id, me.member.id);
  const room = threadRoom(sel, conv?.id, me.member.id);
  const typingNow = useTypingLine(room);
  const reconnecting = useReconnecting();
  const routesMissing = chats.missing;

  const unread = chatUnread(chats.convs, chats.admin);
  useEffect(() => setUnread(unread), [unread, setUnread]);

  const loadThread = useCallback(async () => {
    const want = chatKey(sel, conv?.id);
    if (!want) return;
    latest.current.seq += 1;
    const request = { seq: latest.current.seq, key: want };
    const fresh = () => stillWanted(request, latest.current);
    try {
      if (sel === "owner") {
        const list = await adminChat();
        if (!fresh()) return;
        setLines([...list].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)).map((m) => fromAdmin(m, owner)));
        if (adminUnread(list) > 0) void readAdminChat().then(chats.reload, () => undefined);
      } else if (conv) {
        const list = await conversationLines(conv.id);
        if (!fresh()) return;
        const shown = [...list].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).map((l) => fromLine(l, me.member.id));
        setLines(shown);
        const newest = newestFromOthers(list.map((l) => ({ id: l.id, mine: l.by.kind === "member" && l.by.member_id === me.member.id })));
        const due = readDue(readMark.current.get(want), newest, conv.unread);
        // A hidden tab has not read it: keep the old mark, so the line is marked once the chat is really seen.
        const seen = document.visibilityState === "visible";
        if (!due.read || seen) readMark.current.set(want, due.mark);
        if (due.read && seen) void readConversation(conv.id).then(chats.reload, () => undefined);
      }
      setError("");
    } catch (e) {
      if (!fresh()) return;
      setError(routeMissing(e) ? threadMissingText(routesMissing) : errorMessage(e));
    } finally {
      if (fresh()) setLoading(false);
    }
  }, [sel, conv, owner, me.member.id, chats.reload, routesMissing]);

  useEffect(() => {
    setLoading(true);
    setLines([]);
    setMicNote(false);
    void loadThread();
    // Only when the chat changes; polling below keeps it fresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel, conv?.id]);

  // An event for this chat (a line, an edit, a delete, a read mark) reloads it at once; the poll is the fallback.
  const reloadThread = useCallback(() => void loadThread(), [loadThread]);
  useLiveRefresh(reloadThread, THREAD_POLL_MS, topic ? [topic] : null);
  useTypingSender(canPostIn(sel, conv) ? room : null, text);

  const waitingHere = waitingIn(outbox, key).length;
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [lines.length, waitingHere]);

  /** One line out to `chat`; resolves with the line to show, or null when that chat isn't known here any more. */
  const deliver = useCallback(
    async (chat: string, body: string, ref: string): Promise<Line | null> => {
      if (chat === "owner") return fromAdmin(await replyToOwner(body, ref), owner);
      const id = Number(chat.slice(2));
      if (!chat.startsWith("c:") || !Number.isInteger(id)) return null;
      return fromLine(await postLine(id, body, ref), me.member.id);
    },
    [owner, me.member.id],
  );

  const send = async () => {
    const body = text.trim();
    const chat = key;
    if (!body || sending || !chat) return;
    setSending(true);
    setError("");
    const ref = (draftRef.current ??= newClientRef());
    try {
      const line = await deliver(chat, body, ref);
      draftRef.current = null;
      setText("");
      if (line && latest.current.key === chat) setLines((l) => [...l, line]);
      void chats.reload();
    } catch (e) {
      if (isOfflineFailure(e)) {
        // No answer: it waits here and goes out (same client_ref) when the browser is back online.
        setOutbox((o) => queueLine(o, { ref, chat, body, at: new Date().toISOString() }));
        draftRef.current = null;
        setText("");
      } else setError(errorMessage(e));
    } finally {
      setSending(false);
    }
  };

  // The outbox: try again when the browser is back online, and on the thread's 15 s beat while visible.
  const flushing = useRef(false);
  const reloadChats = chats.reload;
  const flush = useCallback(async () => {
    if (flushing.current || !outbox.length) return;
    flushing.current = true;
    try {
      for (const p of outbox) {
        try {
          const line = await deliver(p.chat, p.body, p.ref);
          setOutbox((o) => sentLine(o, p.ref));
          if (line && latest.current.key === p.chat) setLines((l) => (l.some((x) => x.key === line.key) ? l : [...l, line]));
        } catch (e) {
          if (isOfflineFailure(e)) break; // still offline: keep waiting
          setOutbox((o) => sentLine(o, p.ref));
          if (latest.current.key === p.chat) setError(errorMessage(e));
        }
      }
      void reloadChats();
    } finally {
      flushing.current = false;
    }
  }, [outbox, deliver, reloadChats]);

  useEffect(() => {
    if (!outbox.length) return;
    const again = () => void flush();
    window.addEventListener("online", again);
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible" && navigator.onLine !== false) again();
    }, 15_000);
    return () => {
      window.removeEventListener("online", again);
      window.clearInterval(id);
    };
  }, [outbox.length, flush]);

  const choose = (c: string | null) => setParams(c ? { c } : {}, { replace: false });
  const lastOwner = [...chats.admin].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
  const ownerPreview = lastOwner ? `${lastOwner.sender === "member" ? "You: " : ""}${lastOwner.file && isVoiceNote(normaliseFile(lastOwner.file)) ? voicePreview(normaliseFile(lastOwner.file)?.duration_s) : adminText(lastOwner)}` : "Say hi";
  const title = sel === "owner" ? owner : (conv?.name ?? "");
  const sub = sel === "owner" ? "Owner" : conv?.kind === "group" ? `${conv.members?.length ?? 0} people` : "Private chat";
  const canPost = canPostIn(sel, conv);

  return (
    <div className="mb-page mb-page--chat">
      <div className={`mb-chat${picked ? " has-sel" : ""}`}>
        <aside className="mb-chat__list" aria-label="Chats">
          <h1 className="mb-chat__h">Chat</h1>
          {chats.loading ? (
            <p className="mb-muted mb-pad">Loading…</p>
          ) : chats.missing ? (
            <p className="mb-muted mb-pad">{CHAT_COPY.notOnWeb}</p>
          ) : (
            <ul>
              <li>
                <button type="button" className={`mb-convo${sel === "owner" ? " on" : ""}`} onClick={() => choose("owner")}>
                  <Avatar name={owner} dark size={40} />
                  <span className="mb-convo__txt">
                    <span className="mb-convo__top">
                      <b>{owner}</b>
                      <small>{lastOwner ? chatTime(lastOwner.created_at, now) : ""}</small>
                    </span>
                    <ConvLast room={adminRoom(me.member.id)} text={ownerPreview} />
                  </span>
                  {adminUnread(chats.admin) > 0 ? <span className="mb-count">{adminUnread(chats.admin)}</span> : null}
                </button>
              </li>
              {convs.map((c) => (
                <li key={c.id}>
                  <button type="button" className={`mb-convo${sel === String(c.id) ? " on" : ""}`} onClick={() => choose(String(c.id))}>
                    <Avatar name={c.name} size={40} />
                    <span className="mb-convo__txt">
                      <span className="mb-convo__top">
                        <b>{c.name}</b>
                        <small>{chatTime(c.last_message_at, now)}</small>
                      </span>
                      <ConvLast room={groupRoom(c.id)} text={convPreview(c).text} />
                    </span>
                    {c.unread > 0 ? <span className="mb-count">{c.unread}</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>
        <section className="mb-chat__thread" aria-label={title ? `Chat with ${title}` : "Chat"}>
          {sel ? (
            <>
              <header className="mb-thread__head">
                <button type="button" className="mb-back" aria-label="Back to chats" onClick={() => choose(null)}>
                  ‹
                </button>
                <Avatar name={title || "?"} dark={sel === "owner"} size={44} />
                <span>
                  <b>{title}</b>
                  <small>{sub}</small>
                </span>
              </header>
              {reconnecting ? (
                <div className="mb-conn" role="status">
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M3 9a14 14 0 0 1 18 0M6 12.5a9.5 9.5 0 0 1 12 0M9 16a5 5 0 0 1 6 0M12 19.5h.01" />
                  </svg>
                  <span>
                    <b>{CHAT_COPY.reconnectingHead}</b> {CHAT_COPY.reconnectingBody}
                  </span>
                </div>
              ) : null}
              {conv?.kind === "direct" ? <p className="mb-private">{DIRECT_PRIVATE}</p> : null}
              <div className="mb-thread__lines" aria-live="polite">
                {loading ? <p className="mb-muted mb-pad">Loading…</p> : null}
                {!loading && !lines.length && !error ? <p className="mb-muted mb-pad">No messages yet.</p> : null}
                {lines.map((l) => (
                  <div key={l.key} className={`mb-line${l.mine ? " mine" : ""}`}>
                    {!l.mine && conv?.kind === "group" ? <span className="mb-line__who">{l.who}</span> : null}
                    <div className="mb-bubble">
                      {l.deleted ? (
                        <i className="mb-muted">Message deleted</i>
                      ) : (
                        <>
                          {l.text ? <span className="mb-bubble__text">{l.text}</span> : null}
                          {l.task ? (
                            <span className="mb-taskcard">
                              <small>Task</small>
                              <b>{l.task.title}</b>
                            </span>
                          ) : null}
                          {l.file ? <FileLine file={l.file} first={l.mine ? "Your" : l.who} mine={l.mine} /> : null}
                        </>
                      )}
                    </div>
                    <span className="mb-line__meta">
                      {l.who} · {chatTime(l.at, now)}
                      {l.edited ? " · Edited" : ""}
                      {l.mine ? <span className={l.seen ? "seen" : ""}> · {seenWord(sel === "owner" ? "admin" : (conv?.kind ?? "direct"), l.seen)}</span> : null}
                    </span>
                  </div>
                ))}
                {waitingIn(outbox, key).map((p) => (
                  <div key={`p${p.ref}`} className="mb-line mine pending">
                    <div className="mb-bubble">
                      <span className="mb-bubble__text">{p.body}</span>
                    </div>
                    <span className="mb-line__meta" title={WAITING.tip}>
                      You · {chatTime(p.at, now)} · <span className="mb-wait">{WAITING.label}</span>
                    </span>
                  </div>
                ))}
                <div ref={endRef} />
              </div>
              {typingNow ? (
                <p className="mb-typing" aria-live="polite">
                  <span className="mb-typing__dots" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                  {typingNow}
                </p>
              ) : null}
              {error ? (
                <p className="mb-err mb-pad" role="alert">
                  {error}
                </p>
              ) : null}
              {micNote ? (
                <p className="mb-micnote" role="status">
                  {VOICE_COPY.memberWeb}
                </p>
              ) : null}
              {canPost ? (
                <form
                  className="mb-compose"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void send();
                  }}
                >
                  <label htmlFor="mb-msg" className="z-sr">
                    Message {title}
                  </label>
                  <input
                    id="mb-msg"
                    className="mb-inp"
                    placeholder={`Message ${title}…`}
                    value={text}
                    maxLength={4000}
                    onChange={(e) => {
                      setText(e.target.value);
                      draftRef.current = null; // a changed draft is a new line
                    }}
                    autoComplete="off"
                  />
                  <button type="button" className="mb-icon-btn mb-mic" aria-label="Voice notes" aria-expanded={micNote} onClick={() => setMicNote((v) => !v)}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <rect x="9" y="3" width="6" height="11" rx="3" />
                      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
                    </svg>
                  </button>
                  <button type="submit" className="mb-send" aria-label={`Send to ${title}`} disabled={!text.trim() || sending}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M5 12h13M13 6l6 6-6 6" />
                    </svg>
                  </button>
                </form>
              ) : (
                <p className="mb-muted mb-pad">Only admins post in this group.</p>
              )}
            </>
          ) : (
            <p className="mb-muted mb-pad">Pick a chat.</p>
          )}
        </section>
      </div>
    </div>
  );
}
