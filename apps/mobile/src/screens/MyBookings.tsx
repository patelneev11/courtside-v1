import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { Alert, Button, Modal, Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { ApiError } from "../api/auth";
import { cancelBooking, getBooking, listBookings, type Booking, type Page } from "../api/bookings";
import { bookingKey } from "./booking-attempt";
import { BookingDetails } from "./BookingStatus";
import { Choices } from "./ProfileForm";
import { RouteHeading } from "./RouteHeading";
import { useStatusAnnouncement } from "./status-announcement";

const segments = [["upcoming", "Upcoming"], ["past", "Past"]] as const;
const upcoming = (item: Booking) => Date.parse(item.endsAt) > Date.now() &&
  (item.status === "confirmed" || item.status === "pending" || item.status === "cancellation_pending");

export function MyBookings({ token, onBack, onResume, onUpdate }: {
  token: string; onBack: () => void; onResume: (booking: Booking) => void; onUpdate: (booking: Booking) => void;
}) {
  const [page, setPage] = useState<Page<Booking>>();
  const [attempt, setAttempt] = useState(0);
  const [segment, setSegment] = useState<(typeof segments)[number][0]>("upcoming");
  const [selected, setSelected] = useState<Booking>();
  const [dialog, setDialog] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [error, setError] = useState<string>();
  const [success, setSuccess] = useState<string>();
  const [uncertain, setUncertain] = useState(false);
  const key = useRef<string>(null);
  const current = selected?.id;

  useEffect(() => {
    let active = true;
    listBookings(token).then((result) => { if (active) setPage(result); }, () => { if (active) setLoadError(true); });
    return () => { active = false; };
  }, [token, attempt]);

  function updateBooking(booking: Booking) {
    onUpdate(booking);
    setSelected(booking);
    setPage((old) => old ? { ...old, items: old.items.map((item) => item.id === booking.id ? booking : item) } : old);
  }

  async function openBooking(item: Booking) {
    setBusy(true);
    setError(undefined);
    setSuccess(undefined);
    if (current !== item.id) key.current = null;
    try {
      updateBooking(await getBooking(token, item.id));
      setUncertain(false);
    } catch {
      setError("We couldn't load this booking. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    if (!selected || busy || uncertain || selected.status === "cancellation_pending") return;
    key.current ??= bookingKey();
    setBusy(true);
    setError(undefined);
    try {
      const result = await cancelBooking(token, selected.id, key.current);
      updateBooking(result);
      setUncertain(false);
      setDialog(false);
      if (result.status === "cancelled") {
        setSuccess(result.paymentState === "refunded" ? "Booking cancelled. Payment refunded." : "Booking cancelled.");
      } else if (result.status === "cancellation_pending") {
        setSuccess("Cancellation is being confirmed.");
      } else {
        setError("We couldn't cancel. Your booking is unchanged.");
      }
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "CANCELLATION_NOT_ALLOWED") {
        setError("This booking cannot be cancelled.");
      } else if (cause instanceof ApiError && (cause.status >= 500 || ["NETWORK_ERROR", "REQUEST_TIMEOUT", "IDEMPOTENCY_IN_PROGRESS", "IDEMPOTENCY_CONFLICT"].includes(cause.code))) {
        setUncertain(true);
        setDialog(false);
      } else {
        setError("We couldn't cancel. Your booking is unchanged.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function more() {
    if (busy || !page?.nextCursor) return;
    setBusy(true);
    setError(undefined);
    try {
      const next = await listBookings(token, { cursor: page.nextCursor });
      setPage({ items: [...page.items, ...next.items], nextCursor: next.nextCursor });
    } catch {
      setError("We couldn't load more bookings. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const items = page?.items.filter((item) => upcoming(item) === (segment === "upcoming"));
  useStatusAnnouncement(uncertain ? "Cancellation is being confirmed." : undefined);
  return (
    <View style={{ gap: spacing.md }}>
      <RouteHeading key={current ?? "list"}>{selected ? "Booking details" : "My bookings"}</RouteHeading>
      {success && <Alert variant="success">{success}</Alert>}
      {uncertain && <View accessibilityLiveRegion="polite"><Text>Cancellation is being confirmed.</Text></View>}
      {error && !dialog && <Alert variant="error">{error}</Alert>}
      {selected ? (
        <>
          <BookingDetails booking={selected} />
          {!uncertain && selected.status === "pending" && selected.paymentAction && <Button onPress={() => onResume(selected)}>Resume payment</Button>}
          {(uncertain || selected.status === "pending" || selected.status === "cancellation_pending") && (
            <Button variant="secondary" loading={busy} onPress={() => { void openBooking(selected); }}>Check status</Button>
          )}
          {!uncertain && (selected.status === "pending" || selected.status === "confirmed") && Date.parse(selected.startsAt) > Date.now() && (
            <Button variant="secondary" disabled={busy} onPress={() => { setDialog(true); setError(undefined); }}>Cancel booking</Button>
          )}
          <Button variant="ghost" disabled={busy} onPress={() => { setSelected(undefined); setError(undefined); setSuccess(undefined); setUncertain(false); }}>Back to my bookings</Button>
          <Modal open={dialog} title="Cancel this booking?" closeLabel="Close cancellation confirmation" onClose={() => { if (!busy) setDialog(false); }}>
            {error && <Alert variant="error">{error}</Alert>}
            <Button loading={busy} onPress={() => { void cancel(); }}>{busy ? "Cancelling" : "Cancel booking"}</Button>
            <Button variant="ghost" disabled={busy} onPress={() => { setDialog(false); setError(undefined); }}>Keep booking</Button>
          </Modal>
        </>
      ) : (
        <>
          <Choices label="Booking history" choices={segments} value={segment} onChange={setSegment} />
          {loadError ? <>
            <Alert variant="error">We couldn't load your bookings. Try again.</Alert>
            <Button variant="secondary" onPress={() => { setLoadError(false); setAttempt((value) => value + 1); }}>Retry bookings</Button>
          </> : !items ? <Text>Loading bookings…</Text> : (
            <>
              {!items.length && <Text>{segment === "upcoming" ? "No upcoming bookings." : "No past bookings."}</Text>}
              {items.map((item) => (
                <View key={item.id} style={{ gap: spacing.xs }}>
                  <BookingDetails booking={item} />
                  <Button variant="secondary" disabled={busy}
                    accessibilityLabel={`View details for booking ${item.id}`} onPress={() => { void openBooking(item); }}>View details</Button>
                </View>
              ))}
              {page?.nextCursor && <Button variant="secondary" loading={busy} onPress={() => { void more(); }}>More bookings</Button>}
            </>
          )}
          <Button variant="ghost" disabled={busy} onPress={onBack}>{segment === "upcoming" && items?.length === 0 ? "Find a court" : "Back to Book"}</Button>
        </>
      )}
    </View>
  );
}
