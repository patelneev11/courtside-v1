"use client";

import { Badge, Button, Text } from "@courtside/ui/web";
import Link from "next/link";
import { useRef, useState } from "react";
import { api, type Booking } from "@/lib/api";
import { AuthError } from "@/lib/auth";
import { BookingStatus, bookingNames, bookingStatuses } from "./BookingJourney";
import { collect, Confirm, day, Feedback, Panel, ResourceNotice, time, useResource } from "./Phase2";

const active = (booking: Booking) => new Date(booking.endsAt).getTime() > Date.now() && !["cancelled", "failed"].includes(booking.status);

function BookingDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const detail = useResource(() => api.booking(id), id);
  const [updated, setUpdated] = useState<Booking>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const key = useRef<string | undefined>(undefined);
  const booking = updated ?? detail.data;

  async function cancel() {
    if (busy) return;
    key.current ??= crypto.randomUUID();
    setBusy(true);
    setError("");
    try {
      const response = await api.cancelBooking(id, key.current);
      setUpdated(response);
      setOpen(false);
      setMessage(response.status === "cancelled" ? "Booking cancelled." : "Cancellation is being confirmed.");
    } catch (failure) {
      if (failure instanceof AuthError && failure.code === "CANCELLATION_NOT_ALLOWED") {
        setError("The booking provider doesn’t allow this cancellation.");
      } else {
        setError("We couldn’t confirm cancellation. Check the status before trying again.");
      }
    } finally {
      setBusy(false);
    }
  }

  return <>
    <div><Button variant="secondary" onPress={onBack}>Back to bookings</Button></div>
    <ResourceNotice resource={detail} loading="Loading booking…" error="We couldn’t load this booking. Try again." />
    {booking && <>
      <Text variant="heading">{bookingNames[booking.item.kind]}</Text>
      <BookingStatus booking={booking} onChange={setUpdated} />
      {active(booking) && ["confirmed", "pending"].includes(booking.status) && <div><Button variant="secondary" onPress={() => { setError(""); setOpen(true); }}>Cancel booking</Button></div>}
    </>}
    <Feedback status={message} />
    {open && <Confirm title="Cancel this booking?" confirm="Cancel booking" busy={busy} onConfirm={cancel} onClose={() => setOpen(false)}>
      <Text>Cancellation and any refund depend on the provider’s policy.</Text>
      <Feedback error={error} />
    </Confirm>}
  </>;
}

export function Bookings({ initialId }: { initialId?: string }) {
  const [past, setPast] = useState(false);
  const [selected, setSelected] = useState(initialId);
  const result = useResource(() => collect((cursor) => api.bookings({ cursor })), selected ? null : "bookings");
  const bookings = result.data?.filter((item) => active(item) !== past).sort((a, b) => (
    (past ? -1 : 1) * a.startsAt.localeCompare(b.startsAt)
  ));
  return <>
    <div className="cs-row cs-between">
      <Text variant="display">My bookings</Text>
      <Link className="cs-link cs-action" href="/book">Book</Link>
    </div>
    {selected ? <BookingDetail key={selected} id={selected} onBack={() => {
      result.retry();
      setSelected(undefined);
      if (initialId) window.history.replaceState(null, "", "/bookings");
    }} /> : <>
      <div role="group" aria-label="Booking history" className="cs-row cs-tabs">
        <button type="button" aria-pressed={!past} onClick={() => setPast(false)}>Upcoming</button>
        <button type="button" aria-pressed={past} onClick={() => setPast(true)}>Past</button>
      </div>
      <ResourceNotice resource={result} loading="Loading bookings…" error="We couldn’t load your bookings. Try again." status={bookings && `${bookings.length} ${past ? "past" : "upcoming"} bookings`} />
      {bookings?.length === 0 && <Text>{past ? "No past bookings." : "No upcoming bookings."}</Text>}
      <div className="cs-grid">{bookings?.map((booking) => <Panel key={booking.id}>
        <div><Badge>{bookingNames[booking.item.kind]}</Badge></div>
        <Text variant="subheading">{day(booking.startsAt, booking.timezone)}</Text>
        <Text>{time(booking.startsAt, booking.timezone)} · {bookingStatuses[booking.status]}{booking.paymentState === "refunded" ? " · Refunded" : ""}</Text>
        <div><Button variant="secondary" onPress={() => setSelected(booking.id)}>View booking</Button></div>
      </Panel>)}</div>
    </>}
  </>;
}
