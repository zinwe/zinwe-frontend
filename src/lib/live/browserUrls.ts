/** URL helpers for the browser transports (no browser APIs, so the node tests can import them). */

/** The server holds a long-poll up to 25 s (core §3.11). */
export const POLL_WAIT_S = 25;

/** `wss://…` stays; `https://…` becomes `wss://…`; a root-relative `/live/ws` is made absolute against this page. */
export function toSocketUrl(url: string, location: { protocol: string; host: string }): string {
  if (/^wss?:\/\//i.test(url)) return url;
  if (/^https?:\/\//i.test(url)) return url.replace(/^http/i, "ws");
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${location.host}${url.startsWith("/") ? url : `/${url}`}`;
}

/** `?after=<cursor>&wait=25` on the poll URL (keeps any query it already has). */
export function pollRequestUrl(url: string, after: string | null): string {
  const sep = url.includes("?") ? "&" : "?";
  const parts = [`wait=${POLL_WAIT_S}`];
  if (after !== null) parts.unshift(`after=${encodeURIComponent(after)}`);
  return `${url}${sep}${parts.join("&")}`;
}
