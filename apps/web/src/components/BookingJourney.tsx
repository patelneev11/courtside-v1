"use client";

import { Button, Text } from "@courtside/ui/web";
import Link from "next/link";
import { useRef, useState } from "react";
import { api, type Booking, type BookingInput } from "@/lib/api";
import { AuthError } from "@/lib/auth";
import { day, Feedback, Locked, money, Panel, planName, readTier, time, useResource } from "./Phase2";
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

export function BookingStatus({ booking, onChange }: { booking: Booking; onChange: (next: Booking) => void }) {
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState(false);

  async function checkStatus() {
    setChecking(true);
    setError("");
    try {
      const next = await api.booking(booking.id);
      onChange(next);
      if (next.retryable && next.failureReason && next.paymentState === "requires_action") setSubmitted(false);
    } catch {
      setError("We couldn’t check your booking status. Try again.");
    } finally {
      setChecking(false);
    }
  }

  const payment = booking.status === "pending" && booking.paymentState === "requires_action" && !submitted ? booking.paymentAction : null;
  return <Panel>
    <Text variant="heading">{payment ? "Review and pay" : bookingStatuses[booking.status]}</Text>
    <Text>{day(booking.startsAt, booking.timezone)} · {time(booking.startsAt, booking.timezone)}</Text>
    <BookingPrice booking={booking} />
    {payment && <>
      <Text>Cancellation terms depend on the provider. This booking does not include a policy or refund quote.</Text>
      <StripeCheckout key={payment.clientSecret} bookingId={booking.id} clientSecret={payment.clientSecret} total={money(booking.pricing.totalCents, booking.pricing.currency)} onPaid={() => { setSubmitted(true); void checkStatus(); }} />
    </>}
    {booking.paymentState === "refunded" && <Text>Refunded</Text>}
    {booking.status === "failed" && <Text>Your booking wasn’t confirmed. Check My bookings before starting another attempt.</Text>}
    {(booking.status === "pending" || booking.status === "cancellation_pending") && <>
      <Text>{payment ? "Your booking is pending payment." : "We’re waiting for confirmation."}</Text>
      <div><Button variant="secondary" loading={checking} onPress={checkStatus}>Check status</Button></div>
    </>}
    <Feedback loading={checking ? "Checking status…" : undefined} error={error} />
  </Panel>;
}

export function BookingJourney({ selection, onBack }: { selection: Selection; onBack: () => void }) {
  const [booking, setBooking] = useState<Booking>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [locked, setLocked] = useState(false);
  const key = useRef<string | undefined>(undefined);

  async function reserve() {
    if (busy || locked) return;
    key.current ??= crypto.randomUUID();
    setBusy(true);
    setError("");
    try {
      setBooking(await api.createBooking(selection.input, key.current));
    } catch (error) {
      const code = error instanceof AuthError ? error.code : "";
      if (code === "ENTITLEMENT_REQUIRED") setLocked(true);
      else if (code === "BOOKING_UNAVAILABLE" || code === "BOOKING_CONFLICT") setError("That time is no longer available. Choose another.");
      else if (code === "AGE_INELIGIBLE" || code === "MINOR_BOOKING_RESTRICTED") setError("This account is not eligible to book this item.");
      else setError("We couldn’t start your booking. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return <div className="cs-stack cs-detail-layout">
    <Panel>
      <Text variant="heading">{selection.label}</Text>
      {selection.place && <Text>{selection.place}</Text>}
      <Text>{day(selection.startsAt, selection.timezone)} · {time(selection.startsAt, selection.timezone)}–{time(selection.endsAt, selection.timezone)}</Text>
      {!booking && <Text>{money(selection.priceCents, selection.currency)} before fees</Text>}
      <div><Button variant="secondary" disabled={busy} onPress={onBack}>{booking ? "Back to results" : "Change"}</Button></div>
    </Panel>
    {booking ? <div className="cs-stack">
      <BookingStatus booking={booking} onChange={setBooking} />
      <Link className="cs-link" href="/bookings">My bookings</Link>
    </div> : <Panel>
      {locked ? <Locked name={selection.label} /> : <>
        <Text>Review the server’s total before paying. Availability isn’t guaranteed until confirmed.</Text>
        <div><Button loading={busy} onPress={reserve}>{selection.input.kind === "class" ? "Join class" : "Continue to payment"}</Button></div>
      </>}
      <Feedback loading={busy ? "Checking availability…" : undefined} error={error} />
    </Panel>}
  </div>;
}
