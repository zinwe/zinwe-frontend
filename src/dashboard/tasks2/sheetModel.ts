/**
 * INT-17W (L77 F4/F5 (1), (2)): pure parts of the New task sheet's keys and of the tasks toast.
 * No React here: the unit tests run it under plain Node.
 */

/**
 * What Escape closes inside the New task / Edit task sheet. An open inner list ("Add people or a group", a checklist
 * item's "Who does it") closes on its own and the sheet stays; only with no inner list open does Escape close the
 * sheet (L77 F4/F5 (1)).
 */
export function escapeTarget(key: string, open: { pick: boolean; ownerPick: number }): "picker" | "owner" | "sheet" | null {
  if (key !== "Escape") return null;
  if (open.pick) return "picker";
  if (open.ownerPick >= 0) return "owner";
  return "sheet";
}

/** A plain line stays 4.5 s; a line with Undo 5 s (as before v1.7). */
export const TOAST_MS = 4500;
export const TOAST_UNDO_MS = 5000;
/** Day board actions only (L77 F4/F5 (2), D1): "Approved · Undo" for 3 s. */
export const DAY_UNDO_MS = 3000;

/** Options a caller may pass with a toast line. */
export interface SayOpts {
  /** A Day board action: the 3 s "Approved · Undo" form. */
  day?: boolean;
}

/** How long a toast stays and the words before its Undo button. */
export function toastPlan(text: string, hasUndo: boolean, opts?: SayOpts): { ms: number; text: string } {
  if (!hasUndo) return { ms: TOAST_MS, text };
  if (opts?.day) return { ms: DAY_UNDO_MS, text: `${text} ·` };
  return { ms: TOAST_UNDO_MS, text };
}
