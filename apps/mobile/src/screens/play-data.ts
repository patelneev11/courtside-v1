import { useEffect, useRef, useState } from "react";
import { ApiError } from "../api/client";
import type { Page } from "../api/bookings";
import type { SinglesMatch } from "../api/play";
import { bookingKey } from "./booking-attempt";

export const code = (error: unknown) => error instanceof ApiError ? error.code : undefined;
export const ageRestricted = (error: unknown) =>
  ["AGE_INELIGIBLE", "MINOR_COMPETITION_RESTRICTED", "MINOR_LEADERBOARD_RESTRICTED"].includes(code(error) ?? "");
export const competitionNotice = "Competition is available to screened adults. You can still browse leagues.";
export const opponent = (match: SinglesMatch, userId: string) =>
  (match.playerA.userId === userId ? match.playerB : match.playerA).displayName;
export const matchStatus: Record<SinglesMatch["status"], string> = {
  unscheduled: "Unscheduled", scheduled: "Scheduled", awaiting_confirmation: "Waiting for the other score report.",
  disputed: "The score reports differ. This result does not count while in review.", confirmed: "Confirmed", forfeited: "Match forfeited.",
};
export const displayTime = (date: string) => new Intl.DateTimeFormat(undefined, {
  year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
}).format(new Date(date));

type Read<T> = { data?: T; error?: unknown; loading: boolean };

export function usePlayRead<T>(read?: () => Promise<T>, scope?: string | number) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<Read<T> & { read: typeof read; revision: number; scope: typeof scope }>();
  const key = useRef({ read, revision, scope });
  key.current = { read, revision, scope };
  useEffect(() => {
    if (!read) return;
    let active = true;
    read().then(
      (data) => { if (active) setState({ read, revision, scope, data, loading: false }); },
      (error: unknown) => { if (active) setState({ read, revision, scope, error, loading: false }); },
    );
    return () => { active = false; };
  }, [read, revision, scope]);
  const result: Read<T> = state && state.read === read && state.revision === revision && state.scope === scope ? state : { loading: !!read };
  const stillCurrent = () => key.current.read === read && key.current.revision === revision && key.current.scope === scope;
  return {
    ...result,
    retry: () => setRevision((value) => value + 1),
    replace: (data: T) => { if (stillCurrent()) setState({ read, revision, scope, data, loading: false }); },
    reject: (error: unknown) => { if (stillCurrent()) setState({ read, revision, scope, error, loading: false }); },
  };
}

export function usePlayWrite() {
  const active = useRef(false);
  const attempt = useRef<{ identity: string; key: string }>(null);
  const [busy, setBusy] = useState(false);

  async function run(identity: string, action: (key: string) => Promise<void>, onError: (error: unknown) => void) {
    if (active.current) return;
    const key = attempt.current?.identity === identity ? attempt.current.key : bookingKey();
    attempt.current = { identity, key };
    active.current = true;
    setBusy(true);
    try {
      await action(key);
      attempt.current = null;
    } catch (error) {
      if (error instanceof ApiError && error.status > 0 && error.status < 500 &&
        !["IDEMPOTENCY_IN_PROGRESS", "IDEMPOTENCY_CONFLICT"].includes(error.code)) attempt.current = null;
      onError(error);
    } finally {
      active.current = false;
      setBusy(false);
    }
  }
  return { run, busy };
}

export function usePlayPage<T, P extends Page<T>>(read?: (cursor?: string) => Promise<P>, scope?: string | number) {
  const result = usePlayRead(read, scope);
  const [more, setMore] = useState<{ page: P; loading?: boolean; error?: boolean }>();
  const locked = useRef<P | null>(null);

  async function loadMore() {
    const page = result.data;
    if (!read || !page?.nextCursor || locked.current === page) return;
    locked.current = page;
    setMore({ page, loading: true });
    try {
      const next = await read(page.nextCursor);
      result.replace({ ...next, items: [...page.items, ...next.items] });
    } catch {
      setMore({ page, error: true });
    } finally {
      if (locked.current === page) locked.current = null;
    }
  }

  return { ...result, loadMore, moreLoading: more?.page === result.data && more?.loading,
    moreError: more?.page === result.data && more?.error };
}
