/**
 * TASK-06 / CHAT (F9; board MemberChat): the member's chats in a browser — the owner chat first (A1–A3), then groups
 * and private chats (C1, C4, C5, C8). Text only from here; voice notes and files PLAY / download (F4 ticket, L36),
 * the mic says "Voice notes are recorded in the Zinwe app on your PC or phone. You can play them here."
 * A private chat shows "Private chat. Your company owner cannot read it." Polls every 30 s (live F2 is another lane).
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
import { useMember } from "../memberContext";
import { DIRECT_PRIVATE, adminText, adminUnread, chatList, chatTime, chatUnread, firstName, seenWord } from "../model";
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
import { AttachButton, SendTray } from "../../dashboard/chat/ChatFiles";
import { FileStateLine } from "../../dashboard/chat/DrivePicker";
import { useAttach } from "../../dashboard/chat/useAttach";
import { fileStateLine, type DriveTarget } from "../../lib/driveModel";
import type { MemberLineFile } from "../../lib/api/member";

const ticket = (id: string) => memberFileTicket(id);

function FileLine({ file, first, mine, company, owner }: { file: ChatFile; first: string; mine: boolean; company: string; owner: string }): ReactElement {
  const [note, setNote] = useState("");
  // v1.8 (U7, board mc-4): where the file opens (On Drive · opens anywhere, Drive isn't connected, Stopped by …).
  const state = fileStateLine(file, { sender: file.sender?.first_name || first, mine, heldHere: false, company, ownerName: owner, member: true });
  if (isVoiceNote(file)) {
    return <VoicePlayer file={file} first={file.sender?.first_name || first} mine={mine} ownOffline={VOICE_COPY.memberOwnOffline} getTicket={ticket} isOnline={senderOnline} compact />;
  }
  if (!file.available) {
    return (
      <span className="mb-file gone">
        {file.state === "stopped" ? "Not shared any more." : "This file is no longer available."}
        {state?.tone === "stopped" && state.sub ? <small>{state.sub}</small> : null}
      </span>
    );
  }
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
      <button type="button" className="mb-file__btn" onClick={() => void open()} disabled={!!state?.noDownload}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
          <path d="M14 3v5h5" />
        </svg>
        <span>{file.name}</span>
      </button>
      {note ? <small>{note}</small> : state ? <FileStateLine line={state} /> : <small>{`Opens while ${file.sender?.first_name || first}’s PC is on`}</small>}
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
        setLines([...list].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).map((l) => fromLine(l, me.member.id)));
        if (conv.unread > 0) void readConversation(conv.id).then(chats.reload, () => undefined);
      }
      setError("");
    } catch (e) {
      if (!fresh()) return;
      setError(routeMissing(e) ? "Chat isn't on the web yet. Use the Zinwe app on your PC." : errorMessage(e));
    } finally {
      if (fresh()) setLoading(false);
    }
  }, [sel, conv, owner, me.member.id, chats.reload]);

  useEffect(() => {
    setLoading(true);
    setLines([]);
    setMicNote(false);
    void loadThread();
    // Only when the chat changes; polling below keeps it fresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel, conv?.id]);

  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadThread();
    }, 15_000);
    return () => window.clearInterval(id);
  }, [loadThread]);

  const waitingHere = waitingIn(outbox, key).length;
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [lines.length, waitingHere]);

  /** One line out to `chat`; resolves with the line to show, or null when that chat isn't known here any more. */
  const deliver = useCallback(
    async (chat: string, body: string, ref: string, file?: MemberLineFile): Promise<Line | null> => {
      if (chat === "owner") return fromAdmin(await replyToOwner(body, ref, file), owner);
      const id = Number(chat.slice(2));
      if (!chat.startsWith("c:") || !Number.isInteger(id)) return null;
      return fromLine(await postLine(id, body, ref, file), me.member.id);
    },
    [owner, me.member.id],
  );

  // v1.8 (U8, DR7): with `files_send = "drive"` files go to the company's Google Drive (this browser can't keep one);
  // a private 1:1 takes "From Drive" only. Otherwise the menu says to send files from the PC. L36 (no recording) stays.
  const target: DriveTarget | null = sel === "owner" ? { kind: "admin", id: null } : conv ? { kind: conv.kind === "direct" ? "direct" : "group", id: conv.id } : null;
  const attach = useAttach({ route: "member", target: me.files_send === "drive" ? target : null, company: me.company.name });
  // Files picked for one chat never go to another: a chat change empties the tray, the picker and the ask sheet.
  const clearAttach = attach.clear;
  useEffect(() => {
    clearAttach();
  }, [key, clearAttach]);

  const sendFiles = async (body: string, chat: string) => {
    setSending(true);
    setError("");
    const lines = await attach.send(
      async (fileId, caption, _last, _name, isRef, clientRef) => {
        // The tray file's own client_ref, the same on every retry (core C49): a line whose answer was lost is not posted twice.
        const line = await deliver(chat, caption, clientRef, isRef ? { file_ref: fileId } : { file_id: fileId });
        if (line && latest.current.key === chat) setLines((l) => [...l, line]);
        return line;
      },
      { caption: body, chat: title },
    );
    setSending(false);
    if (lines) {
      setText("");
      draftRef.current = null;
      void chats.reload();
    }
  };

  const send = async () => {
    const body = text.trim();
    const chat = key;
    if (attach.has && chat && !sending) {
      void sendFiles(body, chat);
      return;
    }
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
  const canPost = sel === "owner" || (conv ? conv.can_post !== false && !conv.read_only : false);

  return (
    <div className="mb-page mb-page--chat">
      <div className={`mb-chat${picked ? " has-sel" : ""}`}>
        <aside className="mb-chat__list" aria-label="Chats">
          <h1 className="mb-chat__h">Chat</h1>
          {chats.loading ? (
            <p className="mb-muted mb-pad">Loading…</p>
          ) : chats.missing ? (
            <p className="mb-muted mb-pad">Chat isn't on the web yet. Use the Zinwe app on your PC.</p>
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
                    <span className="mb-convo__last">{ownerPreview}</span>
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
                      <span className="mb-convo__last">{c.last ? (c.kind === "group" && c.last.by ? `${firstName(c.last.by)}: ${c.last.text}` : c.last.text) : ""}</span>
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
                          {l.file ? <FileLine file={l.file} first={l.mine ? "Your" : l.who} mine={l.mine} company={me.company.name} owner={owner} /> : null}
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
              {canPost ? <SendTray attach={attach} onRetry={() => void send()} /> : null}
              {canPost ? (
                <form
                  className="mb-compose"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void send();
                  }}
                >
                  <AttachButton attach={attach} className="mb-icon-btn mb-clip" size={20} disabled={sending} />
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
                  <button type="submit" className="mb-send" aria-label={`Send to ${title}`} disabled={(!text.trim() && !attach.has) || sending || attach.busy || attach.blocksSend}>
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
