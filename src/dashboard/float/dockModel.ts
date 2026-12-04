/**
 * The docked chat windows as plain data (v1.6 HOME-03): no React, no CSS, so node tests can import it.
 * Windows are people and groups (`p<id>` / `g<id>`), newest last; a 4th drops the oldest. How many show depends on
 * the width: 3 from 1180 px, 2 from 761 to 1179 px, 1 on a phone (owner D5). The rest are kept (chips on a phone).
 */
import type { ChatGroup } from "../../lib/api/chat";
import type { ChatBubbleRequest } from "../features/chatBubble";

export type DockTarget = { kind: "person"; request: ChatBubbleRequest } | { kind: "group"; group: ChatGroup };

export interface DockWin {
  /** `p<member id>` or `g<group id>`: one window per chat. */
  key: string;
  target: DockTarget;
  min: boolean;
}

/** Windows kept at once (the widest layout). */
export const MAX_WINS = 3;
export const DESKTOP_MIN = 1180;
export const PHONE_MAX = 760;

export function keyOf(target: DockTarget): string {
  return target.kind === "person" ? `p${target.request.person.id}` : `g${target.group.id}`;
}

/** How many windows fit side by side at this viewport width. */
export function visibleCount(width: number): number {
  if (width >= DESKTOP_MIN) return 3;
  if (width > PHONE_MAX) return 2;
  return 1;
}

/** Open (or bring back, expanded and newest) a chat. The same person's same request is a no-op. */
export function openWin(wins: readonly DockWin[], target: DockTarget): readonly DockWin[] {
  const key = keyOf(target);
  const current = wins.find((w) => w.key === key);
  if (current && target.kind === "person" && current.target.kind === "person" && current.target.request === target.request) return wins;
  return [...wins.filter((w) => w.key !== key), { key, target, min: false }].slice(-MAX_WINS);
}

export function closeWin(wins: readonly DockWin[], key: string): readonly DockWin[] {
  return wins.filter((w) => w.key !== key);
}

export function setWinMin(wins: readonly DockWin[], key: string, min: boolean): readonly DockWin[] {
  return wins.map((w) => (w.key === key ? { ...w, min } : w));
}

/** The newest N windows that show at this width, in order; the others stay in the store. */
export function shown(wins: readonly DockWin[], width: number): readonly DockWin[] {
  return wins.slice(-visibleCount(width));
}

/** The windows kept but not shown (the phone's chips; a 2-wide screen's third). */
export function kept(wins: readonly DockWin[], width: number): readonly DockWin[] {
  return wins.slice(0, Math.max(0, wins.length - visibleCount(width)));
}
