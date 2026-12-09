import { createPreviewClient, type LinkPreview } from "../chatPreviewModel";
import { authedRequest } from "./http";

export type { LinkPreview };

/**
 * CHAT-03: GET /api/chat/preview/?url= (L33, SSRF-guarded on the server). A 200 with {title, site, icon} gives the
 * card; a 404 / 400 / 410 / 422 is remembered as "no card" for the page load (the bubble keeps the plain link and its
 * inline Copy). A 429, 5xx, 401 or network failure is NOT remembered: the address may be asked again after a pause.
 * At most 3 asks run at once. The policy lives in chatPreviewModel.ts (tested).
 */
const client = createPreviewClient({ request: (url) => authedRequest<unknown>("/api/chat/preview/", { query: { url } }) });

export const cachedPreview = client.cached;
export const canFetchPreview = client.canFetch;
export const fetchLinkPreview = client.fetch;
