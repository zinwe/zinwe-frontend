/**
 * The Home "Chats" button (v1.6 HOME-02) as data: which chats are unread (the one rule the sidebar badge uses too)
 * and the short list the menu shows (unread first, then newest, at most 6 as on the board). No React, so node tests can import it.
 */
import type { ChatGroup } from "../../lib/api/chat";
import type { Member } from "../../lib/api/devices";

export const RECENT_MAX = 6;

export interface RecentChat {
  /** `p<member id>` or `g<group id>`, the same keys the chat prefs use. */
  key: string;
  kind: "person" | "group";
  id: number;
  name: string;
  /** Unread lines (0 when it is only marked as unread). */
  unread: number;
  /** Unread lines, or marked as unread: shows in the list's "unread first" part. */
  isUnread: boolean;
  lastAt: string | null;
  preview: string;
  /** Who wrote the newest line, as the preview's prefix: "You:", or a teammate's first name in a group; "" = none. */
  by: string;
}

/** Chats (not lines) with something unread: people and groups with unread lines, plus chats marked as unread. */
export function unreadChatKeys(members: readonly Member[] | undefined, groups: readonly ChatGroup[] | undefined, marked: readonly string[]): Set<string> {
  return new Set([
    ...(members ?? []).filter((m) => m.is_active && (m.unread ?? 0) > 0).map((m) => `p${m.id}`),
    ...(groups ?? []).filter((g) => g.unread > 0).map((g) => `g${g.id}`),
    ...marked,
  ]);
}

function lineOf(text: string | undefined, file: { name?: string } | null | undefined): string {
  const t = (text ?? "").trim();
  if (t) return t;
  return file ? `📎 ${file.name ?? "File"}` : "";
}

/** "You:" for the owner's line; in a group a teammate's first name ("Vikram:"); a person's own reply and system lines: none. */
export function prefixOf(kind: "person" | "group", sender: { kind: "owner" | "member"; name?: string } | null | undefined, system = false): string {
  if (!sender || system) return "";
  if (sender.kind === "owner") return "You:";
  if (kind === "person") return "";
  const first = (sender.name ?? "").trim().split(/\s+/)[0];
  return first ? `${first}:` : "";
}

const time = (iso: string | null): number => {
  const n = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(n) ? 0 : n;
};

export function recentChats(members: readonly Member[] | undefined, groups: readonly ChatGroup[] | undefined, marked: readonly string[]): RecentChat[] {
  const markedSet = new Set(marked);
  const rows: RecentChat[] = [
    ...(groups ?? []).map((g): RecentChat => ({
      key: `g${g.id}`,
      kind: "group",
      id: g.id,
      name: g.name,
      unread: g.unread,
      isUnread: g.unread > 0 || markedSet.has(`g${g.id}`),
      lastAt: g.last_message?.at ?? g.last_message_at,
      preview: lineOf(g.last_message?.text, g.last_message?.file),
      by: prefixOf("group", g.last_message?.by, g.last_message?.system),
    })),
    ...(members ?? [])
      .filter((m) => m.is_active)
      .map((m): RecentChat => ({
        key: `p${m.id}`,
        kind: "person",
        id: m.id,
        name: m.name,
        unread: m.unread ?? 0,
        isUnread: (m.unread ?? 0) > 0 || markedSet.has(`p${m.id}`),
        lastAt: m.last_message?.at ?? null,
        preview: lineOf(m.last_message?.text, m.last_message?.file),
        by: prefixOf("person", m.last_message ? { kind: m.last_message.sender } : null),
      })),
  ];
  rows.sort((a, b) => Number(b.isUnread) - Number(a.isUnread) || time(b.lastAt) - time(a.lastAt) || a.name.localeCompare(b.name));
  return rows.slice(0, RECENT_MAX);
}
