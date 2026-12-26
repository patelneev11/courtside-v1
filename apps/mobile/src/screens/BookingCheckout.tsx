import { useRef, useState } from "react";
import { View } from "react-native";
import { Alert, Badge, Button, Card, Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { ApiError } from "../api/auth";
import { createBooking, getBooking, type Booking } from "../api/bookings";
import { BookingDetails, bookingIssue } from "./BookingStatus";
import { courtDate, courtTime, money, type CourtSelection } from "./court-format";
import { RouteHeading } from "./RouteHeading";
import { SandboxPayment } from "./SandboxPayment";

export const bookingKey = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
export const playerBookingNotice = "Court booking requires a player account.";

export function LockedBooking({ onSeePlans }: { onSeePlans: () => void }) {
  return (
    <View accessibilityLabel="Locked, Grand Slam priority" style={{ gap: spacing.sm }}>
      <Badge variant="accent">Grand Slam</Badge>
      <Text>Grand Slam members can book this now.</Text>
      <Button variant="secondary" accessibilityLabel="See plans, locked, Grand Slam priority" onPress={onSeePlans}>See plans</Button>
    </View>
  );
}

export function CourtSummary({ selection }: { selection: CourtSelection }) {
  const { club, slot } = selection;
  const duration = Math.round((Date.parse(slot.endsAt) - Date.parse(slot.startsAt)) / 60000);
  return (
    <Card>
      <View style={{ gap: spacing.sm }}>
        <Text variant="heading">{club.name}</Text>
        <Text>{club.city}, {club.state}</Text>
        <Text>{slot.courtName}</Text>
        <Text>{courtDate(slot.startsAt, slot.timezone)}</Text>
        <Text>{courtTime(slot.startsAt, slot.timezone)}–{courtTime(slot.endsAt, slot.timezone)} · {duration} minutes</Text>
      </View>
    </Card>
  );
}

function reserveError(error: unknown) {
  if (error instanceof ApiError) {
    if (error.code === "BOOKING_CONFLICT" || error.code === "BOOKING_UNAVAILABLE") return "That time was just booked. Choose another.";
    if (error.code === "EXTERNAL_BOOKING_REQUIRED") return "This club takes bookings on its own site.";
    if (error.code === "MINOR_BOOKING_RESTRICTED" || error.code === "AGE_INELIGIBLE") return "This booking isn't available for your account.";
  }
  return "We couldn't reserve this time. Try again.";
}

export function BookingCheckout({ token, canBookCourts, tier, selection, initial, onChange, onStatus, onSeePlans }: {
  token: string; canBookCourts: boolean; tier?: string; selection?: CourtSelection; initial?: Booking;
  onChange: () => void; onStatus: (booking: Booking) => void; onSeePlans: () => void;
}) {
  const key = useRef<string>(null);
  const [booking, setBooking] = useState(initial);
  const [loading, setLoading] = useState(false);
  const [locked, setLocked] = useState(false);
  const [error, setError] = useState<string>();
  const price = booking?.pricing;
  const priceChanged = price && selection && (price.currency !== selection.slot.currency || price.subtotalCents !== selection.slot.priceCents);

  async function reserve() {
    if (!canBookCourts || !selection || loading) return;
    key.current ??= bookingKey();
    setLoading(true);
    setError(undefined);
    try {
      const result = await createBooking(token, { kind: "court", clubId: selection.club.id, slotRef: selection.slot.slotRef }, key.current);
      if (result.status !== "pending" || !result.paymentAction) {
        onStatus(result);
      } else {
        setBooking(result);
      }
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "ENTITLEMENT_REQUIRED") setLocked(true);
      else setError(reserveError(cause));
    } finally {
      setLoading(false);
    }
  }

  if (!canBookCourts && (selection || initial?.item.kind === "court")) {
    return (
      <View style={{ gap: spacing.md }}>
        <Alert variant="info">{playerBookingNotice}</Alert>
        <Button variant="ghost" onPress={onChange}>Back to courts</Button>
      </View>
    );
  }

  return (
    <View style={{ gap: spacing.md }}>
      <RouteHeading>Review and pay</RouteHeading>
      {selection ? <CourtSummary selection={selection} /> : booking ? <BookingDetails booking={booking} /> : null}
      {!booking && <Button variant="ghost" disabled={loading} onPress={onChange}>Change</Button>}
      {locked ? <LockedBooking onSeePlans={onSeePlans} /> : (
        <>
          {error && <Alert variant="error">{error}</Alert>}
          {price ? (
            <Card>
              <View style={{ gap: spacing.sm }} role="list">
                <View role="listitem"><Text>Court time: {money(price.subtotalCents, price.currency)}</Text></View>
                <View role="listitem"><Text>Booking fee{tier ? ` (${tier})` : ""}: {money(price.feeCents, price.currency)}</Text></View>
                <View role="listitem"><Text variant="subheading">Total: {money(price.totalCents, price.currency)}</Text></View>
              </View>
            </Card>
          ) : selection && <Text>Quoted court time: {money(selection.slot.priceCents, selection.slot.currency)}. Final pricing comes from the booking provider.</Text>}
          <Text>Cancellation is subject to the club’s policy.</Text>
          {priceChanged && <Alert variant="warning">The price changed to {money(price.totalCents, price.currency)}. Review and pay again.</Alert>}
          {booking && bookingIssue(booking) && <Alert variant="error">{bookingIssue(booking)}</Alert>}
          {booking?.paymentAction && price ? (
            <>
              <SandboxPayment clientSecret={booking.paymentAction.clientSecret} total={money(price.totalCents, price.currency)}
                onComplete={async () => {
                  const latest = await getBooking(token, booking.id).catch(() => booking);
                  onStatus({ ...latest, paymentAction: null });
                }} />
              <Button variant="ghost" onPress={() => onStatus(booking)}>Check booking status</Button>
            </>
          ) : (
            <>
              <Text>Continue to reserve this time and see the final price. If no payment is required, the booking may confirm immediately.</Text>
              <Button size="lg" loading={loading} onPress={() => { void reserve(); }}>{loading ? "Loading price…" : "Reserve and check price"}</Button>
            </>
          )}
        </>
      )}
    </View>
  );
}
