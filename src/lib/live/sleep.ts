/**
 * Sleep detection for the browser (core §3.10: "PC wakes from sleep → reconnect at once, don't wait for the 45 s
 * timer"). Browsers have no wake event, so a steady tick watches the wall clock: a tick that arrives much later than
 * planned means the machine slept (or the tab froze), and `onWake` runs.
 *
 * Hidden tabs are skipped: browsers throttle their timers (Chrome runs them about once a minute), which would look
 * like sleep every minute. The first tick after the tab is shown again is skipped too: its gap runs from the last
 * throttled hidden tick, so it can be 30-60 s with no sleep at all, and a false wake would drop a healthy socket.
 * When the tab is shown again, the client's `visible` probe (machine.ts) checks the socket instead.
 * Pure apart from the injected clock and timer, so the node tests drive it.
 */

/** How often the watcher looks at the clock. */
export const SLEEP_TICK_MS = 5_000;
/** A tick this late (or later) counts as a wake. */
export const SLEEP_GAP_MS = 30_000;

export interface SleepEnv {
  now(): number;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
  /** True while the tab is hidden (`document.visibilityState === "hidden"`). */
  hidden(): boolean;
}

/** Start watching. Returns the function that stops it. */
export function watchSleep(env: SleepEnv, onWake: () => void, tickMs = SLEEP_TICK_MS, gapMs = SLEEP_GAP_MS): () => void {
  let last = env.now();
  let wasHidden = env.hidden();
  const handle = env.setInterval(() => {
    const now = env.now();
    const late = now - last - tickMs;
    last = now;
    const hidden = env.hidden();
    // Judge the gap only between two visible ticks (see above).
    const judge = !hidden && !wasHidden;
    wasHidden = hidden;
    if (judge && late >= gapMs) onWake();
  }, tickMs);
  return () => env.clearInterval(handle);
}
