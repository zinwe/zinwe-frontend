/**
 * L86 (web-mchat): the member web's live channel (core §3; F1 client through the dashboard hub). MemberLayout starts it
 * with the member's own token once the notice is accepted; pages keep their polls as the fallback (`useLiveTick`):
 * while the channel is healthy the polls stretch to 5 min and an event reloads at once; when live is off (an old
 * backend answers 404 on /api/live/, the company switch is off, or the socket keeps failing) today's rates stay.
 */
import { useCallback, useEffect, useState } from "react";
import { startLive, useLiveRefresh, type LiveAuth } from "../dashboard/live/hub";
import { getMemberToken } from "../lib/memberSession";
import { tokenTag } from "./liveRules";

/** The hub's sign-in for a member: `Authorization: Member <token>` (the same header memberCore sends). */
export function memberLiveAuth(token: string): LiveAuth {
  return {
    key: `member:${tokenTag(token)}`,
    authHeader: () => {
      const held = getMemberToken();
      return held ? `Member ${held}` : null;
    },
  };
}

/** Run the channel while `on` (signed in, notice accepted). A new token starts a new channel (another team). */
export function useMemberLive(token: string | null, on: boolean): void {
  useEffect(() => {
    if (!token || !on) return;
    return startLive(memberLiveAuth(token));
  }, [token, on]);
}

/**
 * A counter that moves when the data should be read again: on an event for `topics`, on the poll (`ms`, stretched while
 * live is healthy), and when the tab comes back into view.
 */
export function useLiveTick(ms: number, topics: readonly string[]): number {
  const [tick, setTick] = useState(0);
  const bump = useCallback(() => setTick((t) => t + 1), []);
  useLiveRefresh(bump, ms, topics);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") bump();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [bump]);
  return tick;
}
