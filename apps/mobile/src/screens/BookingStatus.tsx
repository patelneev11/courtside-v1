import { useEffect, useState } from "react";
import { View } from "react-native";
import { Alert, Badge, Button, Card, Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { getBooking, type Booking } from "../api/bookings";
import { courtDate, courtTime, money, statusText, type BookingChoice } from "./court-format";
import { RouteHeading } from "./RouteHeading";
import { useStatusAnnouncement } from "./status-announcement";

const failureMessages: Record<NonNullable<Booking["failureReason"]>, string> = {
  payment_declined: "Your card was declined. Try another card.",
  card_expired: "Your card expired. Try another card.",
  payment_requires_action_timeout: "We couldn't verify your card. Try again.",
  provider_rejected: "We couldn't book that time.",
  hold_expired: "Your hold ended. Choose a time again.",
  internal_error: "Something went wrong. Check your booking status.",
};

export function bookingIssue(booking: Booking) {
  return booking.failureReason ? failureMessages[booking.failureReason] : null;
}

export function BookingDetails({ booking, choice }: { booking: Booking; choice?: BookingChoice }) {
  const { startsAt, endsAt, timezone, pricing } = booking;
  return (
    <Card>
      <View style={{ gap: spacing.sm }}>
        <Text variant="heading">{choice && choice.item.kind !== "class-code" ? choice.title
          : booking.item.kind === "court" ? "Court booking" : booking.item.kind === "lesson" ? "Lesson" : "Class"}</Text>
        {choice && "description" in choice && choice.description && <Text>{choice.description}</Text>}
        <Text>{courtDate(startsAt, timezone)} · {courtTime(startsAt, timezone)}–{courtTime(endsAt, timezone)}</Text>
        <Badge>{statusText(booking.status, booking.paymentState)}</Badge>
        <Text>Total: {money(pricing.totalCents, pricing.currency)}</Text>
        <Text>Booking reference: {booking.id}</Text>
      </View>
    </Card>
  );
}

export function BookingStatus({ token, initial, choice, onDone, onBookings, onResume, onUpdate }: {
  token: string; initial: Booking; choice?: BookingChoice; onDone: () => void; onBookings: () => void;
  onResume: (booking: Booking) => void; onUpdate: (booking: Booking) => void;
}) {
  const [booking, setBooking] = useState(initial);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const unsettled = booking.status === "pending" || booking.status === "cancellation_pending";
  useEffect(() => {
    if (!unsettled || booking.paymentAction || loading) return;
    let active = true;
    const timer = setTimeout(() => {
      getBooking(token, booking.id).then(
        (result) => { if (active) { setBooking(result); onUpdate(result); setError(false); } },
        () => { if (active) setError(true); },
      );
    }, 5000);
    return () => { active = false; clearTimeout(timer); };
  }, [booking, loading, onUpdate, token, unsettled]);

  async function checkStatus() {
    setLoading(true);
    setError(false);
    try {
      const result = await getBooking(token, booking.id);
      setBooking(result);
      onUpdate(result);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }

  const confirmed = booking.status === "confirmed";
  const failed = booking.status === "failed";
  const title = confirmed ? "Booking confirmed" : booking.status === "pending" ? "Confirming your booking" : "Booking details";
  useStatusAnnouncement(error ? undefined : booking.status === "pending" ? title
    : booking.status === "cancellation_pending" ? "Cancellation is being confirmed."
      : booking.status === "cancelled" ? statusText(booking.status, booking.paymentState) : undefined);
  return (
    <View style={{ gap: spacing.md }}>
      <RouteHeading key={title}>{title}</RouteHeading>
      <View accessibilityLiveRegion="polite" style={{ gap: spacing.sm }}>
        {confirmed && <Alert variant="success">You're booked.</Alert>}
        {failed && <Alert variant="error">We couldn't confirm this booking. {bookingIssue(booking)} {booking.paymentState === "refunded" ? "Payment refunded." : ""}</Alert>}
        {booking.status === "pending" && <Text>{booking.paymentAction ? "Complete payment to continue this booking."
          : "Your booking hasn't been confirmed yet. Don't book again."}</Text>}
        {booking.status === "cancellation_pending" && <Text>Cancellation is being confirmed.</Text>}
        {error && <Alert variant="error">We couldn't check your booking. Don't pay again. Check My bookings.</Alert>}
      </View>
      <BookingDetails booking={booking} choice={choice} />
      {booking.status === "pending" && booking.paymentAction && <Button onPress={() => onResume(booking)}>Resume payment</Button>}
      {unsettled && <Button variant="secondary" loading={loading} onPress={() => { void checkStatus(); }}>
        {loading ? "Loading your booking…" : error ? "Try again" : "Check status"}
      </Button>}
      <Button onPress={onDone}>{failed ? "Choose another time" : "Done"}</Button>
      <Button variant="ghost" onPress={onBookings}>View my bookings</Button>
    </View>
  );
}
