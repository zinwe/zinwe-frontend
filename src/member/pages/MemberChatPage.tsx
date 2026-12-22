/**
 * TASK-06 / CHAT (F9; board MemberChat): the member's chats in a browser — the owner chat first (A1–A3), then groups
 * and private chats (C1, C4, C5, C8). Text only from here; voice notes and files PLAY / download (F4 ticket, L36),
 * the mic says "Voice notes are recorded in the Zinwe app on your PC or phone. You can play them here."
 * A private chat shows "Private chat. Your company owner cannot read it." Polls every 30 s (live F2 is another lane).
 * Phones (≤ 760 px): the list, or one chat with a Back button.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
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
  type LineJSON,
} from "../../lib/api/member";
import { normaliseFile, type ChatFile } from "../../lib/chatFileModel";
import { VOICE_COPY, isVoiceNote, voicePreview } from "../../lib/voiceNote";
import { VoicePlayer } from "../../dashboard/chat/VoicePlayer";
import { useMember } from "../memberContext";
import { DIRECT_PRIVATE, adminText, adminUnread, chatList, chatTime, chatUnread, firstName, seenWord, type AdminMessageJSON } from "../model";
import { Avatar } from "../parts";
import { useMemberChats } from "../useMemberData";
import { useNow } from "../useNow";

interface Line {
  key: string;
  mine: boolean;
  who: string;
  text: string;
  at: string;
  edited: boolean;
  deleted: boolean;
  seen: number;
  file: ChatFile | null;
  task: { title: string; status: string } | null;
}

function fromAdmin(m: AdminMessageJSON, owner: string): Line {
  return {
    key: `a${m.id}`,
    mine: m.sender === "member",
    who: m.sender === "member" ? "You" : owner,
    text: adminText(m),
    at: m.created_at,
    edited: !!m.edited_at,
    deleted: false,
    seen: m.sender === "member" && m.read_by_owner ? 1 : 0,
    file: normaliseFile(m.file),
    task: m.task ? { title: m.task.title, status: m.task.status } : null,
  };
}

function fromLine(l: LineJSON, me: number): Line {
  const mine = l.by.kind === "member" && l.by.member_id === me;
  return {
    key: `l${l.id}`,
    mine,
    who: mine ? "You" : firstName(l.by.name || "Owner"),
    text: l.body,
    at: l.at,
    edited: !!l.edited,
    deleted: !!l.deleted,
    seen: (l.seen_by ?? []).filter((p) => p.member_id !== me).length,
    file: normaliseFile(l.file),
    task: null,
  };
}

const ticket = (id: string) => memberFileTicket(id);

function FileLine({ file, first, mine }: { file: ChatFile; first: string; mine: boolean }): ReactElement {
  const [note, setNote] = useState("");
  if (isVoiceNote(file)) {
    return <VoicePlayer file={file} first={file.sender?.first_name || first} mine={mine} getTicket={ticket} isOnline={senderOnline} compact />;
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
  const endRef = useRef<HTMLDivElement>(null);
  const now = useNow();

  const unread = chatUnread(chats.convs, chats.admin);
  useEffect(() => setUnread(unread), [unread, setUnread]);

  const loadThread = useCallback(async () => {
    if (!sel) return;
    try {
      if (sel === "owner") {
        const list = await adminChat();
        setLines([...list].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)).map((m) => fromAdmin(m, owner)));
        if (adminUnread(list) > 0) void readAdminChat().then(chats.reload, () => undefined);
      } else if (conv) {
        const list = await conversationLines(conv.id);
        setLines([...list].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).map((l) => fromLine(l, me.member.id)));
        if (conv.unread > 0) void readConversation(conv.id).then(chats.reload, () => undefined);
      }
      setError("");
    } catch (e) {
      setError(routeMissing(e) ? "Chat isn't on the web yet. Use the Zinwe app on your PC." : errorMessage(e));
    } finally {
      setLoading(false);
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

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [lines.length]);

  const send = async () => {
    const body = text.trim();
    if (!body || sending || !sel) return;
    setSending(true);
    setError("");
    const ref = `w${Date.now().toString(36)}`;
    try {
      if (sel === "owner") {
        const m = await replyToOwner(body, ref);
        setLines((l) => [...l, fromAdmin(m, owner)]);
      } else if (conv) {
        const l = await postLine(conv.id, body, ref);
        setLines((x) => [...x, fromLine(l, me.member.id)]);
      }
      setText("");
      void chats.reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSending(false);
    }
  };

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
                          {l.text && !(l.file && isVoiceNote(l.file) && /^📎|^Voice note/.test(l.text)) ? <span className="mb-bubble__text">{l.text}</span> : null}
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
                  <input id="mb-msg" className="mb-inp" placeholder={`Message ${title}…`} value={text} maxLength={4000} onChange={(e) => setText(e.target.value)} autoComplete="off" />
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
