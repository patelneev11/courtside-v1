import { useEffect, useRef, useState } from "react";
import { ApiError } from "../api/client";
import type { Page } from "../api/pagination";

export type SessionExpired = () => void;
export type Announce = (message: string) => void;
export type SocialIssue = { code?: string; message: string; requestId?: string };

export const communityRestricted = "Only screened adults can share or interact in the community. You can still publish private posts.";

export function errorCode(error: unknown) {
  return error instanceof ApiError ? error.code : undefined;
}

export function isCommunityRestricted(error: unknown) {
  return ["AGE_INELIGIBLE", "MINOR_SOCIAL_RESTRICTED"].includes(errorCode(error) ?? "");
}

function socialIssue(cause: unknown): SocialIssue {
  const error = cause instanceof ApiError ? cause : undefined;
  const code = error?.code;
  let message: string;
  switch (code) {
    case "POST_NOT_FOUND": message = "This post is unavailable."; break;
    case "SESSION_NOT_FOUND": message = "This session is unavailable."; break;
    case "BLOCK_NOT_FOUND": message = "This block is unavailable."; break;
    case "SAFETY_TARGET_NOT_FOUND": message = "This item is unavailable."; break;
    case "AGE_INELIGIBLE":
    case "MINOR_SOCIAL_RESTRICTED": message = communityRestricted; break;
    case "UNAUTHENTICATED": message = "Sign in again to continue."; break;
    case "NETWORK_ERROR": message = "You're offline. Check your connection and try again."; break;
    case "REQUEST_TIMEOUT": message = "The request took too long. Try again."; break;
    case "RATE_LIMITED": message = error?.retryAfterSeconds
      ? `Too many attempts. Try again in ${error.retryAfterSeconds} seconds.`
      : "Too many attempts. Try again later."; break;
    case "IDEMPOTENCY_IN_PROGRESS": message = "Your request is still being processed. Try again to check the same request."; break;
    case "IDEMPOTENCY_CONFLICT": message = "This attempt could not be retried. Review your changes before starting a new attempt."; break;
    case "FORBIDDEN": message = "You don't have access to this action."; break;
    case "VALIDATION_ERROR": message = "Check what you entered and try again."; break;
    default: message = "Something went wrong. Try again.";
  }
  return { code, message, requestId: error?.requestId };
}

function useRequestRecovery(onSessionExpired: SessionExpired) {
  const [issue, setIssue] = useState<SocialIssue>();
  const [limited, setLimited] = useState(false);
  const retryAt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  function handle(cause: unknown) {
    const next = socialIssue(cause);
    if (next.code === "UNAUTHENTICATED") onSessionExpired();
    if (cause instanceof ApiError && next.code === "RATE_LIMITED" && cause.retryAfterSeconds) {
      clearTimeout(timer.current);
      const delay = cause.retryAfterSeconds * 1000;
      retryAt.current = Date.now() + delay;
      setLimited(true);
      timer.current = setTimeout(() => setLimited(false), delay);
    }
    setIssue(next);
  }

  return { issue, limited, handle, clear: () => setIssue(undefined), canRetry: () => Date.now() >= retryAt.current };
}

