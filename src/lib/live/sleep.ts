/**
 * Sleep detection for the browser (core §3.10: "PC wakes from sleep → reconnect at once, don't wait for the 45 s
 * timer"). Browsers have no wake event, so a steady tick watches the wall clock: a tick that arrives much later than
 * planned means the machine slept (or the tab froze), and `onWake` runs.
 *
 * Hidden tabs are skipped: browsers throttle their timers (Chrome runs them about once a minute), which would look
 * like sleep every minute. When the tab is shown again, the client's `visible` probe (machine.ts) checks the socket.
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
  const handle = env.setInterval(() => {
    const now = env.now();
    const late = now - last - tickMs;
    last = now;
    if (late >= gapMs && !env.hidden()) onWake();
  }, tickMs);
  return () => env.clearInterval(handle);
}
