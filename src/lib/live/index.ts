/**
 * Live updates channel, web client (BE-01; contract `_v2/contracts/core.md` §3, §7.3, §10.2).
 *
 *   ticket (`POST /api/live/ticket/`) → socket `/live/ws` → `ready` → replay → `synced` → live `ev` frames
 *   resume from the cursor kept in `sessionStorage`; dedupe the last 500 ids; backoff 1–30 s ±30 %;
 *   close codes 4401 / 4403 / 4409 / 4426 (+ 1012, 4429, …); long-poll `/live/poll` after 3 failed opens in 2 min.
 *
 * machine.ts  pure state machine (`step`), status, poll stretching
 * order.ts    which copy wins (R2), Undo countdown from server time, `fetch: true` reload targets
 * client.ts   `LiveClient`: runs the machine against `LiveDeps`
 * transport.ts  fetch / WebSocket / sessionStorage deps (no `import.meta.env`, tested in node)
 * sleep.ts    wake-from-sleep watcher (clock jumps while the tab is visible)
 * browser.ts  the app's API base + page signals (visible, online, bfcache, sleep)
 * fakeServer.ts  in-memory server + clock for tests (not exported here)
 *
 * Not wired into any screen yet (F2, CHAT-02).
 */
export { LiveClient } from "./client.ts";
export type { LiveDeps, LiveListener, SocketLike, StatusListener } from "./client.ts";
export { attachPageSignals, browserDeps, createBrowserLiveClient } from "./browser.ts";
export { CURSOR_KEY, transportDeps } from "./transport.ts";
export type { TransportOptions } from "./transport.ts";
export { watchSleep } from "./sleep.ts";
export { pollRequestUrl, toSocketUrl } from "./browserUrls.ts";
export type { BrowserLiveOptions } from "./browser.ts";
export { isTerminal, pollIntervalMs, serverNowOf, STRETCHED_POLL_MS, toCursor } from "./machine.ts";
export type { LiveNote, LiveStatus, Phase, ServerClock } from "./machine.ts";
export {
  cmpTime,
  placementWins,
  readMarkWins,
  reloadTarget,
  restLineStamp,
  snapshotWins,
  stampOf,
  taskRevWins,
  undoSecondsLeft,
  upgradeDelivery,
  upsertById,
} from "./order.ts";
export type { DeliveryState, ReloadTarget, Stamp } from "./order.ts";
export type { LiveEvent, StoredCursor, TicketAnswer, TypingBy } from "./types.ts";
