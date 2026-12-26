"use client";

import { Badge, Button, Text } from "@courtside/ui/web";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, type Booking } from "@/lib/api";
import { AuthError } from "@/lib/auth";
import { bookingRefusal, canConfirmInvitation, isAmbiguous, isWriteLocked, reconcileAttempts, setWriteLock, useAttempts, useWriteLock } from "@/lib/bookingAttempts";
import { useAccount } from "./AppShell";
import { BookingStatus, bookingNames, bookingStatuses } from "./BookingJourney";
import { collect, Confirm, day, Feedback, Panel, ResourceNotice, time, useResource } from "./Phase2";

const active = (booking: Booking) => new Date(booking.endsAt).getTime() > Date.now() && !["cancelled", "failed"].includes(booking.status);
const canCancel = (booking: Booking, supported?: boolean) =>
  supported === true && active(booking) && (booking.status === "confirmed" || booking.status === "pending");

function BookingDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const accountId = useAccount()?.id ?? "";
  const attempts = useAttempts(accountId);
  const invitationAttempts = attempts?.filter((attempt) => !attempt.bookingId && attempt.target.startsWith("invitation:"));
  const detail = useResource(() => api.booking(id), id);
  const [updated, setUpdated] = useState<Booking>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const booking = updated ?? detail.data;
  const clubId = booking?.item.kind === "court" ? booking.item.clubId : null;
  const capability = useResource(async () => {
    const clubs = await collect((cursor) => api.clubs({ cursor }));
    return clubs.some((club) => club.id === clubId && club.bookingMode === "integrated" && club.capabilities.supportsCancel);
  }, clubId);
  const lockKey = `courtside:cancellation:${id}`;
  const attemptKey = `${lockKey}:attempt`;
  const locked = useWriteLock(lockKey);
  const [checking, setChecking] = useState(false);

  async function cancel() {
    if (busy || !booking || !canCancel(booking, capability.data) || isWriteLocked(lockKey)) return;
    let key: string;
    try {
      key = sessionStorage.getItem(attemptKey) ?? crypto.randomUUID();
      sessionStorage.setItem(attemptKey, key);
      setWriteLock(lockKey, true);
    }
    catch { setError("Couldn’t start cancellation. No request was submitted."); return; }
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await api.cancelBooking(id, key);
      if (response.status === "cancelled") {
        sessionStorage.removeItem(attemptKey);
        setWriteLock(lockKey, false);
      }
      setUpdated(response);
      setOpen(false);
      setMessage(response.status === "cancelled" ? "Booking cancelled." : "Cancellation is being confirmed.");
    } catch (failure) {
      if (isAmbiguous(failure)) return;
      sessionStorage.removeItem(attemptKey);
      setWriteLock(lockKey, false);
      if (failure instanceof AuthError && failure.code === "CANCELLATION_NOT_ALLOWED") {
        setError("The booking provider doesn’t allow this cancellation.");
      } else {
        setError(bookingRefusal(failure) ?? "We couldn’t cancel this booking. Try again.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function checkCancellation() {
    setChecking(true);
    setError("");
    try {
      const next = await api.booking(id);
      setUpdated(next);
      if (next.status === "cancelled" || next.status === "failed") {
        sessionStorage.removeItem(attemptKey);
        setWriteLock(lockKey, false);
        setOpen(false);
        setMessage(next.status === "cancelled" ? "Booking cancelled." : "");
      } else if (canCancel(next, capability.data)) {
        setWriteLock(lockKey, false);
        setMessage("This booking is still active. You can try cancelling it again.");
      }
    } catch {
      setError("We couldn’t check your booking status. Try again.");
    } finally {
      setChecking(false);
    }
  }

  return <>
    <div className="cs-cta"><Button variant="secondary" onPress={onBack}>Back to bookings</Button></div>
    <ResourceNotice resource={detail} loading="Loading booking…" error="We couldn’t load this booking. Try again." />
    {booking && <>
      <Text variant="heading">{bookingNames[booking.item.kind]}</Text>
      <BookingStatus booking={booking} onChange={setUpdated} />
      {invitationAttempts?.length === 1 && canConfirmInvitation(invitationAttempts[0], booking) && <Panel>
        <Text>If this is the class you tried to join by code, confirm it here to clear that attempt.</Text>
        <div className="cs-cta"><Button variant="secondary" onPress={() => reconcileAttempts(accountId, [booking], booking.id)}>This is the class I tried to join</Button></div>
      </Panel>}
      {canCancel(booking, capability.data) && (!locked || open) && <div className="cs-cta"><Button variant="secondary" disabled={locked} onPress={() => { setError(""); setOpen(true); }}>Cancel booking</Button></div>}
      {!open && locked && ["confirmed", "pending", "cancellation_pending"].includes(booking.status) && <>
        <Feedback status="Cancellation is being confirmed." error={error} />
        <div className="cs-cta"><Button variant="secondary" loading={checking} onPress={checkCancellation}>Check cancellation status</Button></div>
      </>}
    </>}
    {!open && <Feedback status={locked ? undefined : message} />}
    {open && <Confirm title="Cancel this booking?" confirm="Cancel booking" busy={busy} locked={locked} onConfirm={cancel} onClose={() => setOpen(false)}>
      <Text>Cancellation and any refund depend on the provider’s policy.</Text>
      <Feedback status={locked ? (busy ? undefined : "Cancellation is being confirmed.") : message} error={error} />
      {locked && !busy && <div className="cs-row cs-cta">
        <Button variant="secondary" loading={checking} onPress={checkCancellation}>Check cancellation status</Button>
        <Button variant="ghost" disabled={checking} onPress={() => setOpen(false)}>Close dialog</Button>
      </div>}
    </Confirm>}
  </>;
}

export function Bookings({ initialId }: { initialId?: string }) {
  const accountId = useAccount()?.id ?? "";
  const [past, setPast] = useState(false);
  const [selected, setSelected] = useState(initialId);
  const result = useResource(() => collect((cursor) => api.bookings({ cursor })), selected ? null : "bookings");
  useEffect(() => {
    if (result.data) reconcileAttempts(accountId, result.data);
  }, [accountId, result.data]);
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
        <div className="cs-cta"><Button variant="secondary" onPress={() => setSelected(booking.id)}>View booking</Button></div>
      </Panel>)}</div>
    </>}
  </>;
}