export function useSocialWrite(onSessionExpired: SessionExpired) {
  const recovery = useRequestRecovery(onSessionExpired);
  const attempt = useRef<{ fingerprint: string; key: string; conflict?: boolean }>(undefined);
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);

  async function submit(fingerprint: string, action: (key: string) => Promise<void>, onFailure?: (error: unknown) => boolean) {
    if (inFlight.current || !recovery.canRetry()) return;
    if (attempt.current?.fingerprint !== fingerprint) {
      attempt.current = {
        fingerprint,
        key: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      };
    }
    const active = attempt.current;
    if (active.conflict) return;
    inFlight.current = true;
    setBusy(true);
    recovery.clear();
    try {
      await action(active.key);
      attempt.current = undefined;
    } catch (cause) {
      if (errorCode(cause) === "IDEMPOTENCY_CONFLICT") active.conflict = true;
      if (!onFailure?.(cause)) recovery.handle(cause);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return {
    ...recovery, busy, submit,
    startOver: () => { attempt.current = undefined; recovery.clear(); },
    blocked: (fingerprint: string) => !!attempt.current?.conflict && attempt.current.fingerprint === fingerprint,
  };
}

export function useSocialPage<T extends { id: string }>(
  load: (cursor?: string) => Promise<Page<T>>, onSessionExpired: SessionExpired, onAdded: (count: number) => void,
  onFailure?: (error: unknown) => boolean, scope?: number,
) {
  const recovery = useRequestRecovery(onSessionExpired);
  const callbacks = useRef({ recovery, onAdded, onFailure });
  callbacks.current = { recovery, onAdded, onFailure };
  const [page, setPage] = useState<Page<T>>();
  const [finalPageFocusId, setFinalPageFocusId] = useState<string>();
  const current = useRef<Page<T>>(undefined);
  const [busy, setBusy] = useState(true);
  const [revision, setRevision] = useState(0);
  const pending = useRef(false);
  const generation = useRef(0);

  async function request(fetchPage: typeof load, marker: number, cursor?: string) {
    pending.current = true;
    setBusy(true);
    setFinalPageFocusId(undefined);
    callbacks.current.recovery.clear();
    try {
      const next = await fetchPage(cursor);
      if (marker !== generation.current) return;
      const existing = cursor ? current.current?.items ?? [] : [];
      const ids = new Set(existing.map(({ id }) => id));
      const added = next.items.filter(({ id }) => !ids.has(id));
      current.current = { items: [...existing, ...added], nextCursor: next.nextCursor };
      setPage(current.current);
      if (cursor) {
        if (next.nextCursor === null) setFinalPageFocusId(added[0]?.id ?? existing.at(-1)?.id);
        callbacks.current.onAdded(added.length);
      }
    } catch (cause) {
      if (marker === generation.current && !callbacks.current.onFailure?.(cause)) callbacks.current.recovery.handle(cause);
    } finally {
      if (marker === generation.current) {
        pending.current = false;
        setBusy(false);
      }
    }
  }

  useEffect(() => {
    current.current = undefined;
    setPage(undefined);
    void request(load, ++generation.current);
    return () => { generation.current++; };
  }, [load, revision, scope]);

  function reload() {
    generation.current++;
    current.current = undefined;
    setPage(undefined);
    if (!recovery.canRetry()) {
      setBusy(false);
      return;
    }
    setBusy(true);
    recovery.clear();
    setRevision((value) => value + 1);
  }

  function update(transform: (items: T[]) => T[]) {
    if (!current.current) return;
    current.current = { ...current.current, items: transform(current.current.items) };
    setPage(current.current);
  }

  function more() {
    if (!pending.current && recovery.canRetry() && current.current?.nextCursor) {
      void request(load, generation.current, current.current.nextCursor);
    }
  }

  return { page, finalPageFocusId, busy, issue: recovery.issue, limited: recovery.limited, reload, update, more };
}

export function useSocialDetail<T>(load: () => Promise<T>, onSessionExpired: SessionExpired, onFailure?: (error: unknown) => void) {
  const recovery = useRequestRecovery(onSessionExpired);
  const callbacks = useRef({ recovery, onFailure });
  callbacks.current = { recovery, onFailure };
  const [item, setItem] = useState<T>();
  const [busy, setBusy] = useState(true);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let active = true;
    load().then((result) => {
      if (active) { setItem(result); setBusy(false); }
    }, (cause: unknown) => {
      if (!active) return;
      callbacks.current.onFailure?.(cause);
      callbacks.current.recovery.handle(cause);
      setBusy(false);
    });
    return () => { active = false; };
  }, [load, revision]);

  function refresh(keepItem = false) {
    if (!recovery.canRetry()) return;
    if (!keepItem) setItem(undefined);
    setBusy(true);
    recovery.clear();
    setRevision((value) => value + 1);
  }

  return { item, setItem, busy, issue: recovery.issue, limited: recovery.limited, refresh };
}
