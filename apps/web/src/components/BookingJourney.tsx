"use client";

import { Button, Text } from "@courtside/ui/web";
import Link from "next/link";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { api, type Booking, type BookingInput } from "@/lib/api";
import { AuthError } from "@/lib/auth";
import { bookingRefusal, finishAttempt, isAgeRefusal, isAmbiguous, isOngoing, isWriteLocked, reconcileAttempts, replayAttempt, setWriteLock, slotLost, startAttempt, useAttempts, useBookingCooldown, type Attempt } from "@/lib/bookingAttempts";
import { useAccount } from "./AppShell";
import { day, Feedback, Locked, money, Panel, planName, readTier, StepTitle, time, useResource } from "./Phase2";
import { StripeCheckout } from "./StripeCheckout";

export const bookingNames = { court: "Court time", lesson: "Lesson", class: "Class" };
export const bookingStatuses = { pending: "Pending", confirmed: "Confirmed", cancellation_pending: "Cancellation pending", cancelled: "Cancelled", failed: "Failed" };

export type Selection = {
  input: BookingInput; label: string; place?: string;
  startsAt: string; endsAt: string; timezone?: string; priceCents: number; currency: string;
};

export function BookingPrice({ booking }: { booking: Booking }) {
  const tier = useResource(readTier, "tier");
  const { currency, subtotalCents, feeCents, totalCents } = booking.pricing;
  return <dl className="cs-stack">
    <div className="cs-row cs-between"><dt>Item · {bookingNames[booking.item.kind]}</dt><dd>{money(subtotalCents, currency)}</dd></div>
    <div className="cs-row cs-between"><dt>Booking fees{tier.data ? ` (${planName(tier.data)})` : ""}</dt><dd>{money(feeCents, currency)}</dd></div>
    <div className="cs-row cs-between"><dt>Total</dt><dd>{money(totalCents, currency)}</dd></div>
  </dl>;
}

export function Recovery({ bookingId, otherAttempt = false, recovered = false, onRetry, busy, remaining }: {
  bookingId?: string; otherAttempt?: boolean; recovered?: boolean; onRetry?: () => void; busy?: boolean; remaining?: number;
}) {
  return <>
    <StepTitle>Check your booking</StepTitle>
    <Text>{recovered ? "We found your booking. Open it to review its status." :
      bookingId ? "This booking is already in progress. Check its status before booking again." : otherAttempt ?
      "Resolve your previous booking attempt before starting a new booking." :
      "We couldn’t confirm whether this booking was started. Retry this attempt to check the same reservation, or check My bookings."}</Text>
    <div className="cs-row cs-cta">
      {onRetry && <Button loading={busy} disabled={!!remaining} onPress={onRetry}>{remaining ? `Try again in ${remaining}s` : "Retry booking attempt"}</Button>}
      <Link className="cs-link cs-action" href={bookingId ? `/bookings?booking=${encodeURIComponent(bookingId)}` : "/bookings"}>{bookingId ? "Check booking status" : "View my bookings"}</Link>
    </div>
  </>;
}

export function StoredBookingRecovery({ attempt }: { attempt?: Attempt }) {
  const accountId = useAccount()?.id ?? "";
  const cooldown = useBookingCooldown(accountId, "booking");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [recoveredId, setRecoveredId] = useState<string>();
  const canRetry = attempt && !attempt.bookingId && !attempt.target.startsWith("invitation:");

  async function retry() {
    if (!attempt || !canRetry || busy || cooldown.active()) return;
    setBusy(true);
    setError("");
    let input: BookingInput | undefined;
    let submitted = false;
    try {
      input = JSON.parse(attempt.target) as BookingInput;
      const replay = await api.createBooking(input, () => {
        const key = replayAttempt(accountId, attempt);
        submitted = true;
        return key;
      });
      let booking: Booking;
      try { booking = await api.booking(replay.id); }
      catch { setError("We couldn’t verify this booking. Retry the attempt or check My bookings."); return; }
      finishAttempt(accountId, attempt.key, booking);
      setRecoveredId(booking.id);
    } catch (failure) {
      const code = failure instanceof AuthError ? failure.code : "";
      cooldown.record(failure);
      if (submitted && !isAmbiguous(failure) && code !== "RATE_LIMITED") finishAttempt(accountId, attempt.key);
      setError(bookingRefusal(failure, input?.kind) ?? "We couldn’t verify this booking. Retry the attempt or check My bookings.");
    } finally {
      setBusy(false);
    }
  }

  if (!attempt && !recoveredId && !error) return null;
  return <Panel>
    {(attempt || recoveredId) && <Recovery bookingId={attempt?.bookingId ?? (attempt ? undefined : recoveredId)}
      recovered={!!recoveredId && (!attempt || attempt.bookingId === recoveredId)}
      otherAttempt={!canRetry} onRetry={canRetry ? retry : undefined} busy={busy} remaining={cooldown.remaining} />}
    <Feedback error={error} />
  </Panel>;
}

