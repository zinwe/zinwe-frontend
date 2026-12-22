import { useEffect, useState } from "react";

/** The time, refreshed every `ms` (greeting, "due today", overdue lines), without reading the clock during render. */
export function useNow(ms = 60_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), ms);
    return () => window.clearInterval(id);
  }, [ms]);
  return now;
}
