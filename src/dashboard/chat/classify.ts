/**
 * CHAT-03 smart bubbles: reads one chat line and says what is inside it (pure, no React; tested in
 * tests/v17-classify.test.ts). The bubble keeps its text and gains cards under it:
 *   link (preview card, only when the server gives one), phone, email, sign-in code (OTP), address, code block.
 * Inline pieces of the text are also tokenised: @Name, "task #12", and the links / emails / phones themselves.
 * Nothing here builds markup. Secret cards are not part of v1.7 (core.md C29: nothing secret travels in a line).
 */
import { linkTokens } from "../../lib/linkify.ts";

export type ChipKind = "phone" | "email" | "otp" | "address";

export type SmartCard =
  | { k: "link"; url: string; host: string }
  | { k: ChipKind; label: string; val: string; raw: string; actLabel: string; actHref: string; big: boolean }
  | { k: "code"; code: string };

export type SmartToken =
  | { kind: "text"; text: string }
  | { kind: "mention"; text: string }
  | { kind: "task"; text: string; taskId: number }
  | { kind: "url" | "email" | "phone"; text: string; href: string };

export interface Smart {
  /** The line's text in order, with a fenced code block taken out. */
  tokens: SmartToken[];
  /** Cards under the text, in this order: links, then chips in the order they appear, then code. */
  cards: SmartCard[];
  /** "phone<text>" / "email<text>" of inline tokens that got a chip: the bubble shows those as plain text. */
  chipped: string[];
}

/** At most this many chips and link cards per bubble; the rest stay inline links with Copy. */
export const MAX_CHIPS = 4;
export const MAX_LINK_CARDS = 2;
/** Above this many lines a thread shows only the newest ones until "Show earlier messages" (L31). */
export const WINDOW_LINES = 200;

/** A fenced block. A language tag counts only when a line break follows it (```sh\n...); ```npm install``` is all code. */
const FENCE = /```(?:[A-Za-z0-9_-]+[ \t]*\r?\n|[ \t]*\r?\n)?([\s\S]*?)```/g;
/** At most this many fenced blocks become code cards; later ones stay as written. */
export const MAX_FENCES = 3;
/** Only words that say "sign-in code". Bare "code" / "pin" are zip, postal, promo and error codes too. */
const OTP = /\b(?:otp|passcode|verification(?:\s+code)?|(?:sign[ -]?in|log[ -]?in|security|auth(?:entication)?|one[ -]time|access|confirmation)\s+(?:code|pin|password))\b[^\d\n]{0,24}?(\d{3}[ -]?\d{3}|\d{4,8})\b(?![\d-]?\d)/i;
/**
 * A house number ("4th", "12B", "221"), then a street NAME of 1 to 4 words that each start with a capital or a digit
 * (a word may end in a comma: "4th Floor, Prestige Tower, MG Road"), then a street word: "410 Congress Ave".
 * The same rule as the Windows tray (SmartBubbles.cs Street, DECISIONS L66).
 */
