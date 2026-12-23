/**
 * INT-17W (L77 F4/F5 (1), (2)): pure parts of the New task sheet's keys and of the tasks toast.
 * No React here: the unit tests run it under plain Node.
 */
import { UNDO_TOAST_MS } from "../ui/toastTiming.ts";

/** Which inner list a key came from: "Add people or a group" (`.tv-who`) or a checklist item's "Who does it" (`.tv-own`). */
export type InnerList = "who" | "own";

/**
 * What Escape closes inside the New task / Edit task sheet. An open inner list ("Add people or a group", a checklist
 * item's "Who does it") closes on its own and the sheet stays; only with no inner list open does Escape close the
 * sheet (L77 F4/F5 (1)). The list the key came FROM goes first (int17 review 1/8): Escape inside an item's list closes
 * that list, never the people picker, even if both were somehow open; a key from outside any open list closes the
 * list that is open.
 */
export function escapeTarget(key: string, from: InnerList, open: { pick: boolean; ownerPick: number }): "picker" | "owner" | "sheet" | null {
  if (key !== "Escape") return null;
  const own = open.ownerPick >= 0;
  // The list the key came from first; then whichever other list is still open; only then the sheet.
  if (from === "who") return open.pick ? "picker" : own ? "owner" : "sheet";
  return own ? "owner" : open.pick ? "picker" : "sheet";
}

/**
 * Opening one inner list closes the other (int17 review 1/8), so at most one list is open and Escape always has one
 * clear target. `which` is the list being toggled; returns the state patch.
 */
export function toggleInner(which: InnerList, open: { pick: boolean; ownerPick: number }, item = -1): { pick: boolean; ownerPick: number } {
  if (which === "who") return { pick: !open.pick, ownerPick: -1 };
  return { pick: false, ownerPick: open.ownerPick === item ? -1 : item };
}

/**
 * A plain line stays 4.5 s. L83 (1): D1 wins for every toast that carries an Undo: 3 s, so QuickAdd "Sent to … · Undo"
 * (5 s before v1.8) now matches the Day board and the server undo toasts. Its words are unchanged.
 */
export const TOAST_MS = 4500;
export const TOAST_UNDO_MS = UNDO_TOAST_MS;
/**
 * The server undo of an owner action (DECISIONS D1, L2, L77 F4/F5 (2)): "Approved · Undo" for 3 s. Day board actions
 * and the v1.6 Approved / Reopened / Cancelled toasts (tasks2 `undoToast`) use it; nothing else does.
 */
export const DAY_UNDO_MS = UNDO_TOAST_MS;

/** Options a caller may pass with a toast line. */
export interface SayOpts {
  /** A Day board action: the 3 s "Approved · Undo" form. */
  day?: boolean;
  /** v1.6 TASK-03: an Approved / Reopened / Cancelled the server lets you undo: the same 3 s "word · Undo" form (D1, L2). */
  undoAction?: boolean;
}

/** How long a toast stays and the words before its Undo button. */
export function toastPlan(text: string, hasUndo: boolean, opts?: SayOpts): { ms: number; text: string } {
  if (!hasUndo) return { ms: TOAST_MS, text };
  if (opts?.day || opts?.undoAction) return { ms: DAY_UNDO_MS, text: `${text} ·` };
  return { ms: TOAST_UNDO_MS, text };
}
