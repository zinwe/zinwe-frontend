import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import { Link } from "react-router-dom";
import { GroupAvatar } from "../chat/GroupAvatar";
import { useChatPrefs } from "../chat/prefs";
import { useChatBubble } from "../features/chatBubble";
import { MemberAvatar } from "../team/Avatar";
import { useShell } from "../shell/shellContext";
import { useNow } from "../time";
import { clockTime } from "../ui/time";
import { ZIcon } from "../ui/ZIcon";
import { INHERIT_TINT, avatarStyle, dotColor, initialsOf } from "../float/people";
import { presenceOf } from "../features/memberStatus";
import { recentChats, type RecentChat } from "./recentChats";
import "../../styles/dash13/float.css";

/** The board's time on a row: "2:48 PM" today, "Fri, 4 Dec" (en-GB, as the Chat list) before. */
function whenOf(iso: string, now: number): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Date(now).toDateString() === d.toDateString() ? clockTime(d) : d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
}

/**
 * The Home "Chat" button (v1.6 HOME-02, board DashHome "Recent chats"): the unread count on the button (the same
 * number as the sidebar Chat badge), and a menu of the chats that matter now, unread first then newest. Picking one
 * docks its window (a bottom sheet on a phone). Arrow keys move, Esc closes and returns focus to the button.
 */
export function ChatsMenu({ where = "head" }: { where?: "head" | "row" } = {}): ReactElement {
  const { members, groups, unreadChats } = useShell();
  const prefs = useChatPrefs();
  const bubble = useChatBubble();
  const now = useNow(30_000);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const rows = recentChats(members, groups, prefs.marked);

  useEffect(() => {
    if (open) list.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [open]);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };
  const pick = (r: RecentChat) => {
    close(false);
    if (r.kind === "group") {
      const g = groups?.find((x) => x.id === r.id);
      if (g) bubble.openGroup(g);
      return;
    }
    const m = members?.find((x) => x.id === r.id);
    if (m) bubble.open({ person: { id: m.id, name: m.name, email: m.email } });
  };
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const items = Array.from(list.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0 || !items.length) return;
    e.preventDefault();
    items[(at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
  };

  return (
    <span className={where === "head" ? "zh-sc zh-desk" : "zh-sc"} onKeyDown={onKey}>
      <button ref={button} type="button" className="z-btn sm zh-chats" aria-expanded={open} aria-haspopup="true" onClick={() => setOpen((o) => !o)}>
        <ZIcon name="chat" size={15} stroke={2} />
        Chat
        {unreadChats > 0 ? (
          <span className="zh-cnt" aria-label={`${unreadChats} unread`}>
            {unreadChats > 99 ? "99+" : unreadChats}
          </span>
        ) : null}
      </button>
      {open ? (
        <>
          <button type="button" className="zh-scrim" tabIndex={-1} aria-label="Close" onClick={() => close(true)} />
          <section className="zfl-panel zh-pop" aria-label="Recent chats">
            <header className="zf-phead">
              <b>Recent chats</b>
              <button type="button" className="zh-x" aria-label="Close" onClick={() => close(true)}>
                <ZIcon name="close" size={16} stroke={2} />
              </button>
              <small>{unreadChats > 0 ? `${unreadChats} ${unreadChats === 1 ? "chat" : "chats"} with new messages` : "The newest chats."}</small>
            </header>
            {rows.length === 0 ? (
              <div className="zf-pempty">
                <b>No chats yet.</b>
              </div>
            ) : (
              <ul className="zf-plist" ref={list}>
                {rows.map((r) => {
                  const m = r.kind === "person" ? members?.find((x) => x.id === r.id) : undefined;
                  return (
                    <li key={r.key}>
                      <button type="button" className="zf-row" aria-label={`${r.name}${r.unread ? `, ${r.unread} new` : ""}`} onClick={() => pick(r)}>
                        {r.kind === "group" ? (
                          <GroupAvatar group={groups?.find((g) => g.id === r.id) ?? { id: r.id, icon: "" }} size={34} />
                        ) : (
                          <span className="zfl-av" aria-hidden="true" style={avatarStyle(m?.role, 34)}>
                            <MemberAvatar member={{ id: r.id, name: r.name, picture: m?.picture }} size={34} initials={initialsOf(r.name)} style={INHERIT_TINT} />
                            {m ? <span className="zfl-dot" data-presence={presenceOf(m.device)} style={{ background: dotColor(presenceOf(m.device)) }} /> : null}
                          </span>
                        )}
                        <span className="zf-who">
                          <b style={{ fontWeight: r.isUnread ? 700 : 600 }}>{r.name}</b>
                          <small>{r.preview ? (r.by ? `${r.by} ${r.preview}` : r.preview) : r.kind === "group" ? "Group" : "No messages yet"}</small>
                        </span>
                        <span className="zh-side">
                          {r.lastAt ? <small>{whenOf(r.lastAt, now)}</small> : null}
                          {r.unread > 0 ? <span className="zf-count">{r.unread}</span> : r.isUnread ? <span className="zf-count" aria-label="Marked unread">•</span> : null}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            <Link className="zf-pall" to="/app/chat" onClick={() => close(false)}>
              Open full chat →
            </Link>
          </section>
        </>
      ) : null}
    </span>
  );
}
