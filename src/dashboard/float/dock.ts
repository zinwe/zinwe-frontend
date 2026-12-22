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

const store = model.createDockStore();

export function useDock(): readonly model.DockWin[] {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

/** Open (or bring back, expanded and newest) the window for this request's person. */
export function openWin(request: ChatBubbleRequest): void {
  store.open({ kind: "person", request });
}

/** Open (or bring back) a group's window. */
export function openGroupWin(group: ChatGroup): void {
  store.open({ kind: "group", group });
}

/** Close one window; returns how many are left. */
export const closeWin = store.close;

export const setWinMin = store.setMin;

/** Bring a kept window to the front (a phone chip), expanded. Its draft stays: the window never unmounts. */
export const bringFront = store.front;

/** Empty the dock: the session ended (sign-out or another account), so no chat of the last account may remain. */
export const clearDock = store.clear;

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
