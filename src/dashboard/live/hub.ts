/**
 * CHAT-02 (F2): the dashboard's one live channel (F1 client in `src/lib/live/`), shared by every screen.
 *
 * AppLayout calls `startLive()` while the owner is signed in. Screens never talk to the client: they
 *   - `useLiveRefresh(reload, todayMs, topics)`  reload when an event touches `topics`; the poll stretches to 5 min
 *                                                while the channel is `synced` and goes back to `todayMs` when not
 *   - `useTypingLine(room)`                      "Priya is typing…" text for a room
 *   - `useTypingSender(room, hasText)`           tells the others the owner is typing (4 s refresh, `off` on send)
 *   - `useReconnecting()`                        the "Reconnecting…" bar
 * Rate rules (wave 7): a reload runs at most once a second per hook (leading + trailing, throttle.ts); a (re)connect
 * staggers its reloads, skips hooks that just loaded and skips the tab's first `synced`; the hub hands screens a narrow
 * `{stretchPolls, reconnecting}` view, so a heartbeat or an event never re-renders the dashboard.
 * An old backend without `/api/live/` never gets past `off`: nothing here changes, polls keep today's rate (§7.3).
 *
 * L86 (web-mchat): the member web uses the same hub with its own token. `startLive()` = the owner (`Token`), and
 * `startLive(memberLiveAuth(...))` = a member (`Member`, subject `m<id>`, core §3.2). One channel per tab: a start for
 * the other kind closes the running one first, and a release from the closed one does nothing.
 */
import { useEffect, useRef, useSyncExternalStore } from "react";
import { attachPageSignals, createBrowserLiveClient, STRETCHED_POLL_MS } from "../../lib/live/index.ts";
import type { LiveClient, LiveNote, LiveStatus } from "../../lib/live/index.ts";
import { APP_VERSION, webAppHeader } from "../../lib/appVersion.ts";
import { getToken } from "../../lib/session";
import {
  EMPTY_TYPING,
  NOT_TYPING,
  showReconnecting,
  touches,
  topicsOf,
  typingApply,
  typingNames,
  typingNextExpiry,
  typingStep,
  typingSweep,
  typingText,
  type TypingSent,
  type TypingState,
} from "./topics.ts";
import { createThrottle, RELOAD_GAP_MS, reloadVerdict, staggerMs, stretchedMs } from "./throttle.ts";

export { FEED_STRETCH_MS } from "./throttle.ts";

type NoteListener = (note: LiveNote) => void;

const IDLE_STATUS: LiveStatus = { phase: "idle", transport: "rest", stretchPolls: false, subject: null, cursor: null, reason: null };


let client: LiveClient | null = null;
/** Who the running channel signs in as ("owner" or "member:<token tail>"), and its generation. */
let clientKey = "";
let generation = 0;
let detachSignals: (() => void) | null = null;
let offNotes: (() => void) | null = null;
let offStatus: (() => void) | null = null;
let users = 0;
let everSynced = false;
let syncedCount = 0;

/** What screens read: only the two things that change what they do. A new object only when one of them changes. */
export interface LiveView {
  stretchPolls: boolean;
  reconnecting: boolean;
}
const IDLE_VIEW: LiveView = { stretchPolls: false, reconnecting: false };
let view: LiveView = IDLE_VIEW;
const noteListeners = new Set<NoteListener>();
const statusListeners = new Set<() => void>();

let typing: TypingState = EMPTY_TYPING;
const typingListeners = new Set<() => void>();
let typingTimer: number | undefined;
let typingTick = 0;

function emitTyping(): void {
  typingTick++;
  for (const l of [...typingListeners]) l();
}

function armTypingTimer(): void {
  window.clearTimeout(typingTimer);
  typingTimer = undefined;
  const at = typingNextExpiry(typing);
  if (at === null) return;
  typingTimer = window.setTimeout(() => {
    typingTimer = undefined;
    const swept = typingSweep(typing, Date.now());
    if (swept !== typing) {
      typing = swept;
      emitTyping();
    }
    armTypingTimer();
  }, Math.max(50, at - Date.now() + 20));
}

