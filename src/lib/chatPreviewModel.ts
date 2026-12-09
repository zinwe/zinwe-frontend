/** CHAT-03 link preview (L33): the answer of GET /api/chat/preview/?url= and the in-memory cache (no imports; tested). */

export interface LinkPreview {
  title: string;
  site: string;
  /** A small picture inlined as a data: address, or "" (the card then shows the site's first letters). */
  icon: string;
}

/** The card only when the server gave a title and a site; anything else is "no card". */
export function parsePreview(body: unknown): LinkPreview | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const r = body as Record<string, unknown>;
  const title = typeof r.title === "string" ? r.title.trim().slice(0, 200) : "";
  const site = typeof r.site === "string" ? r.site.trim().slice(0, 120) : "";
  if (!title || !site) return null;
  const icon = typeof r.icon === "string" && safeIcon(r.icon) ? r.icon : "";
  return { title, site, icon };
}

/**
 * Only an inlined small picture is drawn (CHAT-03, L33): an address on someone else's host would tell that host the
 * viewer's IP and the time they looked. Until D9 sends the icon as a data: address the card shows the site's letters.
 */
const ICON = /^data:image\/(?:png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/]+={0,2}$/;
export const MAX_ICON_CHARS = 12_000;
export function safeIcon(icon: string): boolean {
  return icon.length <= MAX_ICON_CHARS && ICON.test(icon);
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

/** Runs at most `max` jobs at once; the rest wait in order. */
export class Limiter {
  private active = 0;
  private readonly queue: (() => void)[] = [];
  private readonly max: number;
  constructor(max: number) {
    this.max = Math.max(1, max);
  }
  run<T>(job: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const start = () => {
        this.active++;
        job().then(resolve, reject).finally(() => {
          this.active--;
          this.queue.shift()?.();
        });
      };
      if (this.active < this.max) start();
      else this.queue.push(start);
    });
  }
}

/** Statuses that mean "the server looked and there is no card": remembered. Anything else (429, 5xx, 401, network) is not. */
export const FINAL_MISS = new Set([400, 404, 410, 422]);

export interface PreviewClientOptions {
  /** One GET of the preview endpoint; rejects with an error that has a numeric `status` (0 / missing = network). */
  request: (url: string) => Promise<unknown>;
  now?: () => number;
  maxParallel?: number;
  /** How long a failed ask (not a final miss) waits before it may be asked again. */
  cooldownMs?: number;
}

export interface PreviewClient {
  cached(url: string): LinkPreview | null | undefined;
  /** False for a non-http(s) address, one already answered, one in flight, or one cooling down after a failure. */
  canFetch(url: string): boolean;
  fetch(url: string): Promise<LinkPreview | null>;
}

/** The preview ask with its policy: remember answers and final misses only, wait out failures, 3 in parallel. */
export function createPreviewClient(o: PreviewClientOptions): PreviewClient {
  const cache = new PreviewCache();
  const pending = new Map<string, Promise<LinkPreview | null>>();
  const retryAt = new Map<string, number>();
  const limiter = new Limiter(o.maxParallel ?? 3);
  const now = o.now ?? Date.now;
  const cooldown = o.cooldownMs ?? 30_000;
  const http = (url: string) => /^https?:\/\//i.test(url);

  const canFetch = (url: string): boolean => http(url) && !cache.has(url) && !pending.has(url) && now() >= (retryAt.get(url) ?? 0);
  return {
    cached: (url) => cache.get(url),
    canFetch,
    fetch(url) {
      if (!http(url)) return Promise.resolve(null);
      if (cache.has(url)) return Promise.resolve(cache.get(url) ?? null);
      const open = pending.get(url);
      if (open) return open;
      const p = limiter
        .run(() => o.request(url))
        .then((body) => {
          const found = parsePreview(body);
          cache.set(url, found);
          retryAt.delete(url);
          return found;
        })
        .catch((error: unknown) => {
          const e = (error ?? {}) as { status?: unknown; retryAfter?: unknown };
          const status = typeof e.status === "number" ? e.status : 0;
          if (FINAL_MISS.has(status)) {
            cache.set(url, null);
          } else {
            const wait = typeof e.retryAfter === "number" && e.retryAfter > 0 ? e.retryAfter * 1000 : cooldown;
            retryAt.set(url, now() + Math.max(wait, cooldown));
          }
          return null;
        })
        .finally(() => pending.delete(url));
      pending.set(url, p);
      return p;
    },
  };
}
