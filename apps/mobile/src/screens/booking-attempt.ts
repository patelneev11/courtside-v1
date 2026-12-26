import { useRef, useState } from "react";
import { ApiError } from "../api/client";
import { createBooking, getBooking, joinClassByCode, type Booking } from "../api/bookings";
import type { BookingChoice } from "./court-format";

export const bookingKey = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
export type BookingRequest = BookingChoice["item"];
export type BookingAttempt = ReturnType<typeof useBookingAttempt>;
export const checkingBooking = "We couldn't confirm if your booking went through. Don't pay again — check My bookings or try again.";

function unresolved(error: unknown) {
  return !(error instanceof ApiError) || error.status === 0 || error.status >= 500 ||
    error.code === "IDEMPOTENCY_IN_PROGRESS" || error.code === "IDEMPOTENCY_CONFLICT";
}

export function useBookingAttempt(token: string, getIdentity: (request: BookingRequest) => { key: string; bookingId?: string },
  onResult: (booking: Booking) => void) {
  const active = useRef<string | null>(null);
  const writing = useRef(false);
  const [pending, setPending] = useState<BookingRequest>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError>();
  const [retryAt, setRetryAt] = useState(0);
  const [retryReady, setRetryReady] = useState(false);

  async function submit(request: BookingRequest) {
    const id = JSON.stringify(request);
    if (writing.current || retryAt > Date.now() || (active.current && active.current !== id)) return;
    const { key, bookingId } = getIdentity(request);
    active.current = id;
    writing.current = true;
    setBusy(true);
    setError(undefined);
    setRetryReady(false);
    try {
      const result = bookingId ? await getBooking(token, bookingId) : request.kind === "class-code"
        ? await joinClassByCode(token, request.code, key)
        : await createBooking(token, request, key);
      active.current = null;
      setPending(undefined);
      onResult(result);
    } catch (cause) {
      const uncertain = !!bookingId || unresolved(cause);
      setError(cause instanceof ApiError ? cause : undefined);
      if (uncertain) {
        setPending(request);
      } else {
        active.current = null;
        setPending(undefined);
        if (cause instanceof ApiError && cause.code === "RATE_LIMITED" && cause.retryAfterSeconds) {
          const delay = cause.retryAfterSeconds * 1000;
          setRetryAt(Date.now() + delay);
          setTimeout(() => { setRetryAt(0); setRetryReady(true); }, delay);
        }
      }
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  function reconcile(request: BookingRequest, result: Booking) {
    if (writing.current || active.current !== JSON.stringify(request)) return;
    active.current = null;
    setPending(undefined);
    setError(undefined);
    onResult(result);
  }

  return { submit, reconcile, busy, pending, error, retryAt, retryReady,
    clearError: () => { if (!active.current && !retryAt) setError(undefined); } };
}

export function refusalMessage(error: ApiError, kind: BookingRequest["kind"]) {
  switch (error.code) {
    case "AGE_INELIGIBLE": return "We couldn't verify your age eligibility. Contact Courtside support before booking.";
    case "MINOR_BOOKING_RESTRICTED": return kind === "lesson" ? "Players under 18 can't book one-on-one lessons. Choose a class instead."
      : "This booking isn't available to players under 18. Choose another class or time.";
    case "FORBIDDEN": return "This booking is only available to player accounts.";
    case "CLASS_CODE_NOT_FOUND": return "That code didn't match a class. Check it and try again.";
    case "BOOKING_CONFLICT":
    case "BOOKING_UNAVAILABLE": return kind === "class" || kind === "class-code"
      ? "This class has no available spots." : "That time is no longer available.";
    case "EXTERNAL_BOOKING_REQUIRED": return "This club takes bookings on its own site.";
    case "RATE_LIMITED": return error.retryAfterSeconds
      ? `Too many attempts. Try again in ${error.retryAfterSeconds} seconds.` : "Too many attempts. Try again later.";
    default: return "We couldn't start this booking. Try again.";
  }
}
