/**
 * L83 (1), DECISIONS D1: every toast that carries an Undo stays 3 s, on every screen (task sheet, QuickAdd, Day
 * board, Home "Needs you", Remote, the announcement bar's Undo note, the Support button's "hidden" note). A toast
 * with no Undo keeps its own timing. Pure, so the unit tests import it.
 */
export const UNDO_TOAST_MS = 3000;

/** How long a toast stays: 3 s with an Undo, else the screen's own timing. */
export function toastMs(hasUndo: boolean, otherwise: number): number {
  return hasUndo ? UNDO_TOAST_MS : otherwise;
}
