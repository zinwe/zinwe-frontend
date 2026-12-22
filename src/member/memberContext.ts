import { createContext, useContext } from "react";
import type { MeJSON } from "./model";

export interface MemberCtx {
  me: MeJSON;
  /** Unread chat lines (owner chat + groups + directs), for the Chat badge; pages update it. */
  unread: number;
  setUnread: (n: number) => void;
  signOut: () => Promise<void>;
}

export const MemberContext = createContext<MemberCtx | null>(null);

export function useMember(): MemberCtx {
  const ctx = useContext(MemberContext);
  if (!ctx) throw new Error("useMember outside MemberLayout");
  return ctx;
}
