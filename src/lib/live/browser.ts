/**
 * The live client in the browser: transports (transport.ts) with the app's API base, plus the page signals (tab
 * visible, network back, back-forward cache, wake from sleep). Not imported by the node tests: it reads
 * `import.meta.env` through http.ts.
 *
 * Not wired into any screen yet (F2). Typical use:
 *   const live = createBrowserLiveClient({ authHeader: () => (getToken() ? `Token ${getToken()}` : null) });
 *   const detach = attachPageSignals(live); live.start();
 */
import { API_BASE } from "../api/http.ts";
import { APP_VERSION } from "../appVersion.ts";
import { LiveClient } from "./client.ts";
import type { LiveDeps } from "./client.ts";
import { watchSleep } from "./sleep.ts";
import { transportDeps } from "./transport.ts";
import type { ClientInfo } from "./types.ts";

export interface BrowserLiveOptions {
  /** `Token <key>` (owner) or `Member <token>` (member web, BE-03); `null` = signed out. */
  authHeader: () => string | null;
  /** Origin of the Django API; defaults to `VITE_API_BASE_URL` (empty = same origin, Vite proxy). */
  apiBase?: string;
  /** `X-Zinwe-App` value (core §6, e.g. `web/1.7.0`). Omitted = no version check. */
  appHeader?: string;
  /** Sent in the socket's `auth` frame. */
  client?: ClientInfo;
}

export function browserDeps(options: BrowserLiveOptions): LiveDeps {
  return transportDeps({ apiBase: options.apiBase ?? API_BASE, authHeader: options.authHeader, appHeader: options.appHeader });
}

export function createBrowserLiveClient(options: BrowserLiveOptions): LiveClient {
  return new LiveClient(browserDeps(options), options.client ?? { app: "web", version: APP_VERSION });
}

/**
 * Tab visible → `visible()`; network back, page restored from the back-forward cache, or the PC woke from sleep →
 * `wake()`. Returns the function that removes the listeners.
 */
export function attachPageSignals(live: LiveClient): () => void {
  const onVisibility = () => {
    if (document.visibilityState === "visible") live.visible();
  };
  const onOnline = () => live.wake();
  const onPageShow = (e: PageTransitionEvent) => {
    if (e.persisted) live.wake();
  };
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("online", onOnline);
  window.addEventListener("pageshow", onPageShow);
  const stopSleepWatch = watchSleep(
    {
      now: () => Date.now(),
      setInterval: (fn, ms) => window.setInterval(fn, ms),
      clearInterval: (handle) => window.clearInterval(handle as number),
      hidden: () => document.visibilityState === "hidden",
    },
    () => live.wake(),
  );
  return () => {
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("online", onOnline);
    window.removeEventListener("pageshow", onPageShow);
    stopSleepWatch();
  };
}
