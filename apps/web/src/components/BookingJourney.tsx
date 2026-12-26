"use client";

import { Button, Text } from "@courtside/ui/web";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, type Booking, type BookingInput } from "@/lib/api";
import { AuthError } from "@/lib/auth";
import { bookingRefusal, finishAttempt, isAmbiguous, isOngoing, isWriteLocked, reconcileAttempts, setWriteLock, startAttempt, useAttempts } from "@/lib/bookingAttempts";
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

export function Recovery({ bookingId }: { bookingId?: string }) {
  return <>
    <StepTitle>Check your booking</StepTitle>
    <Text>{bookingId ? "This booking is already in progress. Check its status before booking again." :
      "We couldn’t confirm whether your booking was started. Don’t book again. Check My bookings or contact support if you can’t find it."}</Text>
    <div className="cs-cta"><Link className="cs-link cs-action" href={bookingId ? `/bookings?booking=${encodeURIComponent(bookingId)}` : "/bookings"}>{bookingId ? "Check booking status" : "View my bookings"}</Link></div>
  </>;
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
  const [priceNotice, setPriceNotice] = useState(displayedPrice &&
    (displayedPrice.currency !== booking.pricing.currency || displayedPrice.priceCents !== booking.pricing.subtotalCents));

  useEffect(() => {
    reconcileAttempts(accountId, [booking]);
    if (isOngoing(booking)) return;
    if (isWriteLocked(paymentKey)) {
      try { setWriteLock(paymentKey, false); } catch {}
    }
  }, [accountId, booking, paymentKey]);

  async function checkStatus(paymentUncertain = false) {
    setChecking(true);
    setError(paymentUncertain ? "We couldn’t verify your payment. Check the booking status before paying again." : "");
    try {
      const next = await api.booking(booking.id);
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
      setError("We couldn’t check your booking status. Try again.");
    } finally {
      setChecking(false);
    }
  }

  function beginPayment() {
    try {
      if (isWriteLocked(paymentKey)) return false;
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
    <Feedback status={payment && priceNotice ? `The price changed to ${total}. Review and pay again.` : undefined} />
    {payment && <>
      <Text>Cancellation terms depend on the provider. This booking does not include a policy or refund quote.</Text>
      <StripeCheckout key={payment.clientSecret} bookingId={booking.id} clientSecret={payment.clientSecret} total={total}
        disabled={checking} onStart={beginPayment} onValidationError={resetUnsubmittedPayment}
        onSettled={(uncertain) => { setPaying(false); setSubmitted(true); void checkStatus(uncertain); }} />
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

export function BookingJourney({ selection, onBack }: { selection: Selection; onBack: () => void }) {
  const accountId = useAccount()?.id ?? "";
  const target = JSON.stringify(selection.input);
  const attempts = useAttempts(accountId);
  const blocked = attempts?.find((item) => !item.bookingId || item.target === target);
  const [booking, setBooking] = useState<Booking>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [locked, setLocked] = useState(false);

  async function reserve() {
    if (busy || locked || blocked) return;
    let key: string | null;
    try { key = startAttempt(accountId, target); }
    catch { setError("Secure session storage is unavailable. No booking was submitted."); return; }
    if (!key) return;
    setBusy(true);
    setError("");
    try {
      const next = await api.createBooking(selection.input, key);
      finishAttempt(accountId, key, next);
      setBooking(next);
    } catch (error) {
      if (isAmbiguous(error)) return;
      try { finishAttempt(accountId, key); }
      catch { setError("Secure session storage is unavailable. Check My bookings before trying again."); return; }
      const code = error instanceof AuthError ? error.code : "";
      if (code === "ENTITLEMENT_REQUIRED") setLocked(true);
      else setError(bookingRefusal(error, selection.input.kind === "class") ?? "We couldn’t start your booking. Try again.");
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
      {locked ? <Locked name={selection.label} /> : !busy && blocked ? <Recovery bookingId={blocked.bookingId} /> : <>
        <Text>Review the server’s total before paying. Availability isn’t guaranteed until confirmed.</Text>
        <div className="cs-cta"><Button loading={busy} onPress={reserve}>{selection.input.kind === "class" ? "Join class" : "Continue to payment"}</Button></div>
      </>}
      <Feedback loading={busy ? "Checking availability…" : undefined} error={error} />
    </Panel>}
  </div>;
}
