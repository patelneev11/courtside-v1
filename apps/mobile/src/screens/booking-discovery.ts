import { useEffect, useState } from "react";
import type { Page } from "../api/bookings";

export function useBookingPage<T>(load: (cursor?: string) => Promise<Page<T>>, refresh = 0) {
  const [page, setPage] = useState<Page<T>>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    void load().then((result) => { if (active) setPage(result); }, () => { if (active) setError(true); });
    return () => { active = false; };
  }, [load, revision, refresh]);
  function retry() {
    setError(false);
    setPage(undefined);
    setRevision((value) => value + 1);
  }
  async function more() {
    if (!page?.nextCursor || busy) return;
    setBusy(true);
    try {
      const next = await load(page.nextCursor);
      setPage({ items: [...page.items, ...next.items], nextCursor: next.nextCursor });
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return { page, error, busy, retry, more };
}
