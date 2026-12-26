import { View } from "react-native";
import { Alert, Badge, Button, Card, Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { getBooking, type Booking } from "../api/bookings";
import { checkingBooking, refusalMessage, type BookingAttempt } from "./booking-attempt";
import { BookingDetails, bookingIssue } from "./BookingStatus";
import { courtDate, courtTime, money, type BookingChoice } from "./court-format";
import { RouteHeading } from "./RouteHeading";
import { SandboxPayment } from "./SandboxPayment";

export const playerBookingNotice = "Court booking requires a player account.";

export function LockedBooking({ onSeePlans }: { onSeePlans: () => void }) {
  return (
    <View style={{ gap: spacing.sm }}>
      <Badge variant="accent">Grand Slam</Badge>
      <Alert variant="info" accessibilityLabel="Locked, Grand Slam priority. Grand Slam members can book this now.">Grand Slam members can book this now.</Alert>
      <Button variant="secondary" accessibilityLabel="View membership, locked, Grand Slam priority" onPress={onSeePlans}>View membership</Button>
    </View>
  );
}

export function SelectionSummary({ choice }: { choice: BookingChoice }) {
  const time = "time" in choice ? choice.time : null;
  const duration = time ? Math.round((Date.parse(time.endsAt) - Date.parse(time.startsAt)) / 60000) : 0;
  return (
    <Card>
      <View style={{ gap: spacing.sm }}>
        <Text variant="heading">{choice.title}</Text>
        {"description" in choice && choice.description && <Text>{choice.description}</Text>}
        {time && <>
          <Text>{courtDate(time.startsAt, time.timezone)}</Text>
          <Text>{courtTime(time.startsAt, time.timezone)}–{courtTime(time.endsAt, time.timezone)} · {duration} minutes</Text>
        </>}
      </View>
    </Card>
  );
}

export function BookingCheckout({ token, canBook, tier, choice, booking, isMinor, attempt, onReserve, onChange, onBookings, onStatus, onSeePlans, onBrowseClasses }: {
  token: string; canBook: boolean; tier?: string; choice?: BookingChoice; booking?: Booking; isMinor: boolean; attempt: BookingAttempt;
  onReserve: (choice: BookingChoice) => void; onChange: () => void; onStatus: (booking: Booking) => void;
  onBookings: () => void; onSeePlans: () => void; onBrowseClasses: () => void;
}) {
  const { busy, pending, error, retryAt, retryReady } = attempt;
  const sameAttempt = !!pending && JSON.stringify(pending) === JSON.stringify(choice?.item);
  const locked = !booking && error?.code === "ENTITLEMENT_REQUIRED";
  const price = booking?.pricing;
  const quote = choice && "quote" in choice ? choice.quote : undefined;
  const kind = choice?.item.kind ?? booking?.item.kind;
  const itemLabel = kind === "court" ? "Court time" : kind === "lesson" ? "Lesson" : "Class";
  const priceChanged = price && quote && (price.currency !== quote.currency || price.subtotalCents !== quote.priceCents);

  if (kind && (!canBook || (isMinor && kind === "lesson"))) {
    return (
      <View style={{ gap: spacing.md }}>
        <Alert variant="info">{kind === "court" ? playerBookingNotice : !canBook
          ? "Booking lessons or classes requires a player account."
          : "Players under 18 can't book one-on-one lessons. Choose a class instead."}</Alert>
        <Button variant="ghost" onPress={onChange}>{kind === "court" ? "Back to courts" : "Back to Book"}</Button>
      </View>
    );
  }

  return (
    <View style={{ gap: spacing.md }}>
      <RouteHeading>Review and pay</RouteHeading>
      {choice && (!booking || kind !== "class-code") ? <SelectionSummary choice={choice} /> : booking ? <BookingDetails booking={booking} /> : null}
      {!booking && <Button variant="ghost" disabled={busy} onPress={onChange}>Change</Button>}
      {locked ? <LockedBooking onSeePlans={onSeePlans} /> : (
        <>
          {sameAttempt && <Alert variant="warning">{checkingBooking}</Alert>}
          {sameAttempt && <Button variant="secondary" onPress={onBookings}>My bookings</Button>}
          {!pending && error && kind && <Alert variant="error">{refusalMessage(error, kind)}</Alert>}
          {!pending && kind === "lesson" && error?.code === "MINOR_BOOKING_RESTRICTED" &&
            <Button variant="secondary" onPress={onBrowseClasses}>Browse classes</Button>}
          {retryReady && <Alert variant="info">You can try booking again.</Alert>}
          {price ? (
            <Card>
              <View style={{ gap: spacing.sm }} role="list">
                <View role="listitem"><Text>{itemLabel}: {money(price.subtotalCents, price.currency)}</Text></View>
                <View role="listitem"><Text>Booking fee{tier ? ` (${tier})` : ""}: {money(price.feeCents, price.currency)}</Text></View>
                <View role="listitem"><Text variant="subheading">Total: {money(price.totalCents, price.currency)}</Text></View>
              </View>
            </Card>
          ) : quote && <Text>Quoted price: {money(quote.priceCents, quote.currency)}. Final pricing comes from the booking provider.</Text>}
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
          ) : choice && (
            <>
              <Text>Continue to reserve this time and see the final price. If no payment is required, the booking may confirm immediately.</Text>
              <Button size="lg" loading={busy} disabled={!!pending && !sameAttempt || !!retryAt || error?.code === "IDEMPOTENCY_CONFLICT"}
                onPress={() => onReserve(choice)}>
                {busy ? "Loading price…" : sameAttempt ? "Check status" : kind === "class-code" ? "Join class" : "Reserve and check price"}
              </Button>
            </>
          )}
        </>
      )}
    </View>
  );
}