function onNote(note: LiveNote): void {
  if (note.kind === "synced") syncedCount++;
  if (note.kind === "typing") {
    typing = typingApply(typing, { room: note.room, by: note.by, state: note.state, expiresIn: note.expiresIn }, Date.now());
    emitTyping();
    armTypingTimer();
    return;
  }
  for (const l of [...noteListeners]) {
    try {
      l(note);
    } catch (error) {
      console.error("[live] screen listener failed", error);
    }
  }
}

function setStatus(next: LiveStatus): void {
  if (next.phase === "synced") everSynced = true;
  const stretchPolls = next.stretchPolls;
  const reconnecting = showReconnecting(next, everSynced);
  if (stretchPolls === view.stretchPolls && reconnecting === view.reconnecting) return;
  view = { stretchPolls, reconnecting };
  for (const l of [...statusListeners]) l();
}

/** Who a channel signs in as (`startLive`). `key` tells two identities apart; the header is read at each call. */
export interface LiveAuth {
  key: string;
  authHeader: () => string | null;
}

const OWNER_AUTH: LiveAuth = {
  key: "owner",
  authHeader: () => {
    const token = getToken();
    return token ? `Token ${token}` : null;
  },
};

function stopClient(): void {
  detachSignals?.();
  offNotes?.();
  offStatus?.();
  client?.stop();
  client = null;
  clientKey = "";
  users = 0;
  generation++;
  detachSignals = offNotes = offStatus = null;
  everSynced = false;
  syncedCount = 0;
  typing = EMPTY_TYPING;
  window.clearTimeout(typingTimer);
  emitTyping();
  setStatus(IDLE_STATUS);
}

/**
 * Start the channel (first caller) and return the function that releases it. Safe to call from several places.
 * `auth` defaults to the owner's token; the member web passes its own (`memberLiveAuth`).
 */
export function startLive(auth: LiveAuth = OWNER_AUTH): () => void {
  if (client && clientKey !== auth.key) stopClient();
  users++;
  if (!client) {
    const made = createBrowserLiveClient({
      authHeader: auth.authHeader,
      // L77(5), int17 review 9: one version source. The ticket call carries X-Zinwe-App (core §3.3, §6) and the
      // socket's auth frame names the same version, both from package.json via VITE_APP_VERSION.
      appHeader: webAppHeader(APP_VERSION),
      client: { app: "web", version: APP_VERSION },
    });
    client = made;
    clientKey = auth.key;
    offNotes = made.on(onNote);
    offStatus = made.onStatus(setStatus);
    detachSignals = attachPageSignals(made);
    setStatus(made.status);
    made.start();
  }
  const mine = generation;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (mine !== generation) return; // that channel was already closed for another sign-in
    users--;
    if (users > 0 || !client) return;
    stopClient();
  };
}

/** Hear every event / reload note (not typing). Returns the unsubscribe function. */
export function subscribeNotes(listener: NoteListener): () => void {
  noteListeners.add(listener);
  return () => {
    noteListeners.delete(listener);
  };
}

/**
 * Call `fn` when an event touches one of `topics`. A `synced` / `reload` note calls it only when this subscriber may
 * have missed something (`reloadVerdict`), after a random delay so a reconnect does not fire every reload at once.
 */
export function subscribeTopics(topics: readonly string[], fn: () => void): () => void {
  let lastRun = Date.now();
  let stagger: number | undefined;
  const run = () => {
    lastRun = Date.now();
    fn();
  };
  const off = subscribeNotes((note) => {
    if (note.kind === "event") {
      if (touches(topics, topicsOf(note.event.type, note.event.data))) run();
    } else if (note.kind === "synced" || note.kind === "reload") {
      if (stagger !== undefined) return; // one booked already
      const verdict = reloadVerdict(
        note.kind === "synced" ? { kind: "synced", replayed: note.replayed } : { kind: "reload", reason: note.reason },
        { watched: topics, sinceRunMs: Date.now() - lastRun, firstSynced: syncedCount <= 1 },
      );
      if (verdict === "stagger") {
        stagger = window.setTimeout(() => {
          stagger = undefined;
          run();
        }, staggerMs(Math.random()));
      }
    }
  });
  return () => {
    off();
    window.clearTimeout(stagger);
    stagger = undefined;
  };
}