const STREET_WORDS = ["street", "st", "road", "rd", "avenue", "ave", "lane", "ln", "boulevard", "blvd", "drive", "dr", "marg", "nagar", "colony", "sector", "plaza", "highway", "hwy", "way", "court", "ct"];
// Every casing, like the tray's (?i:...): each letter becomes a [xX] class (JS has no scoped i flag everywhere).
const cases = (w: string) => [...w].map((c) => `[${c}${c.toUpperCase()}]`).join("");
const STREET = new RegExp(String.raw`\b\d{1,5}(?:[sS][tT]|[nN][dD]|[rR][dD]|[tT][hH]|[A-Za-z])?,?[ \t]+(?:[A-Z0-9][A-Za-z0-9.'&-]*,?[ \t]+){1,4}?(?:${STREET_WORDS.map(cases).join("|")})\b`);
const VENUE_PREFIX = /^(?:[A-Z][\w&.'-]*[ \t]+){0,3}[A-Z][\w&.'-]*,[ \t]*$/;
const POSTAL = /\b\d{5,6}\b/;
const MENTION_OR_TASK = /(@[A-Za-z][\w-]*)|(\btask\s*#(\d{1,8})\b)/gi;
const MAPS = "https://www.google.com/maps/search/?api=1&query=";

export function groupOtp(digits: string): string {
  if (digits.length === 6) return `${digits.slice(0, 3)} ${digits.slice(3)}`;
  if (digits.length === 8) return `${digits.slice(0, 4)} ${digits.slice(4)}`;
  return digits;
}

/**
 * The address in a line: a street with a house number, plus a postal code or 2+ commas, or null. It starts at the
 * house number (prose before it is dropped; a short capitalised venue name such as "BluePeak," is kept).
 */
export function findAddress(text: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    let val = line.trim();
    const colon = val.indexOf(":");
    if (colon > 0 && colon < 40 && !/\d/.test(val.slice(0, colon)) && val.slice(0, colon).split(/\s+/).length <= 5) {
      val = val.slice(colon + 1).trim();
    }
    const m = STREET.exec(val);
    if (!m) continue;
    const prefix = val.slice(0, m.index);
    val = (VENUE_PREFIX.test(prefix) ? val : val.slice(m.index)).replace(/[.\s]+$/, "");
    const from = val.slice(val.indexOf(m[0]));
    const commas = (from.match(/,/g) ?? []).length;
    if (!POSTAL.test(from) && commas < 2) continue;
    if (val.length < 8 || val.length > 200) continue;
    const parts = val.split(/,\s*/);
    return parts.length >= 3 ? `${parts.slice(0, -2).join(", ")}\n${parts.slice(-2).join(", ")}` : val;
  }
  return null;
}

function splitInline(text: string, mentionNames: readonly string[]): SmartToken[] {
  const known = new Set(mentionNames.map((n) => n.toLowerCase()));
  const out: SmartToken[] = [];
  let last = 0;
  for (const m of text.matchAll(MENTION_OR_TASK)) {
    const at = m.index ?? 0;
    let tok: SmartToken | null = null;
    if (m[1]) {
      if (known.has(m[1].slice(1).toLowerCase())) tok = { kind: "mention", text: m[1] };
    } else if (m[2]) {
      tok = { kind: "task", text: m[2], taskId: Number(m[3]) };
    }
    if (!tok) continue;
    if (at > last) out.push({ kind: "text", text: text.slice(last, at) });
    out.push(tok);
    last = at + m[0].length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out;
}

export function classify(input: string, opts: { mentionNames?: readonly string[]; fences?: boolean } = {}): Smart {
  const mentionNames = opts.mentionNames ?? [];
  let text = input;
  const cards: SmartCard[] = [];

  // Fenced blocks (up to MAX_FENCES) become code cards. An empty block stays in the text; with fences:false
  // (group file captions, which show no cards) the text is untouched.
  const codeCards: SmartCard[] = [];
  if (opts.fences !== false && text.includes("```")) {
    let out = "";
    let last = 0;
    let taken = 0;
    for (const f of text.matchAll(FENCE)) {
      if (taken >= MAX_FENCES) break;
      const code = f[1].replace(/\s+$/, "").replace(/^\r?\n/, "");
      if (!code.trim()) continue;
      const at = f.index ?? 0;
      let before = text.slice(last, at);
      const after = text.slice(at + f[0].length);
      if (/[ \t]$/.test(before) && /^[ \t]/.test(after)) before = before.slice(0, -1);
      out += before;
      last = at + f[0].length;
      codeCards.push({ k: "code", code });
      taken++;
    }
    if (taken) text = (out + text.slice(last)).replace(/\n{3,}/g, "\n\n").trim();
  }

  const tokens: SmartToken[] = [];
  for (const t of linkTokens(text)) {
    if (t.kind === "text") tokens.push(...splitInline(t.text, mentionNames));
    else tokens.push(t);
  }

  const links: SmartCard[] = [];
  const chips: { at: number; card: SmartCard; key?: string }[] = [];
  const seen = new Set<string>();
  const addr = findAddress(text);
  let otp: { at: number; digits: string } | null = null;
  let pos = 0;
  for (const t of tokens) {
    const at = pos;
    pos += t.text.length;
    if (t.kind === "url") {
      if (links.length < MAX_LINK_CARDS && !seen.has("u" + t.href)) {
        seen.add("u" + t.href);
        let host = "";
        try {
          host = new URL(t.href).hostname.replace(/^www\./, "");
        } catch {
          continue;
        }
        links.push({ k: "link", url: t.href, host });
      }
    } else if ((t.kind === "phone" || t.kind === "email") && !seen.has(t.kind + t.text)) {
      seen.add(t.kind + t.text);
      chips.push({
        at,
        key: t.kind + t.text,
        card:
          t.kind === "phone"
            ? { k: "phone", label: "Phone number", val: t.text, raw: t.text, actLabel: "Call", actHref: t.href, big: false }
            : { k: "email", label: "Email address", val: t.text, raw: t.text, actLabel: "Email", actHref: t.href, big: false },
      });
    } else if (t.kind === "text" && !otp) {
      // Plain text only: never inside a link, and not a number the address already holds (a postal code).
      const m = OTP.exec(t.text);
      const digits = m ? m[1].replace(/\D/g, "") : "";
      if (m && !(addr && addr.replace(/\D/g, " ").split(/\s+/).includes(digits))) otp = { at: at + m.index, digits };
    }
  }

  if (otp) {
    chips.push({ at: otp.at, card: { k: "otp", label: "Sign-in code", val: groupOtp(otp.digits), raw: otp.digits, actLabel: "", actHref: "", big: true } });
  }
  if (addr) {
    const at = Math.max(0, text.indexOf(addr.split("\n")[0]));
    const flat = addr.replace(/\n/g, ", ");
    chips.push({ at, card: { k: "address", label: "Address", val: addr, raw: flat, actLabel: "Open map", actHref: MAPS + encodeURIComponent(flat), big: false } });
  }

  chips.sort((a, b) => a.at - b.at);
  const kept = chips.slice(0, MAX_CHIPS);
  cards.push(...links, ...kept.map((c) => c.card), ...codeCards);
  return { tokens, cards, chipped: kept.flatMap((c) => (c.key ? [c.key] : [])) };
}

/** What a bubble draws for a given set of previews (pure; SmartBubble renders it). */
export interface BubbleView {
  /** Cards to draw: a link card only when its preview is known. */
  shown: SmartCard[];
  /** Inline phones / emails whose chip is shown: drawn as plain text. */
  chipped: Set<string>;
  /** Link addresses that got a card: drawn as plain text (a link without a card keeps the inline link + Copy). */
  carded: Set<string>;
}
export function bubbleView(smart: Smart, previews: ReadonlyMap<string, unknown>, cards: boolean): BubbleView {
  const shown = cards ? smart.cards.filter((c) => c.k !== "link" || !!previews.get(c.url)) : [];
  return {
    shown,
    chipped: new Set(cards ? smart.chipped : []),
    carded: new Set(shown.flatMap((c) => (c.k === "link" ? [c.url] : []))),
  };
}

/** True when the text has nothing smart in it (the bubble can stay as before). */
export function isPlain(s: Smart): boolean {
  return s.cards.length === 0 && s.tokens.every((t) => t.kind === "text");
}

/** First line to draw when a thread has `total` lines and `extra` extra pages of earlier ones were asked for. */
export function windowStart(total: number, extra: number): number {
  const keep = WINDOW_LINES * (1 + Math.max(0, extra));
  return total > keep ? total - keep : 0;
}

/** The scrollTop that keeps the same line in place after earlier lines were added above it. */
export function anchoredTop(prevTop: number, prevHeight: number, newHeight: number): number {
  return Math.max(0, prevTop + (newHeight - prevHeight));
}
