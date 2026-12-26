import { useRef, useState } from "react";
import { ApiError } from "../api/client";
import { createBooking, joinClassByCode, type Booking, type CreateBookingInput } from "../api/bookings";

export const bookingKey = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
export type BookingRequest = CreateBookingInput | { kind: "code"; code: string };
export type BookingAttempt = ReturnType<typeof useBookingAttempt>;
export const checkingBooking = "We're checking your booking. Don't pay or book again.";

function unresolved(error: unknown) {
  return !(error instanceof ApiError) || error.status === 0 || error.status >= 500 ||
    error.code === "IDEMPOTENCY_IN_PROGRESS" || error.code === "IDEMPOTENCY_CONFLICT";
}

export function useBookingAttempt(token: string, onResult: (booking: Booking) => void) {
  const active = useRef<{ request: BookingRequest; id: string; key: string } | null>(null);
  const writing = useRef(false);
  const [pending, setPending] = useState<BookingRequest>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError>();
  const [retryAt, setRetryAt] = useState(0);
  const [retryReady, setRetryReady] = useState(false);

  async function submit(request: BookingRequest) {
    const id = JSON.stringify(request);
    if (writing.current || retryAt > Date.now() || (active.current && active.current.id !== id)) return;
    if (error?.code === "IDEMPOTENCY_CONFLICT") return;
    const attempt = active.current ?? { request, id, key: bookingKey() };
    active.current = attempt;
    writing.current = true;
    setBusy(true);
    setError(undefined);
    setRetryReady(false);
    try {
      const result = request.kind === "code"
        ? await joinClassByCode(token, request.code, attempt.key)
        : await createBooking(token, request, attempt.key);
      active.current = null;
      setPending(undefined);
      onResult(result);
    } catch (cause) {
      const uncertain = unresolved(cause);
      setError(cause instanceof ApiError ? cause : undefined);
      if (uncertain) {
        setPending(attempt.request);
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

  return { submit, busy, pending, error, retryAt, retryReady,
    clearError: () => { if (!active.current && !retryAt) setError(undefined); } };
}

export function refusalMessage(error: ApiError, kind: BookingRequest["kind"]) {
  switch (error.code) {
    case "AGE_INELIGIBLE": return "We couldn't verify that your account meets the age requirements for this booking.";
    case "MINOR_BOOKING_RESTRICTED": return kind === "lesson" ? "One-to-one lessons are only available to adults."
      : "Your account doesn't meet the age requirements for this class.";
    case "FORBIDDEN": return "This booking is only available to player accounts.";
    case "CLASS_CODE_NOT_FOUND": return "That code didn't match a class. Check it and try again.";
    case "BOOKING_CONFLICT":
    case "BOOKING_UNAVAILABLE": return kind === "class" || kind === "code"
      ? "This class has no available spots." : "That time is no longer available.";
    case "EXTERNAL_BOOKING_REQUIRED": return "This club takes bookings on its own site.";
    case "RATE_LIMITED": return error.retryAfterSeconds
      ? `Too many attempts. Try again in ${error.retryAfterSeconds} seconds.` : "Too many attempts. Try again later.";
    default: return "We couldn't start this booking. Try again.";
  }
}
