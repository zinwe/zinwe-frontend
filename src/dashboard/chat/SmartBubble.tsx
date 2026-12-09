import { useEffect, useMemo, useRef, useState, type ReactElement, type RefObject } from "react";
import { Link } from "react-router-dom";
import { copyText } from "../../lib/clipboard";
import { cachedPreview, canFetchPreview, fetchLinkPreview, type LinkPreview } from "../../lib/api/chatPreview";
import { Linkified } from "../components/Linkified";
import { bubbleView, classify, type SmartCard } from "./classify";

/**
 * CHAT-03: the one bubble body for every thread (person chat, group, task thread, admin chat). It keeps the line's
 * text and puts cards under it, as on the OK'd boards DashChat / DashPhoneChat: a link preview card (only when the
 * server gives one), phone / email / sign-in code / address chips with their action and Copy, and a code block.
 * A piece that got a card is plain text in the line (the card carries Copy); a link without a card keeps the old
 * inline Copy. @Name (known names only) and "task #12" are picked out in the text.
 */

const PATHS = {
  phone: "M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2",
  email: "M3 6a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM4 7l8 6 8-6",
  otp: "M15 7a4 4 0 1 1-3.900 4.900L3 20v-3l2-1v-2l2-1 2.100-2.100A4 4 0 0 1 15 7ZM16 9.500h.01",
  address: "M12 21s7-6.2 7-11.5a7 7 0 0 0-14 0C5 14.800 12 21 12 21ZM12 12a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5",
} as const;
const COPY_PATH = "M9 9h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V10a1 1 0 0 1 1-1ZM5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1";

function Svg({ d, size }: { d: string; size: number }): ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

function CopyAct({ text, what }: { text: string; what: string }): ReactElement {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const id = window.setTimeout(() => setDone(false), 2000);
    return () => window.clearTimeout(id);
  }, [done]);
  return (
    <button type="button" className="z7-act" data-done={done ? "true" : "false"} aria-label={`Copy the ${what}`} onClick={async () => setDone(await copyText(text))}>
      <Svg d={COPY_PATH} size={13} />
      <span aria-live="polite">{done ? "Copied" : "Copy"}</span>
    </button>
  );
}

function LinkCard({ url, host, p }: { url: string; host: string; p: LinkPreview }): ReactElement {
  const [iconOk, setIconOk] = useState(true);
  return (
    <a className="z7-link" href={url} target="_blank" rel="noopener noreferrer nofollow" aria-label={`Open ${p.title} on ${p.site || host}`}>
      <span className="z7-link__ic" aria-hidden="true">
        {p.icon && iconOk ? <img src={p.icon} alt="" width={22} height={22} referrerPolicy="no-referrer" onError={() => setIconOk(false)} /> : (p.site || host).slice(0, 2).toUpperCase()}
      </span>
      <span className="z7-link__b">
        <b>{p.title}</b>
        <small>
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1" />
          </svg>
          {p.site || host}
        </small>
      </span>
    </a>
  );
}

function Card({ c, previews }: { c: SmartCard; previews: Map<string, LinkPreview | null | undefined> }): ReactElement | null {
  if (c.k === "link") {
    const p = previews.get(c.url);
    return p ? <LinkCard url={c.url} host={c.host} p={p} /> : null;
  }
  if (c.k === "code") {
    return (
      <div className="z7-code">
        <div className="z7-code__h">
          <span>Code</span>
          <CopyAct text={c.code} what="code" />
        </div>
        <pre>{c.code}</pre>
      </div>
    );
  }
  return (
    <div className="z7-chip" data-big={c.big ? "true" : "false"}>
      <span className="z7-chip__ic">
        <Svg d={PATHS[c.k]} size={17} />
      </span>
      <span className="z7-chip__b">
        <small>{c.label}</small>
        <b>{c.val}</b>
      </span>
      {c.actLabel ? (
        <a className="z7-act" href={c.actHref} {...(c.k === "address" ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
          {c.actLabel}
        </a>
      ) : null}
      <CopyAct text={c.raw} what={`${c.label.toLowerCase()} ${c.raw.replace(/\n/g, ", ")}`} />
    </div>
  );
}

/** True once the element has been on screen (or when the browser cannot tell): previews are asked for only then. */
function useSeen(ref: RefObject<HTMLElement | null>, needed: boolean): boolean {
  const [seen, setSeen] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (seen || !needed || !ref.current) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setSeen(true);
        io.disconnect();
      }
    }, { rootMargin: "200px" });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [ref, seen, needed]);
  return seen;
}

/**
 * Previews for a bubble's link addresses: what is cached now, the rest as the server answers. Asked for only when
 * the bubble has been in view. After each answer the effect looks again, so an entry the cache dropped is asked for
 * once more (canFetchPreview stops a failing address from being asked in a loop).
 */
function usePreviews(urls: readonly string[], inView: boolean): Map<string, LinkPreview | null | undefined> {
  const key = urls.join(" ");
  const [tick, bump] = useState(0);
  useEffect(() => {
    if (!inView) return;
    let alive = true;
    for (const u of key ? key.split(" ") : []) {
      if (cachedPreview(u) === undefined && canFetchPreview(u)) void fetchLinkPreview(u).then(() => alive && bump((n) => n + 1));
    }
    return () => {
      alive = false;
    };
  }, [key, inView, tick]);
  return new Map(urls.map((u) => [u, cachedPreview(u)]));
}

export function SmartBubble({ text, mentionNames, cards = true }: { text: string; mentionNames?: readonly string[]; cards?: boolean }): ReactElement {
  // The names as one string, so a new array with the same names does not run classify again.
  const nameKey = (mentionNames ?? []).join("");
  // Without cards (a group file's caption) the text is left as written, a fenced block included.
  const smart = useMemo(() => classify(text, { mentionNames: nameKey ? nameKey.split("") : [], fences: cards }), [text, nameKey, cards]);
  const urls = useMemo(() => (cards ? smart.cards.flatMap((c) => (c.k === "link" ? [c.url] : [])) : []), [smart, cards]);
  const body = useRef<HTMLSpanElement>(null);
  const inView = useSeen(body, urls.length > 0);
  const previews = usePreviews(urls, inView);
  const { shown, chipped, carded } = bubbleView(smart, previews, cards);

  return (
    <>
      <span ref={body} style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
        {smart.tokens.map((t, i) => {
          if (t.kind === "text") return <span key={i}>{t.text}</span>;
          if (t.kind === "mention") return <b key={i} className="cv-mention">{t.text}</b>;
          if (t.kind === "task") return <Link key={i} className="z7-task" to={`/app/tasks#task=${t.taskId}`}>{t.text}</Link>;
          if ((t.kind === "phone" || t.kind === "email") && chipped.has(t.kind + t.text)) return <span key={i}>{t.text}</span>;
          if (t.kind === "url" && carded.has(t.href)) return <span key={i}>{t.text}</span>;
          return <Linkified key={i} text={t.text} />;
        })}
      </span>
      {shown.length > 0 ? (
        <div className="z7-sm">
          {shown.map((c, i) => (
            <Card key={i} c={c} previews={previews} />
          ))}
        </div>
      ) : null}
    </>
  );
}
