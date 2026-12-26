import { View } from "react-native";
import { Alert, Badge, Button, Card, Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { getBooking, type Booking } from "../api/bookings";
import { checkingBooking, refusalMessage, type BookingAttempt, type BookingRequest } from "./booking-attempt";
import { BookingDetails, bookingIssue } from "./BookingStatus";
import { courtDate, courtTime, money, type CourtSelection } from "./court-format";
import { RouteHeading } from "./RouteHeading";
import { SandboxPayment } from "./SandboxPayment";

export const playerBookingNotice = "Court booking requires a player account.";

export function LockedBooking({ onSeePlans }: { onSeePlans: () => void }) {
  return (
    <View style={{ gap: spacing.sm }}>
      <Badge variant="accent">Grand Slam</Badge>
      <Alert variant="info" accessibilityLabel="Locked, Grand Slam priority. Grand Slam members can book this now.">Grand Slam members can book this now.</Alert>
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

export function BookingFeedback({ attempt, kind, onBack, onSeePlans }: {
  attempt: BookingAttempt; kind: BookingRequest["kind"]; onBack: () => void; onSeePlans: () => void;
}) {
  const { error, pending, retryReady } = attempt;
  const age = error?.code === "AGE_INELIGIBLE";
  const minor = error?.code === "MINOR_BOOKING_RESTRICTED";
  const backLabel = error?.code === "FORBIDDEN" ? "Back to Book" : kind === "court" ? "Back to courts"
    : kind === "lesson" ? minor ? "Browse classes" : "Back to coaches" : "Back to classes";
  if (pending) return kind === "court" ? <Alert variant="warning">{checkingBooking}</Alert> : null;
  if (retryReady) return <Alert variant="info">You can try joining again.</Alert>;
  if (!error) return null;
  return (
    <View style={{ gap: spacing.sm }}>
      {error.code === "ENTITLEMENT_REQUIRED" ? <LockedBooking onSeePlans={onSeePlans} />
        : <Alert variant="error">{refusalMessage(error, kind)}</Alert>}
      {(age || minor || error.code === "FORBIDDEN" || error.code === "ENTITLEMENT_REQUIRED") && (
        <Button variant="secondary" onPress={onBack}>{backLabel}</Button>
      )}
    </View>
  );
}

export function BookingCheckout({ token, canBookCourts, tier, selection, booking, attempt, onChange, onStatus, onSeePlans }: {
  token: string; canBookCourts: boolean; tier?: string; selection?: CourtSelection;
  booking?: Booking; attempt: BookingAttempt;
  onChange: () => void; onStatus: (booking: Booking) => void; onSeePlans: () => void;
}) {
  const loading = attempt.busy;
  const locked = attempt.error?.code === "ENTITLEMENT_REQUIRED";
  const sameCourt = selection && attempt.pending?.kind === "court" &&
    selection.club.id === attempt.pending.clubId && selection.slot.slotRef === attempt.pending.slotRef;
  const price = booking?.pricing;
  const priceChanged = price && selection && (price.currency !== selection.slot.currency || price.subtotalCents !== selection.slot.priceCents);
  if (!canBookCourts) {
    return (
      <View style={{ gap: spacing.md }}>
        <Alert variant="info">{selection || booking?.item.kind === "court" ? playerBookingNotice : "This booking is only available to player accounts."}</Alert>
        <Button variant="ghost" onPress={onChange}>Back to courts</Button>
      </View>
    );
  }

  return (
    <View style={{ gap: spacing.md }}>
      <RouteHeading>Review and pay</RouteHeading>
      {selection ? <CourtSummary selection={selection} /> : booking ? <BookingDetails booking={booking} /> : null}
      {!booking && <Button variant="ghost" disabled={loading} onPress={onChange}>Change</Button>}
      {!booking && (!attempt.pending || sameCourt) && <BookingFeedback attempt={attempt} kind="court" onBack={onChange} onSeePlans={onSeePlans} />}
      {!locked && (
        <>
          {price ? (
            <Card>
              <View style={{ gap: spacing.sm }} role="list">
                <View role="listitem"><Text>{booking?.item.kind === "lesson" ? "Lesson" : booking?.item.kind === "class" ? "Class" : "Court time"}: {money(price.subtotalCents, price.currency)}</Text></View>
                <View role="listitem"><Text>Booking fee{tier ? ` (${tier})` : ""}: {money(price.feeCents, price.currency)}</Text></View>
                <View role="listitem"><Text variant="subheading">Total: {money(price.totalCents, price.currency)}</Text></View>
              </View>
            </Card>
          ) : selection && <Text>Quoted court time: {money(selection.slot.priceCents, selection.slot.currency)}. Final pricing comes from the booking provider.</Text>}
          {(selection || booking?.item.kind === "court") && <Text>Cancellation is subject to the club’s policy.</Text>}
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
          ) : selection && (
            <>
              <Text>Continue to reserve this time and see the final price. If no payment is required, the booking may confirm immediately.</Text>
              <Button size="lg" loading={loading} disabled={!!attempt.pending && !sameCourt || attempt.error?.code === "IDEMPOTENCY_CONFLICT"}
                onPress={() => { void attempt.submit({ kind: "court", clubId: selection.club.id, slotRef: selection.slot.slotRef }); }}>
                {loading ? "Loading price…" : attempt.pending ? "Check status" : "Reserve and check price"}
              </Button>
            </>
          )}
        </>
      )}
    </View>
  );
}
