/**
 * Which copy wins (core §3.8, §13 R2 / F5b / L10) and the `fetch: true` reload targets (§3.6, R5). Pure helpers the
 * screens use when they apply live events next to REST copies. Nothing here talks to the network.
 *
 * - Tasks: an event or answer whose `rev` ≤ the held `rev` is dropped (keep a tombstone `rev` after `task.removed`).
 * - Chat lines, admin chat lines, conversations (upsert and removed), `chat.settings`: apply only if the envelope `at`
 *   is newer or equal; ties → higher event `id`. A REST copy of a line is held at `max(own time, edited_at)`.
 * - Line deletes always apply. Read marks only move forward; `admin_chat.read` only upgrades a line.
 * - `task.placed`: apply only if its `updated_at` is newer than the held placement.
 * - A lower event id is never dropped for being lower (late commits, §3.8): only these rules decide.
 */
import { cmpId } from "./ids.ts";
import type { ServerClock } from "./machine.ts";
import type { LiveEvent } from "./types.ts";

// ---- time ----

const ISO = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?)(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?$/i;

/**
 * Microseconds since the epoch for an ISO time, keeping the server's microseconds (Date.parse keeps only ms).
 * `null` when it can't be read. A time without a zone is read as UTC (the server always sends one).
 */
export function isoMicros(iso: string | null | undefined): bigint | null {
  if (!iso) return null;
  const m = ISO.exec(iso.trim());
  if (!m) return null;
  const ms = Date.parse(`${m[1]}${m[3] ?? "Z"}`);
  if (!Number.isFinite(ms)) return null;
  const frac = (m[2] ?? "").padEnd(6, "0").slice(0, 6);
  return BigInt(ms) * 1000n + BigInt(frac);
}

/** -1, 0 or 1 by time; an unreadable time sorts first. */
export function cmpTime(a: string | null | undefined, b: string | null | undefined): number {
  const x = isoMicros(a);
  const y = isoMicros(b);
  if (x === null || y === null) return x === y ? 0 : x === null ? -1 : 1;
  return x < y ? -1 : x > y ? 1 : 0;
}

/** The later of two times (null loses). */
export function laterTime(a: string | null | undefined, b: string | null | undefined): string | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return cmpTime(a, b) >= 0 ? a : b;
}

// ---- snapshots: chat lines, admin chat lines, conversations, chat.settings ----

/** What a screen holds for one object: the envelope `at` + event `id` it came from, or a REST time (`id` null). */
export interface Stamp {
  at: string;
  id: string | null;
}

/** Stamp of an event (use it after applying the event). */
export function stampOf(ev: Pick<LiveEvent, "at" | "id">): Stamp {
  return { at: ev.at, id: ev.id };
}

/**
 * Stamp of a line loaded over REST (L10): `max(own time, edited_at)`, own time = Line `at` or MessageJSON
 * `created_at`.
 */
export function restLineStamp(line: { at?: string | null; created_at?: string | null; edited_at?: string | null }): Stamp {
  const own = line.at ?? line.created_at ?? null;
  return { at: laterTime(own, line.edited_at ?? null) ?? "", id: null };
}

/** Apply a snapshot event? Newer-or-equal `at` wins; on a tie the higher event id wins (a REST copy loses a tie). */
export function snapshotWins(held: Stamp | null | undefined, ev: Pick<LiveEvent, "at" | "id">): boolean {
  if (!held || !held.at) return true;
  const c = cmpTime(ev.at, held.at);
  if (c !== 0) return c > 0;
  if (held.id === null) return true;
  return cmpId(ev.id, held.id) >= 0;
}

// ---- tasks ----

/** Apply a `task.upsert` / `task.removed` (or a REST answer) with `rev`? Only when it is newer than the held `rev`. */
export function taskRevWins(heldRev: number | null | undefined, rev: number): boolean {
  if (heldRev === null || heldRev === undefined) return true;
  return rev > heldRev;
}

/** Apply a `task.placed`? Only when its `updated_at` is newer than the held placement's. */
export function placementWins(heldUpdatedAt: string | null | undefined, updatedAt: string): boolean {
  if (!heldUpdatedAt) return true;
  return cmpTime(updatedAt, heldUpdatedAt) > 0;
}

// ---- read marks ----

/** Move a reader's read mark (`chat.read`, `task.chat.read`)? Only forward. */
export function readMarkWins(heldReadAt: string | null | undefined, readAt: string): boolean {
  if (!heldReadAt) return true;
  return cmpTime(readAt, heldReadAt) > 0;
}

