import { PreviewCache, parsePreview, type LinkPreview } from "../chatPreviewModel";
import { authedRequest } from "./http";

export type { LinkPreview };

/**
 * CHAT-03: GET /api/chat/preview/?url= (L33, SSRF-guarded on the server). A 200 with {title, site, icon} gives the
 * card; a 404, any other error, or the route not being there yet gives null (the bubble keeps the plain link and its
 * inline Copy). One ask per address per page load; an answer is remembered, a network failure is not.
 */
const cache = new PreviewCache();
const pending = new Map<string, Promise<LinkPreview | null>>();

export function cachedPreview(url: string): LinkPreview | null | undefined {
  return cache.get(url);
}

export function fetchLinkPreview(url: string): Promise<LinkPreview | null> {
  if (!/^https?:\/\//i.test(url)) return Promise.resolve(null);
  if (cache.has(url)) return Promise.resolve(cache.get(url) ?? null);
  const open = pending.get(url);
  if (open) return open;
  const p = authedRequest<unknown>("/api/chat/preview/", { query: { url } })
    .then((body) => {
      const found = parsePreview(body);
      cache.set(url, found);
      return found;
    })
    .catch((error: unknown) => {
      // The server answered "no card" (404 and friends): remember it. No network: ask again next time.
      if (error && typeof error === "object" && "kind" in error && (error as { kind: string }).kind !== "network") cache.set(url, null);
      return null;
    })
    .finally(() => pending.delete(url));
  pending.set(url, p);
  return p;
}
