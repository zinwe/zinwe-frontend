/**
 * Event ids and cursors (core §3.6, §3.8). Ids are strings of digits (outbox row ids) and can pass 2^53, so they are
 * compared as digit strings, never as numbers.
 */

/** How many recent event ids the client remembers for dedupe (core §3.8). */
export const DEDUPE_SIZE = 500;

const DIGITS = /^\d+$/;

function trimZeros(s: string): string {
  const t = s.replace(/^0+/, "");
  return t === "" ? "0" : t;
}

/** -1, 0 or 1. Digit strings compare by value; anything else falls back to plain string order. */
export function cmpId(a: string, b: string): number {
  if (DIGITS.test(a) && DIGITS.test(b)) {
    const x = trimZeros(a);
    const y = trimZeros(b);
    if (x.length !== y.length) return x.length < y.length ? -1 : 1;
    return x < y ? -1 : x > y ? 1 : 0;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The later of two cursors; `null` loses. Cursors only move forward except on `resync` (machine.ts). */
export function maxCursor(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  return cmpId(a, b) >= 0 ? a : b;
}

/** The id window after seeing `id`: newest last, at most `size` ids. Returns the same array when `id` is known. */
export function remember(seen: readonly string[], id: string, size = DEDUPE_SIZE): readonly string[] {
  if (seen.includes(id)) return seen;
  const next = seen.length >= size ? seen.slice(seen.length - size + 1) : seen.slice();
  next.push(id);
  return next;
}
