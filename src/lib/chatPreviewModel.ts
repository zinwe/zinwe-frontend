/** CHAT-03 link preview (L33): the answer of GET /api/chat/preview/?url= and the in-memory cache (no imports; tested). */

export interface LinkPreview {
  title: string;
  site: string;
  /** An https picture address, or "" (the card then shows the site's first letters). */
  icon: string;
}

/** The card only when the server gave a title and a site; anything else is "no card". */
export function parsePreview(body: unknown): LinkPreview | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const r = body as Record<string, unknown>;
  const title = typeof r.title === "string" ? r.title.trim().slice(0, 200) : "";
  const site = typeof r.site === "string" ? r.site.trim().slice(0, 120) : "";
  if (!title || !site) return null;
  const icon = typeof r.icon === "string" && /^https:\/\//i.test(r.icon) ? r.icon : "";
  return { title, site, icon };
}

/** A small first-in-first-out cache of settled answers ("null" = no card, remembered so the server is asked once). */
export class PreviewCache {
  private readonly map = new Map<string, LinkPreview | null>();
  private readonly max: number;
  constructor(max = 300) {
    this.max = max;
  }
  has(url: string): boolean {
    return this.map.has(url);
  }
  get(url: string): LinkPreview | null | undefined {
    return this.map.get(url);
  }
  set(url: string, value: LinkPreview | null): void {
    if (!this.map.has(url) && this.map.size >= this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(url, value);
  }
}