function subscribeStatus(fn: () => void): () => void {
  statusListeners.add(fn);
  return () => {
    statusListeners.delete(fn);
  };
}

/** The narrow live view (stretch / reconnecting). Its identity changes only when one of those two does. */
export function useLiveStatus(): LiveView {
  return useSyncExternalStore(subscribeStatus, () => view, () => IDLE_VIEW);
}

/** True while the channel worked in this tab and is down past the grace: the "Reconnecting…" bar. */
export function useReconnecting(): boolean {
  return useLiveStatus().reconnecting;
}

/**
 * Keep something fresh: run `reload` on an interval (`todayMs`, stretched to 5 min while the channel is healthy) and
 * whenever an event touches one of `topics`. With `topics` null it only runs the plain interval, unstretched.
 * Events that arrive while the tab is hidden run `reload` once when it is visible again (today's polls pause there).
 */
export function useLiveRefresh(
  reload: () => void,
  todayMs: number,
  topics: readonly string[] | null,
  enabled = true,
  /** Longest poll while live is healthy: default 5 min, `false` keeps `todayMs` (data no event carries, e.g. PC presence). */
  stretch: number | false = STRETCHED_POLL_MS,
): void {
  const ref = useRef(reload);
  useEffect(() => {
    ref.current = reload;
  }, [reload]);
  const s = useLiveStatus();
  const ms = todayMs > 0 ? (topics ? stretchedMs(todayMs, s, stretch) : todayMs) : 0;

  useEffect(() => {
    if (!enabled || ms <= 0) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") ref.current();
    }, ms);
    return () => window.clearInterval(id);
  }, [enabled, ms]);

  const key = topics ? topics.join("|") : "";
  useEffect(() => {
    if (!enabled || !key) return;
    const watched = key.split("|");
    let dirty = false;
    const gate = createThrottle(() => ref.current(), RELOAD_GAP_MS);
    const fire = () => {
      if (document.visibilityState !== "visible") {
        dirty = true;
        return;
      }
      gate.call();
    };
    const off = subscribeTopics(watched, fire);
    const onVisible = () => {
      if (dirty && document.visibilityState === "visible") {
        dirty = false;
        fire();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      off();
      document.removeEventListener("visibilitychange", onVisible);
      gate.cancel();
    };
  }, [enabled, key]);
}

function subscribeTyping(fn: () => void): () => void {
  typingListeners.add(fn);
  return () => {
    typingListeners.delete(fn);
  };
}

/** The "X is typing…" text for a room, or "" when nobody is. */
export function useTypingLine(room: string | null): string {
  useSyncExternalStore(subscribeTyping, () => typingTick, () => 0);
  return typingLineNow(room);
}

function typingLineNow(room: string | null): string {
  return typingText(typingNames(typing, room, Date.now()));
}

/**
 * Tell the room the owner is typing: `on` at the first key and again every 4 s while the text keeps changing, `off`
 * when it empties (send, clear), when the room changes and when the composer goes away (§3.9).
 */
export function useTypingSender(room: string | null, text: string): void {
  const sent = useRef<TypingSent>(NOT_TYPING);
  const has = text.trim().length > 0;
  useEffect(() => {
    const { ops, next } = typingStep(sent.current, room, has, Date.now());
    sent.current = next;
    for (const op of ops) client?.typing(op.room, op.state);
  }, [room, has, text]);
  useEffect(
    () => () => {
      const { ops } = typingStep(sent.current, null, false, Date.now());
      sent.current = NOT_TYPING;
      for (const op of ops) client?.typing(op.room, op.state);
    },
    [],
  );
}