export function BookingStatus({ booking, onChange, onDone, displayedPrice }: {
  booking: Booking; onChange: (next: Booking) => void; onDone?: () => void;
  displayedPrice?: { priceCents: number; currency: string };
}) {
  const accountId = useAccount()?.id ?? "";
  const paymentKey = `courtside:payment:${booking.id}`;
  const [checking, setChecking] = useState(false);
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState(() => isWriteLocked(paymentKey));
  const [hasSubmitted, setHasSubmitted] = useState(submitted);
  const requestInFlight = useRef(false);
  const [priceNotice, setPriceNotice] = useState(displayedPrice &&
    (displayedPrice.currency !== booking.pricing.currency || displayedPrice.priceCents !== booking.pricing.totalCents));

  useEffect(() => {
    reconcileAttempts(accountId, [booking]);
    if (isOngoing(booking)) return;
    if (isWriteLocked(paymentKey)) {
      try { setWriteLock(paymentKey, false); } catch {}
    }
  }, [accountId, booking, paymentKey]);

  async function checkStatus(paymentUncertain = false, background?: AbortSignal) {
    if (requestInFlight.current) return;
    requestInFlight.current = true;
    if (!background) {
      setChecking(true);
      setError(paymentUncertain ? "We couldn’t verify your payment. Check the booking status before paying again." : "");
    }
    try {
      const next = await api.booking(booking.id);
      if (background?.aborted) return;
      if (next.pricing.totalCents !== booking.pricing.totalCents || next.pricing.currency !== booking.pricing.currency) setPriceNotice(true);
      onChange(next);
      if (next.status === "pending" && next.retryable && next.failureReason && next.paymentState === "requires_action") {
        setWriteLock(paymentKey, false);
        setSubmitted(false);
        setError(next.failureReason === "card_expired" ? "Your card expired. Try another card." :
          next.failureReason === "payment_declined" ? "Your card was declined. Try another card." :
          "We couldn’t complete payment. Review your booking and try again.");
      } else if (!isOngoing(next)) setError("");
    } catch {
      if (!background) setError("We couldn’t check your booking status. Try again.");
    } finally {
      requestInFlight.current = false;
      if (!background) setChecking(false);
    }
  }

  const pollStatus = useEffectEvent((signal: AbortSignal) => {
    if (!paying) void checkStatus(false, signal);
  });
  const ongoing = isOngoing(booking);
  useEffect(() => {
    if (!ongoing) return;
    const controller = new AbortController();
    const timer = window.setInterval(() => pollStatus(controller.signal), 5000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [booking.id, ongoing]);

  function beginPayment() {
    try {
      if (requestInFlight.current || isWriteLocked(paymentKey)) return false;
      setWriteLock(paymentKey, true);
      setPaying(true);
      setError("");
      return true;
    } catch {
      setError("Secure session storage is unavailable. No payment was submitted.");
      return false;
    }
  }

  function resetUnsubmittedPayment() {
    setWriteLock(paymentKey, false);
    setPaying(false);
  }

  const payment = booking.status === "pending" && booking.paymentState === "requires_action" && !submitted ? booking.paymentAction : null;
  const freeClass = booking.item.kind === "class" && booking.paymentState === "not_required" && booking.pricing.totalCents === 0;
  const total = money(booking.pricing.totalCents, booking.pricing.currency);
  if (booking.status === "confirmed" && onDone) return <Panel>
    <StepTitle>Confirmed</StepTitle>
    <Feedback status="You’re booked." />
    <Text>{day(booking.startsAt, booking.timezone)} · {time(booking.startsAt, booking.timezone)}</Text>
    <Text>Booking reference: {booking.id}</Text>
    {!freeClass && <BookingPrice booking={booking} />}
    <div className="cs-row cs-cta"><Button onPress={onDone}>Done</Button><Link className="cs-link cs-action" href="/bookings">View my bookings</Link></div>
  </Panel>;

  return <Panel>
    <StepTitle>{payment ? "Review and pay" : booking.status === "pending" ? "Confirming your booking" : bookingStatuses[booking.status]}</StepTitle>
    <Text>{day(booking.startsAt, booking.timezone)} · {time(booking.startsAt, booking.timezone)}</Text>
    {!freeClass && <BookingPrice booking={booking} />}
    <Feedback status={payment && priceNotice ? `The price changed to ${total}. Review and pay${hasSubmitted ? " again" : ""}.` : undefined} />
    {payment && <>
      <Text>Cancellation terms depend on the provider. This booking does not include a policy or refund quote.</Text>
      <StripeCheckout key={payment.clientSecret} bookingId={booking.id} clientSecret={payment.clientSecret} total={total}
        disabled={checking} onStart={beginPayment} onValidationError={resetUnsubmittedPayment}
        onSettled={(uncertain) => { setPaying(false); setSubmitted(true); setHasSubmitted(true); void checkStatus(uncertain); }} />
    </>}
    {booking.paymentState === "refunded" && <Text>Refunded</Text>}
    {booking.status === "failed" && <Text>Your booking wasn’t confirmed. Check My bookings before starting another attempt.</Text>}
    {(booking.status === "pending" || booking.status === "cancellation_pending") && <>
      <Text>{payment ? "Your booking is pending payment." : "We’re waiting for confirmation. Don’t book again."}</Text>
      <div className="cs-cta"><Button variant="secondary" disabled={paying} loading={checking} onPress={() => void checkStatus()}>Check status</Button></div>
    </>}
    <Feedback loading={checking ? "Checking status…" : undefined}
      status={booking.status === "pending" && (submitted || booking.paymentState === "processing") ? "Processing payment" : undefined} error={error} />
  </Panel>;
}

export function BookingJourney({ selection, onBack, onSlotLost, coachesHref }: { selection: Selection; onBack: () => void; onSlotLost?: () => void; coachesHref?: string }) {
  const accountId = useAccount()?.id ?? "";
  const target = JSON.stringify(selection.input);
  const attempts = useAttempts(accountId);
  const existing = attempts?.find((item) => item.target === target);
  const blocking = existing ?? attempts?.[0];
  const cooldown = useBookingCooldown(accountId, "booking");
  const [booking, setBooking] = useState<Booking>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [locked, setLocked] = useState(false);
  const [lost, setLost] = useState(false);
  const [ageRefused, setAgeRefused] = useState(false);

  async function reserve() {
    if (busy || locked || lost || ageRefused || (blocking && (!existing || existing.bookingId)) || cooldown.active()) return;
    let key: string | undefined;
    setBusy(true);
    setError("");
    try {
      if (!navigator.onLine) throw new TypeError("Offline");
      let next = await api.createBooking(selection.input, () => key = startAttempt(accountId, target));
      if (existing) {
        try { next = await api.booking(next.id); }
        catch { setError("We couldn’t verify this booking. Retry the attempt or check My bookings."); return; }
      }
      if (key) finishAttempt(accountId, key, next);
      setBooking(next);
    } catch (error) {
      const code = error instanceof AuthError ? error.code : "";
      cooldown.record(error);
      if (key && isAmbiguous(error)) return;
      if (key && !(existing && code === "RATE_LIMITED")) finishAttempt(accountId, key);
      if (key && slotLost(code)) { setLost(true); onSlotLost?.(); }
      if (code === "ENTITLEMENT_REQUIRED") setLocked(true);
      else {
        setAgeRefused(isAgeRefusal(code) && selection.input.kind !== "court");
        setError(!key && error instanceof TypeError
          ? "You appear to be offline. Reconnect and try again. No booking was submitted."
          : bookingRefusal(error, selection.input.kind) ?? "We couldn’t start your booking. Try again.");
      }
    } finally {
      setBusy(false);
    }
  }

  return <div className="cs-stack cs-detail-layout">
    <Panel>
      {booking ? <Text variant="heading">{selection.label}</Text> : <StepTitle>{selection.label}</StepTitle>}
      {selection.place && <Text>{selection.place}</Text>}
      <Text>{day(selection.startsAt, selection.timezone)} · {time(selection.startsAt, selection.timezone)}–{time(selection.endsAt, selection.timezone)}</Text>
      {!booking && <Text>{money(selection.priceCents, selection.currency)} before fees</Text>}
      {!booking && <div className="cs-cta"><Button variant="secondary" disabled={busy} onPress={onBack}>Change</Button></div>}
    </Panel>
    {booking ? <div className="cs-stack">
      <BookingStatus booking={booking} onChange={setBooking} onDone={onBack} displayedPrice={selection} />
      {booking.status !== "confirmed" && <div className="cs-row cs-cta">
        <Button variant="secondary" onPress={onBack}>Back to results</Button><Link className="cs-link" href="/bookings">View my bookings</Link>
      </div>}
    </div> : <Panel>
      {locked ? <Locked name={selection.label} /> : <>
        {!busy && blocking ? <Recovery bookingId={blocking.bookingId} otherAttempt={!existing} /> :
          <Text>Review the server’s total before paying. Availability isn’t guaranteed until confirmed.</Text>}
        {(!blocking || (existing && !existing.bookingId)) && !lost && <div className="cs-cta"><Button loading={busy} disabled={ageRefused || cooldown.remaining > 0} onPress={reserve}>
          {ageRefused ? (selection.input.kind === "lesson" ? "Can’t book this lesson" : "Can’t join this class") :
            cooldown.remaining ? `Try again in ${cooldown.remaining}s` : existing ? "Retry booking attempt" : selection.input.kind === "class" ? "Join class" : "Continue to payment"}
        </Button></div>}
      </>}
      <Feedback loading={busy ? "Checking availability…" : undefined} error={error} />
      {ageRefused && <div className="cs-cta">{selection.input.kind === "lesson" ?
        <Link className="cs-link cs-action" href={coachesHref ?? "/book?tab=coaches"}>Back to coaches</Link> :
        <Button variant="secondary" onPress={onBack}>Back to classes</Button>}
      </div>}
    </Panel>}
  </div>;
}
