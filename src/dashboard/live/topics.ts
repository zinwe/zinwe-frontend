/**
 * CHAT-02 (F2): which part of the dashboard a live event concerns, the typing-line store, and the rules for what the
 * web sends while someone types. Pure (no React, no browser): the node tests drive it (tests/v17-chat-live.test.ts).
 * hub.ts wires it to the live client in `src/lib/live/`.
 *
 * Contract: `_v2/contracts/core.md` §3.7 (events), §3.9 (typing), §7.3 (client behaviour), amendments C45 / C47 A1.
 */

/** The shell's team list and group list (unread counts, last line, ticks in the sidebar). */
export const TOPIC_LIST = "chat:list";
/** Team tasks, personal tasks and the task badge. */
export const TOPIC_TASKS = "tasks";
/** The bell and the owner's browser notifications (`feed.changed`). */
export const TOPIC_FEED = "feed";
/** The owner's pins / mutes / marked-unread (`chat.prefs`, C47 A1). */
export const TOPIC_PREFS = "chat:prefs";
/** The owner's chat switches (`chat.settings`). */
export const TOPIC_SETTINGS = "chat:settings";

/** v1.8 (U7): a file's state changed (G3 with `line.file`, applied by `state_at` in driveStore, no thread reload). */
export const TOPIC_FILES = "files";
/** v1.8 (U7): Drive connected / disconnected / rules changed (`drive.changed`). */
export const TOPIC_DRIVE = "drive";

/** A group or direct conversation thread. */
export const groupTopic = (conversationId: number): string => `chat:g${conversationId}`;
/** The owner's chat with one member (admin chat, `Message` rows). */
export const adminTopic = (memberId: number): string => `chat:a${memberId}`;
/** One task's thread. */
export const taskTopic = (taskId: number): string => `chat:t${taskId}`;

/** Typing rooms (§3.9): same ids as the thread topics. */
export const groupRoom = (conversationId: number): string => `g${conversationId}`;
export const adminRoom = (memberId: number): string => `a${memberId}`;
export const taskRoom = (taskId: number): string => `t${taskId}`;

function obj(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * The topics one event touches. Unknown event types give `[]` (ignored, §3.7 "unknown events"). `fetch: true` events
 * carry the same id keys (`conversation_id`, `member_id`, `task_id`), so one rule serves both shapes.
 */
export function topicsOf(type: string, data: unknown): string[] {
  const d = obj(data);
  const out: string[] = [];
  const conv = num(d?.conversation_id) ?? num(obj(d?.conversation)?.id);
  const member = num(d?.member_id);
  const task = num(d?.task_id);
  // G3 (spec §3.10): a whole `line.file` is applied on its own by `state_at`; the thread is not reloaded, so the
  // line's body and `edited_at` stay as held and nothing shows "edited". A cut event (no file) reloads as before.
  if (type === "chat.message.edited" && d?.reason === "file_state" && obj(obj(d.line)?.file)) return [TOPIC_FILES];
  switch (type) {
    case "drive.changed":
      out.push(TOPIC_DRIVE);
      break;
    case "chat.message.new":
    case "chat.message.edited":
    case "chat.message.deleted":
    case "chat.read":
    case "chat.conversation.removed":
      out.push(TOPIC_LIST);
      if (conv !== null) out.push(groupTopic(conv));
      if (type === "chat.message.new") out.push(TOPIC_FEED);
      break;
    case "chat.conversation.upsert":
      out.push(TOPIC_LIST);
      if (conv !== null) out.push(groupTopic(conv));
      // C47 A1 `reason: "flags"`: the member's own pin / mute / unread mark; the owner sees it as prefs.
      if (d?.reason === "flags") out.push(TOPIC_PREFS);
      break;
    case "chat.prefs":
      out.push(TOPIC_PREFS);
      break;
    case "chat.settings":
      out.push(TOPIC_SETTINGS, TOPIC_LIST);
      break;
    case "admin_chat.message.new":
    case "admin_chat.message.updated":
    case "admin_chat.message.deleted": // C45: a hard-deleted line (the card of an undone approve)
    case "admin_chat.read":
      out.push(TOPIC_LIST);
      if (member !== null) out.push(adminTopic(member));
      if (type === "admin_chat.message.new") out.push(TOPIC_FEED);
      break;
    case "task.upsert":
    case "task.removed":
    case "task.placed":
      out.push(TOPIC_TASKS);
      if (type !== "task.placed") out.push(TOPIC_FEED);
      if (task !== null) out.push(taskTopic(task));
      break;
    case "task.chat.message.new":
    case "task.chat.read":
      out.push(TOPIC_TASKS);
      if (task !== null) out.push(taskTopic(task));
      break;
    case "feed.changed":
      out.push(TOPIC_FEED);
      break;
    default:
      break;
  }
  return out;
}

/** True when a hook watching `watched` should reload for an event with `topics`. */
export function touches(watched: readonly string[], topics: readonly string[]): boolean {
  return topics.some((t) => watched.includes(t));
}

/** C45: the line an `admin_chat.message.deleted` event removes, so a just-sent copy kept locally goes too. */
export function deletedAdminLine(type: string, data: unknown): { memberId: number; messageId: number } | null {
  if (type !== "admin_chat.message.deleted") return null;
  const d = obj(data);
  const memberId = num(d?.member_id);
  const messageId = num(d?.message_id);
  return memberId === null || messageId === null ? null : { memberId, messageId };
}

// ---- typing line (§3.9) ----

export interface TypingEntry {
  name: string;
  /** Local ms when the indicator expires (`expires_in` after the frame). */
  until: number;
}

/** room → who → entry. Never mutated: every change returns a new object. */
export type TypingState = Readonly<Record<string, Readonly<Record<string, TypingEntry>>>>;

export const EMPTY_TYPING: TypingState = {};

export interface TypingFrame {
  room: string;
  by: { kind: string; member_id: number | null; name: string };
  state: "on" | "off";
  /** Seconds the indicator stays without a refresh. */
  expiresIn: number;
}

function typingKey(by: TypingFrame["by"]): string {
  return `${by.kind}:${by.member_id ?? "-"}`;
}

/** Apply one `typing` frame. `off` removes the person at once; `on` (re)starts the expiry. */
export function typingApply(state: TypingState, frame: TypingFrame, now: number): TypingState {
  const key = typingKey(frame.by);
  const room = state[frame.room] ?? {};
  if (frame.state === "off") {
    if (!(key in room)) return state;
    const { [key]: _gone, ...rest } = room;
    void _gone;
    const next = { ...state };
    if (Object.keys(rest).length === 0) delete (next as Record<string, unknown>)[frame.room];
    else (next as Record<string, unknown>)[frame.room] = rest;
    return next;
  }
  const seconds = Number.isFinite(frame.expiresIn) && frame.expiresIn > 0 ? Math.min(frame.expiresIn, 30) : 6;
  return { ...state, [frame.room]: { ...room, [key]: { name: frame.by.name, until: now + seconds * 1000 } } };
}

/** Drop entries that ran out. Returns the same object when nothing expired. */
export function typingSweep(state: TypingState, now: number): TypingState {
  let changed = false;
  const next: Record<string, Record<string, TypingEntry>> = {};
  for (const [room, people] of Object.entries(state)) {
    const keep: Record<string, TypingEntry> = {};
    for (const [key, entry] of Object.entries(people)) {
      if (entry.until > now) keep[key] = entry;
      else changed = true;
    }
    if (Object.keys(keep).length > 0) next[room] = keep;
    else changed = true;
  }
  return changed ? next : state;
}

/** The soonest expiry in the store, or null when empty (so the hub sets one timer). */
export function typingNextExpiry(state: TypingState): number | null {
  let soonest: number | null = null;
  for (const people of Object.values(state)) for (const e of Object.values(people)) if (soonest === null || e.until < soonest) soonest = e.until;
  return soonest;
}

/** First names of who is typing in a room now (not yet expired), in a stable order. */
export function typingNames(state: TypingState, room: string | null, now: number): string[] {
  if (!room) return [];
  const people = state[room];
  if (!people) return [];
  return Object.entries(people)
    .filter(([, e]) => e.until > now)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, e]) => e.name.trim().split(/\s+/)[0] || "Someone");
}

