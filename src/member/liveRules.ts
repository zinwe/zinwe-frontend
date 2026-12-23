/**
 * L86 (web-mchat): the member web on the live channel, as pure rules (`node --test`, tests/v17-member-mchat.test.ts).
 *
 * One subject `m<id>` (core §3.2) carries the member's chat events; they reach the screens as hub topics
 * (dashboard/live/topics.ts): the owner chat is `chat:a<my member id>` (admin chat events name the member), a group or
 * direct chat is `chat:g<conversation id>`, the chat list is `chat:list`, tasks are `tasks`. Typing rooms (§3.9):
 * `a<my member id>` with the owner, `g<conversation id>` in a group or direct chat.
 */
import { TOPIC_LIST, TOPIC_TASKS, adminRoom, adminTopic, groupRoom, groupTopic } from "../dashboard/live/topics.ts";

/** The chat list and the Unread chats card. */
export const LIST_TOPICS: readonly string[] = [TOPIC_LIST];
/** My tasks (Home, Tasks). */
export const TASK_TOPICS: readonly string[] = [TOPIC_TASKS];

/** Today's polls, kept as the fallback when the live channel is off or down (stretched to 5 min while it is healthy). */
export const THREAD_POLL_MS = 15_000;
export const LIST_POLL_MS = 30_000;

/** The topic of the chat on screen: `sel` is "owner", a conversation id, or null (nothing open). */
export function threadTopic(sel: string | null, convId: number | null | undefined, me: number): string | null {
  if (sel === "owner") return adminTopic(me);
  return sel && convId ? groupTopic(convId) : null;
}

/** The typing room of the chat on screen (same rule as `threadTopic`). */
export function threadRoom(sel: string | null, convId: number | null | undefined, me: number): string | null {
  if (sel === "owner") return adminRoom(me);
  return sel && convId ? groupRoom(convId) : null;
}

/**
 * When to tell the server a group or direct chat was read (C8), so the others' "Seen" turns on. `held` = the newest
 * line from someone else this tab already marked (undefined = first load of this chat here), `newest` = the newest
 * line from someone else in the answer, `unread` = the list's count. The first load marks only when the list says
 * unread; after that, every newer line from someone else is marked once (an event's reload comes before the list's).
 */
export function readDue(held: number | undefined, newest: number, unread: number): { mark: number; read: boolean } {
  if (held === undefined) return { mark: newest, read: unread > 0 };
  return newest > held ? { mark: newest, read: true } : { mark: held, read: false };
}

/** The newest line id from someone else (0 = none). */
export function newestFromOthers(lines: ReadonlyArray<{ id: number; mine: boolean }>): number {
  return lines.reduce((n, l) => (!l.mine && l.id > n ? l.id : n), 0);
}

export const CHAT_COPY = {
  /** An old backend without the member chat routes (404 on the routes themselves). */
  notOnWeb: "Chat isn't on the web yet. Use the Zinwe app on your PC.",
  /** The routes exist, but this chat answers 404: it was removed, or this member left it. */
  gone: "This chat isn't available any more.",
  /** Board MemberChat `.mc-conn`: the bold word, then the sentence. */
  reconnectingHead: "Reconnecting…",
  reconnectingBody: "New messages show as soon as the connection is back.",
} as const;

/** The thread's error line for a 404: the old-backend sentence only when the chat routes themselves are missing. */
export function threadMissingText(routesMissing: boolean): string {
  return routesMissing ? CHAT_COPY.notOnWeb : CHAT_COPY.gone;
}

/** A small stable tag for a member token, so the hub can tell two sign-ins apart without keeping the token. */
export function tokenTag(token: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < token.length; i++) {
    h ^= token.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}
