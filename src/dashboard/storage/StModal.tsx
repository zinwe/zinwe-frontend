import { useEffect, useRef, type ReactElement, type ReactNode } from "react";

/**
 * The boards' small confirm (`.z-modal`, an alertdialog): centred on desktop, a bottom sheet on a phone. Escape and
 * the scrim cancel; Tab stays inside; focus starts on the safe button (the first) and returns to the opener.
 */
export function StModal({ labelledBy, onClose, children }: { labelledBy: string; onClose: () => void; children: ReactNode }): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>(".f button, .f a")?.focus();
    return () => back?.focus?.();
  }, []);
  useEffect(() => {
    const root = ref.current;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== "Tab" || !root) return;
      const items = Array.from(root.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), input, select, textarea"));
      if (!items.length) return;
      const a = items[0];
      const z = items[items.length - 1];
      if (e.shiftKey && document.activeElement === a) {
        e.preventDefault();
        z.focus();
      } else if (!e.shiftKey && document.activeElement === z) {
        e.preventDefault();
        a.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return (
    <div className="zst zst-ov" style={{ display: "contents" }}>
      <button type="button" className="st-scrim" style={{ zIndex: 185 }} aria-label="Cancel" tabIndex={-1} onClick={onClose} />
      <div ref={ref} className="st-modal" role="alertdialog" aria-modal="true" aria-labelledby={labelledBy}>
        {children}
      </div>
    </div>
  );
}
