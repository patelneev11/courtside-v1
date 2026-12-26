import { useSyncExternalStore } from "react";
import type { Booking, BookingInput } from "./api";
import { AuthError } from "./auth";

export type Attempt = { target: string; key: string; bookingId?: string; startedAt?: number };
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
  const existing = current.find((item) => item.target === target);
  if (existing?.bookingId) throw new Error("This booking is already in progress");
  if (existing) return existing.key;
  if (current.length) throw new Error("Another booking is still in progress");
  const attempt = { target, key: crypto.randomUUID(), startedAt: Date.now() };
  save(key, [...current, attempt]);
  return attempt.key;
}

export function replayAttempt(accountId: string, attempt: Attempt) {
  if (!attempts(storageKey(accountId)).some(({ target, key, bookingId }) =>
    target === attempt.target && key === attempt.key && !bookingId)) throw new Error("The booking attempt has changed");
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

function sameTarget(target: string, booking: Booking) {
  if (target.startsWith("invitation:")) return false;
  const input = JSON.parse(target) as BookingInput;
  const item = booking.item;
  if (item.kind === "court") return input.kind === item.kind && input.clubId === item.clubId && input.slotRef === item.slotRef;
  if (item.kind === "class") return input.kind === item.kind && input.classId === item.classId;
  return input.kind === item.kind && input.coachUserId === item.coachUserId &&
    Date.parse(input.startsAt) === Date.parse(item.startsAt) && Date.parse(input.endsAt) === Date.parse(item.endsAt);
}

const createdAfterAttempt = (attempt: Attempt, booking: Booking) =>
  attempt.startedAt === undefined || Date.parse(booking.createdAt) >= attempt.startedAt;

export function canConfirmInvitation(attempt: Attempt, booking: Booking) {
  return !attempt.bookingId && attempt.target.startsWith("invitation:") && booking.item.kind === "class" &&
    !isOngoing(booking) && createdAfterAttempt(attempt, booking);
}

export function reconcileAttempts(accountId: string, bookings: Booking[], confirmedInvitationId?: string) {
  try {
    const key = storageKey(accountId);
    const current = attempts(key);
    const next = current.flatMap((attempt) => {
      const match = bookings.find((booking) => attempt.bookingId ? booking.id === attempt.bookingId :
        (createdAfterAttempt(attempt, booking) && sameTarget(attempt.target, booking)) ||
        (booking.id === confirmedInvitationId && canConfirmInvitation(attempt, booking)));
      if (!match) return [attempt];
      return isOngoing(match) ? [{ ...attempt, bookingId: match.id }] : [];
    });
    if (JSON.stringify(next) !== JSON.stringify(current)) save(key, next);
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

function retryAfterDeadline(error: AuthError) {
  const value = error.retryAfter;
  if (!value) return 0;
  return /^\d+$/.test(value) ? Date.now() + Number(value) * 1000 : Date.parse(value);
}

function subscribeCooldown(listener: () => void) {
  const unsubscribe = subscribe(listener);
  const timer = window.setInterval(listener, 250);
  return () => { unsubscribe(); window.clearInterval(timer); };
}

export function useBookingCooldown(accountId: string, bucket: "booking" | "class-code") {
  const key = `courtside:booking-cooldown:${bucket}:${accountId}`;
  const remaining = useSyncExternalStore(subscribeCooldown,
    () => Math.max(0, Math.ceil(((Number(snapshot(key)) || 0) - Date.now()) / 1000)), () => 0);
  return {
    remaining,
    active: () => Number(snapshot(key)) > Date.now(),
    record: (error: unknown) => {
      if (!(error instanceof AuthError) || error.code !== "RATE_LIMITED") return;
      const until = retryAfterDeadline(error);
      if (Number.isFinite(until) && until > Date.now()) {
        try { sessionStorage.setItem(key, String(Math.max(until, Number(snapshot(key)) || 0))); }
        catch { return; }
        window.dispatchEvent(new Event(eventName));
        return true;
      }
    },
  };
}

export function slotLost(code: string) {
  return code === "BOOKING_UNAVAILABLE" || code === "BOOKING_CONFLICT" || code === "CLASS_FULL";
}

export function isAgeRefusal(code: string) {
  return code === "AGE_INELIGIBLE" || code === "MINOR_BOOKING_RESTRICTED";
}

export function bookingRefusal(error: unknown, kind?: BookingInput["kind"]) {
  if (!(error instanceof AuthError)) return undefined;
  const activity = kind === "class" ? "class" : kind === "lesson" ? "lesson" : "booking";
  switch (error.code) {
    case "RATE_LIMITED": {
      const value = error.retryAfter;
      if (!value) return "Too many attempts. Try again later.";
      if (/^\d+$/.test(value)) return `Too many attempts. Try again in ${value} seconds.`;
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? "Too many attempts. Try again later." :
        `Too many attempts. Try again after ${date.toLocaleString()}.`;
    }
    case "AGE_INELIGIBLE": return `We couldn’t verify your age for this ${activity}. Contact support to check your account.`;
    case "MINOR_BOOKING_RESTRICTED": return `This ${activity} isn’t available to minors. Choose an activity that accepts your age group.`;
    case "ROLE_INELIGIBLE":
    case "FORBIDDEN": return "This account’s role can’t make this booking.";
    case "CLASS_FULL": return "This class is full.";
    case "BOOKING_UNAVAILABLE":
    case "BOOKING_CONFLICT": return kind === "class" ? "This class no longer has a spot available." : "That time is no longer available. Choose another.";
  }
}

export async function classTarget(code: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code));
  return `invitation:${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
