/**
 * The docked chat windows (DashFloat `wins`) as a module store, because AppLayout keeps only the latest request and
 * the dock must survive page changes (v1.6 HOME-03). The data rules (people and groups, 3 / 2 / 1 by width, a 4th
 * drops the oldest) live in dockModel.ts so node tests can reach them.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import type { ChatGroup } from "../../lib/api";
import type { ChatBubbleRequest } from "../features/chatBubble";
import * as model from "./dockModel";

export type { DockTarget, DockWin } from "./dockModel";
export { MAX_WINS } from "./dockModel";

let wins: readonly model.DockWin[] = [];
const listeners = new Set<() => void>();

function set(next: readonly model.DockWin[]): void {
  if (next === wins) return;
  wins = next;
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useDock(): readonly model.DockWin[] {
  return useSyncExternalStore(
    subscribe,
    () => wins,
    () => wins,
  );
}

/** Open (or bring back, expanded and newest) the window for this request's person. */
export function openWin(request: ChatBubbleRequest): void {
  set(model.openWin(wins, { kind: "person", request }));
}

/** Open (or bring back) a group's window. */
export function openGroupWin(group: ChatGroup): void {
  set(model.openWin(wins, { kind: "group", group }));
}

/** Close one window; returns how many are left. */
export function closeWin(key: string): number {
  set(model.closeWin(wins, key));
  return wins.length;
}

export function setWinMin(key: string, min: boolean): void {
  set(model.setWinMin(wins, key, min));
}

/** Bring a kept window to the front (a phone chip), expanded. Its draft stays: the window never unmounts. */
export function bringFront(key: string): void {
  const w = wins.find((x) => x.key === key);
  if (!w) return;
  set([...wins.filter((x) => x.key !== key), { ...w, min: false }]);
}

/** The viewport width, kept fresh on resize (the dock shows 3 / 2 / 1 windows by it). */
export function useViewportWidth(): number {
  const [width, setWidth] = useState(() => (typeof window === "undefined" ? 1440 : window.innerWidth));
  useEffect(() => {
    const on = () => setWidth(window.innerWidth);
    on();
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return width;
}
