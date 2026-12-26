import { useSyncExternalStore } from "react";
import type { Booking } from "./api";
import { AuthError } from "./auth";

type Attempt = { target: string; key: string; bookingId?: string };
const eventName = "courtside:booking-attempt";
const storageKey = (accountId: string) => `courtside:attempts:${accountId}`;

function subscribe(listener: () => void) {
  window.addEventListener(eventName, listener);
  return () => window.removeEventListener(eventName, listener);
}

function snapshot(key: string) {
  try { return sessionStorage.getItem(key) ?? "[]"; } catch { return null; }
}

function attempts(key: string): Attempt[] {
  const raw = snapshot(key);
  if (raw === null) throw new Error("Session storage is unavailable");
  return JSON.parse(raw);
}

function save(key: string, value: Attempt[]) {
  sessionStorage.setItem(key, JSON.stringify(value));
  window.dispatchEvent(new Event(eventName));
}

export function useAttempts(accountId: string) {
  const key = storageKey(accountId);
  const raw = useSyncExternalStore(subscribe, () => snapshot(key), () => "[]");
  if (raw === null) return null;
  try { return JSON.parse(raw) as Attempt[]; } catch { return null; }
}

export function startAttempt(accountId: string, target: string) {
  const key = storageKey(accountId);
  const current = attempts(key);
  if (current.some((item) => !item.bookingId || item.target === target)) return null;
  const attempt = { target, key: crypto.randomUUID() };
  save(key, [...current, attempt]);
  return attempt.key;
}

export function finishAttempt(accountId: string, attemptKey: string, booking?: Booking) {
  const key = storageKey(accountId);
  const current = attempts(key);
  save(key, booking && isOngoing(booking) ? current.map((item) => item.key === attemptKey ? { ...item, bookingId: booking.id } : item)
    : current.filter((item) => item.key !== attemptKey));
}

export function isOngoing(booking: Booking) {
  return booking.status === "pending" || booking.status === "cancellation_pending";
}

export function reconcileAttempt(accountId: string, booking: Booking) {
  try {
    const key = storageKey(accountId);
    const current = attempts(key);
    const next = current.filter((item) => item.bookingId !== booking.id || isOngoing(booking));
    if (next.length !== current.length) save(key, next);
  } catch {}
}

export function useWriteLock(key: string) {
  return useSyncExternalStore(subscribe, () => isWriteLocked(key), () => false);
}

export const isWriteLocked = (key: string) => snapshot(key) !== "[]";

export function setWriteLock(key: string, locked: boolean) {
  if (locked) sessionStorage.setItem(key, "locked");
  else sessionStorage.removeItem(key);
  window.dispatchEvent(new Event(eventName));
}

export function isAmbiguous(error: unknown) {
  return !(error instanceof AuthError) || !error.status || error.status >= 500 ||
    error.code === "UNKNOWN" || error.code === "IDEMPOTENCY_IN_PROGRESS" || error.code === "IDEMPOTENCY_CONFLICT";
}

export function bookingRefusal(error: unknown, isClass = false) {
  if (!(error instanceof AuthError)) return undefined;
  switch (error.code) {
    case "RATE_LIMITED": {
      const value = error.retryAfter;
      if (!value) return "Too many attempts. Try again later.";
      if (/^\d+$/.test(value)) return `Too many attempts. Try again in ${value} seconds.`;
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? "Too many attempts. Try again later." :
        `Too many attempts. Try again after ${date.toLocaleString()}.`;
    }
    case "AGE_INELIGIBLE":
    case "MINOR_BOOKING_RESTRICTED": return "This account doesn’t meet the age requirements for this booking.";
    case "ROLE_INELIGIBLE":
    case "FORBIDDEN": return "This account’s role can’t make this booking.";
    case "CLASS_FULL": return "This class is full.";
    case "BOOKING_UNAVAILABLE":
    case "BOOKING_CONFLICT": return isClass ? "This class no longer has a spot available." : "That time is no longer available. Choose another.";
  }
}

export async function classTarget(code: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code));
  return `invitation:${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
