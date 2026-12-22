/**
 * CHAT-02 (F2) wave 7: the rate rules for live reloads. Pure (clock and timers are passed in), so the node tests drive
 * them (tests/v17-chat-live.test.ts).
 */

import { STRETCHED_POLL_MS } from "../../lib/live/machine.ts";

/** Bell and notification polls stay this tight while live is healthy: some bell items (announcements, alerts) have no event. */
export const FEED_STRETCH_MS = 120_000;

/** `pollIntervalMs` with a cap: `capMs` (default the 5 min safety poll), or `false` for "never stretch". */
export function stretchedMs(todayMs: number, v: { stretchPolls: boolean }, capMs: number | false = STRETCHED_POLL_MS): number {
  if (capMs === false || !v.stretchPolls) return todayMs;
  return Math.max(todayMs, Math.min(capMs, STRETCHED_POLL_MS));
}

export interface Clock {
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
}

export const REAL_CLOCK: Clock = {
  now: () => Date.now(),
  setTimer: (fn, ms) => window.setTimeout(fn, ms),
  clearTimer: (handle) => window.clearTimeout(handle as number),
};

/** At most one reload per second per hook; a burst still ends with one trailing reload (never starved). */
export const RELOAD_GAP_MS = 1000;
/** A hook that ran this recently does not reload again for a `synced` / `reload` note. */
export const SETTLE_MS = 3000;
/** A (re)connect staggers its reloads over this window instead of firing about ten GETs at once. */
export const RELOAD_JITTER_MS = 1500;

export interface Throttle {
  /** Ask for a run: now when the gap has passed, else once at the end of the gap. */
  call: () => void;
  cancel: () => void;
}

/** Leading + trailing throttle: the first call runs at once, the rest of a burst collapses into one run `gapMs` later. */
export function createThrottle(fn: () => void, gapMs: number, clock: Clock = REAL_CLOCK): Throttle {
  let last = Number.NEGATIVE_INFINITY;
  let timer: unknown = null;
  const run = () => {
    timer = null;
    last = clock.now();
    fn();
  };
  return {
    call() {
      if (timer !== null) return; // a trailing run is already booked
      const wait = last + gapMs - clock.now();
      if (wait <= 0) run();
      else timer = clock.setTimer(run, wait);
    },
    cancel() {
      if (timer !== null) clock.clearTimer(timer);
      timer = null;
    },
  };
}

export type ReloadNote = { kind: "synced"; replayed: number } | { kind: "reload"; reason: string };

export type Verdict = "skip" | "stagger";

/** Topics whose data carries counts (`chat.unread`, task badges, the bell) and must be re-read after a reconnect (§3.8). */
const COUNT_TOPICS: readonly string[] = ["chat:list", "tasks", "feed"];

/**
 * What a hook watching `watched` does for a `synced` / `reload` note:
 *  - skip when it ran within `SETTLE_MS` (it just loaded: right after mount, or right after an event);
 *  - `synced`: skip the tab's first one (nothing was missed yet) and any hook with no counts (a thread: replayed
 *    events already reloaded it); the rest stagger;
 *  - `reload` (fresh / resync): the cursor gap means events may be lost, so every hook that did not just run reloads, staggered.
 */
export function reloadVerdict(note: ReloadNote, ctx: { watched: readonly string[]; sinceRunMs: number; firstSynced: boolean }): Verdict {
  if (ctx.sinceRunMs < SETTLE_MS) return "skip";
  if (note.kind === "reload") return "stagger";
  if (ctx.firstSynced) return "skip";
  return ctx.watched.some((t) => COUNT_TOPICS.includes(t)) ? "stagger" : "skip";
}

/** Delay for a staggered reload from `rand` in [0, 1). */
export function staggerMs(rand: number): number {
  return Math.round(Math.min(Math.max(rand, 0), 0.999999) * RELOAD_JITTER_MS);
}
