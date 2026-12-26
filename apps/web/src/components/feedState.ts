import { useEffect, useRef, useState } from "react";
import type { Page } from "@/lib/api";

function append<T extends { id: string }>(previous: T[], next: T[]) {
  const ids = new Set(previous.map(({ id }) => id));
  return [...previous, ...next.filter(({ id }) => !ids.has(id))];
}

export function useFeedPages<T extends { id: string }>(
  load: (query?: { cursor: string }) => Promise<Page<T>>, enabled: boolean,
) {
  const [items, setItems] = useState<T[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [failure, setFailure] = useState<{ error: unknown }>();
  const failed = failure !== undefined;
  const [loading, setLoading] = useState(false);
  const [added, setAdded] = useState<{ count: number; focusId?: string }>();
  const pending = useRef(false);

  useEffect(() => {
    if (!enabled) return;
    let current = true;
    load().then((page) => {
      if (!current) return;
      setItems((previous) => append(previous, page.items));
      setCursor(page.nextCursor);
      setLoaded(true);
    }, (error: unknown) => {
      if (current) setFailure({ error });
    });
    return () => { current = false; };
  }, [enabled, load]);

  async function next(button: HTMLButtonElement) {
    if (pending.current) return;
    pending.current = true;
    setLoading(true);
    setFailure(undefined);
    setAdded(undefined);
    try {
      const page = await load(cursor === null ? undefined : { cursor });
      const newItems = page.items.filter(({ id }) => !items.some((item) => item.id === id));
      const focusId = page.nextCursor === null && document.activeElement === button ? newItems[0]?.id : undefined;
      setItems((previous) => append(previous, page.items));
      setCursor(page.nextCursor);
      setLoaded(true);
      if (cursor !== null) setAdded({ count: newItems.length, focusId });
    } catch (error) {
      setFailure({ error });
    } finally {
      pending.current = false;
      setLoading(false);
    }
  }

  return { items, setItems, cursor, failed, error: failure?.error, loading: loading || (enabled && !loaded && !failed), added, next };
}

export function useFeedWrite() {
  const attempt = useRef<{ input: string; key: string } | null>(null);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);

  async function run<T>(input: object, write: (key: string) => Promise<T>, saved: (result: T) => void, failed: (error: unknown) => void) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      const serialized = JSON.stringify(input);
      if (attempt.current?.input !== serialized) {
        attempt.current = { input: serialized, key: crypto.randomUUID() };
      }
      const result = await write(attempt.current.key);
      attempt.current = null;
      saved(result);
    } catch (error) {
      failed(error);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return { busy, run };
}