export type DeliveryState = "none" | "delivered" | "read";

const DELIVERY_RANK: Record<DeliveryState, number> = { none: 0, delivered: 1, read: 2 };

/** `admin_chat.read` only upgrades a line: none → delivered → read. */
export function upgradeDelivery(held: DeliveryState | null | undefined, incoming: DeliveryState): DeliveryState {
  const h = held ?? "none";
  return DELIVERY_RANK[incoming] > DELIVERY_RANK[h] ? incoming : h;
}

// ---- lists keyed by id (one line shown once per view, L7) ----

/**
 * Put `item` into `list` by `id`: a new id is appended, a known id is replaced only when `wins(old, item)`.
 * A task thread line arrives as both `task.chat.message.new` and `admin_chat.message.new` (two event ids, one
 * message id): each view keys by the message id, so it shows once. Returns the same array when nothing changed.
 */
export function upsertById<T extends { id: number | string }>(list: readonly T[], item: T, wins: (held: T, next: T) => boolean = () => true): readonly T[] {
  const i = list.findIndex((x) => String(x.id) === String(item.id));
  if (i === -1) return [...list, item];
  if (!wins(list[i], item)) return list;
  const next = list.slice();
  next[i] = item;
  return next;
}

// ---- undo countdown (F5b, D1) ----

/**
 * Seconds left on an Undo, from `my_undo.until` and the server clock (latest `ready` / `hb` / long-poll
 * `server_time` + local time since). Never from `seconds_left` inside an event: it is stale after a replay.
 */
export function undoSecondsLeft(until: string | null | undefined, clock: ServerClock | null, localNow: number): number {
  if (!until) return 0;
  const end = Date.parse(until);
  if (!Number.isFinite(end)) return 0;
  const serverNow = clock ? clock.server + (localNow - clock.local) : localNow;
  return Math.max(0, Math.ceil((end - serverNow) / 1000));
}

// ---- fetch: true (R5, §3.6) ----

export type ReloadTarget =
  /** `GET /api/tasks/<id>/` when `rev` is newer than the held one. */
  | { kind: "task"; taskId: number; rev: number }
  /** The thread's `messages/?after=<highest line id held>`. */
  | { kind: "chat_new"; conversationId: number; lineId: number }
  /** The open thread's last page. */
  | { kind: "chat_edited"; conversationId: number; lineId: number }
  /** The conversation GET. */
  | { kind: "conversation"; conversationId: number }
  /** The admin chat list for that member. */
  | { kind: "admin_chat"; memberId: number; messageId: number }
  /** `GET …/tasks/<id>/chat/?after=`. */
  | { kind: "task_chat"; taskId: number; lineId: number };

function num(data: unknown, key: string): number | null {
  if (!data || typeof data !== "object") return null;
  const v = Number((data as Record<string, unknown>)[key]);
  return Number.isFinite(v) ? v : null;
}

/** For an event with `fetch: true`: what to reload over REST. `null` when the event is whole (or of a type never cut). */
export function reloadTarget(ev: LiveEvent): ReloadTarget | null {
  if (!ev.fetch) return null;
  const d = ev.data;
  switch (ev.type) {
    case "task.upsert": {
      const taskId = num(d, "task_id");
      const rev = num(d, "rev");
      return taskId === null || rev === null ? null : { kind: "task", taskId, rev };
    }
    case "chat.message.new":
    case "chat.message.edited": {
      const conversationId = num(d, "conversation_id");
      const lineId = num(d, "line_id");
      if (conversationId === null || lineId === null) return null;
      return { kind: ev.type === "chat.message.new" ? "chat_new" : "chat_edited", conversationId, lineId };
    }
    case "chat.conversation.upsert": {
      const conversationId = num(d, "conversation_id");
      return conversationId === null ? null : { kind: "conversation", conversationId };
    }
    case "admin_chat.message.new":
    case "admin_chat.message.updated": {
      const memberId = num(d, "member_id");
      const messageId = num(d, "message_id");
      return memberId === null || messageId === null ? null : { kind: "admin_chat", memberId, messageId };
    }
    case "task.chat.message.new": {
      const taskId = num(d, "task_id");
      const lineId = num(d, "line_id");
      return taskId === null || lineId === null ? null : { kind: "task_chat", taskId, lineId };
    }
    default:
      return null;
  }
}
