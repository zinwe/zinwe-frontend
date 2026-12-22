/**
 * F9 (BE-03, core §4.2): the member web's `Member zm_…` token, kept in localStorage["zinwe.member.token"].
 *
 * It lives under its OWN key, never "zinwe.token" (the owner's, `session.ts`), so one tab never holds both in one
 * storage key: the owner's API client (`api/http.ts`) only ever sends `Token <owner token>`, and the member client
 * (`api/member.ts`) only ever sends `Member <member token>`. Same safety as the owner token: storage can throw, so
 * every access is wrapped with an in-memory fallback, and other tabs follow a sign-in or sign-out.
 */
export const MEMBER_TOKEN_KEY = "zinwe.member.token";

type Listener = (token: string | null) => void;

function readStored(): string | null {
  try {
    const value = window.localStorage.getItem(MEMBER_TOKEN_KEY);
    return value && value.trim() !== "" ? value : null;
  } catch {
    return null;
  }
}

let current: string | null = typeof window === "undefined" ? null : readStored();
const listeners = new Set<Listener>();

function emit(): void {
  for (const listener of listeners) listener(current);
}

export function getMemberToken(): string | null {
  return current;
}

export function setMemberToken(token: string): void {
  current = token;
  try {
    window.localStorage.setItem(MEMBER_TOKEN_KEY, token);
  } catch {
    // Storage unavailable: the token lives in memory until the tab closes.
  }
  emit();
}

export function clearMemberToken(): void {
  if (current === null) return;
  current = null;
  try {
    window.localStorage.removeItem(MEMBER_TOKEN_KEY);
  } catch {
    // Nothing stored, nothing to remove.
  }
  emit();
}

export function subscribeMemberToken(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== MEMBER_TOKEN_KEY && event.key !== null) return;
    const next = readStored();
    if (next === current) return;
    current = next;
    emit();
  });
}