/** The line under the thread: "Priya is typing…", "Priya and Karan are typing…", "Priya, Karan and 2 others are typing…". */
export function typingText(names: readonly string[]): string {
  if (names.length === 0) return "";
  if (names.length === 1) return `${names[0]} is typing…`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing…`;
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]} are typing…`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} others are typing…`;
}

// ---- what to send while typing (§3.9) ----

/** Ask the server to show "typing" again this often while keys keep coming. */
export const TYPING_REFRESH_MS = 4_000;

export interface TypingSent {
  /** The room we last said `on` for, or null when nothing is on. */
  room: string | null;
  /** Local ms of that `on`. */
  at: number;
}

export const NOT_TYPING: TypingSent = { room: null, at: 0 };

export interface TypingStepResult {
  ops: Array<{ room: string; state: "on" | "off" }>;
  next: TypingSent;
}

/**
 * One look at the composer: `room` (null = none), whether it has text, and the clock. `on` at the first key and again
 * every 4 s while the text keeps changing; `off` when it empties, the room changes or the composer goes away.
 */
export function typingStep(prev: TypingSent, room: string | null, hasText: boolean, now: number): TypingStepResult {
  const ops: TypingStepResult["ops"] = [];
  let next = prev;
  if (prev.room !== null && (prev.room !== room || !hasText)) {
    ops.push({ room: prev.room, state: "off" });
    next = NOT_TYPING;
  }
  if (room !== null && hasText) {
    if (next.room !== room || now - next.at >= TYPING_REFRESH_MS) {
      ops.push({ room, state: "on" });
      next = { room, at: now };
    }
  }
  return { ops, next };
}

// ---- connection banner ("Reconnecting…", board DashChat) ----

export interface BannerStatus {
  phase: string;
  stretchPolls: boolean;
}

const RETRYING = new Set(["ticketing", "connecting", "waiting", "polling"]);

/**
 * Show "Reconnecting…" only when the channel worked in this tab and has been down past the grace (the polls are back to
 * today's rate). Never when live is off for the company or the server is old: those keep polling quietly.
 */
export function showReconnecting(status: BannerStatus, everSynced: boolean): boolean {
  return everSynced && !status.stretchPolls && RETRYING.has(status.phase);
}

/**
 * Several "Reconnecting…" bars can be mounted at once (the Chat page and up to 3 docked windows); the person is told
 * once. The Chat page's bar (`main`) wins, else the one mounted first. Returns its id (null when none is mounted).
 */
export function visibleBarId(list: ReadonlyArray<{ id: string; main: boolean }>): string | null {
  return (list.find((b) => b.main) ?? list[0])?.id ?? null;
}
