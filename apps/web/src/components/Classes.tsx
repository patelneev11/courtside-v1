"use client";

import { Button, Text } from "@courtside/ui/web";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { api, type Booking, type ClassSession } from "@/lib/api";
import { AuthError } from "@/lib/auth";
import { bookingRefusal, classTarget, finishAttempt, isAgeRefusal, isAmbiguous, slotLost, startAttempt, useAttempts, useBookingCooldown } from "@/lib/bookingAttempts";
import { useAccount } from "./AppShell";
import { BookingJourney, BookingStatus, Recovery, StoredBookingRecovery } from "./BookingJourney";
import { collect, day, Feedback, Locked, money, Panel, ResourceNotice, time, useResource } from "./Phase2";

export function Classes() {
  const accountId = useAccount()?.id ?? "";
  const attempts = useAttempts(accountId);
  const [existingId, setExistingId] = useState<string>();
  const blocking = attempts?.[0];
  const canTryCode = !blocking || (!blocking.bookingId && blocking.target.startsWith("invitation:"));
  const cooldown = useBookingCooldown(accountId, "class-code");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [timedRefusal, setTimedRefusal] = useState(false);
  const [ageRefused, setAgeRefused] = useState(false);
  const [locked, setLocked] = useState(false);
  const [selected, setSelected] = useState<ClassSession>();
  const [booking, setBooking] = useState<Booking>();
  const discover = useResource(() => collect((cursor) => api.classes({ cursor })), "classes");
  const own = useResource(async () => (await collect((cursor) => api.bookings({ cursor })))
    .filter((item) => item.item.kind === "class" && ["pending", "confirmed"].includes(item.status) && new Date(item.endsAt).getTime() > Date.now()), "my-classes");
  const coach = useResource(() => api.publicCoach(selected!.coachUserId), selected?.coachUserId ?? null);

  async function findClass(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalized = code.trim();
    if (!normalized || busy || existingId || !canTryCode || ageRefused || cooldown.active()) return;
    setBusy(true);
    setError("");
    setTimedRefusal(false);
    setLocked(false);
    try {
      const target = await classTarget(normalized);
      const existing = attempts?.find((item) => item.target === target);
      if (existing?.bookingId) { setExistingId(existing.bookingId); return; }
      if (blocking && !existing) {
        setError("Resolve your previous booking attempt before using a different class code.");
        return;
      }
      let key: string | undefined;
      let result: Booking;
      try {
        result = await api.joinClassByCode(normalized, () => key = startAttempt(accountId, target));
      } catch (failure) {
        const reason = failure instanceof AuthError ? failure.code : "";
        setTimedRefusal(cooldown.record(failure) === true);
        if (key && isAmbiguous(failure)) return;
        if (key && !(existing && reason === "RATE_LIMITED")) finishAttempt(accountId, key);
        if (key && slotLost(reason)) discover.retry();
        if (reason === "CLASS_CODE_NOT_FOUND") setError("That code didn’t match a class. Check it and try again.");
        else if (reason === "ENTITLEMENT_REQUIRED") setLocked(true);
        else {
          setAgeRefused(isAgeRefusal(reason));
          setError(bookingRefusal(failure, "class") ?? "We couldn’t find a class right now. Try again.");
        }
        return;
      }
      if (existing) {
        try {
          result = await api.booking(result.id);
        } catch {
          setError("We couldn’t verify this class booking. Retry the attempt or check My bookings.");
          return;
        }
      }
      if (key) finishAttempt(accountId, key, result);
      setBooking(result);
      own.retry();
    } catch {
      setError("Secure session storage is unavailable. Check My bookings before trying again.");
    } finally {
      setBusy(false);
    }
  }

  if (booking) return <>
    <BookingStatus booking={booking} onChange={setBooking} onDone={() => setBooking(undefined)} />
    {booking.status !== "confirmed" && <div className="cs-cta"><Button variant="secondary" onPress={() => setBooking(undefined)}>Back to classes</Button></div>}
  </>;
  if (selected) return <>
    <div><Link className="cs-link" href={`/coaches/${selected.coachUserId}`}>{coach.data?.displayName || "View coach profile"}</Link></div>
    <BookingJourney selection={{ ...selected, label: selected.name, input: { kind: "class", classId: selected.id } }} onBack={() => setSelected(undefined)} onSlotLost={discover.retry} />
  </>;

  return <>
    <Panel>
      <Text variant="heading">Find a class</Text>
      <form className="cs-stack" onSubmit={findClass}>
        <label className="cs-field">Class code
          <input value={code} required autoCapitalize="none" autoCorrect="off" spellCheck={false} disabled={busy}
            onChange={(event) => {
              setCode(event.target.value); setLocked(false); setExistingId(undefined);
              if (ageRefused) { setAgeRefused(false); setError(""); }
            }} />
        </label>
        <Text>Finding a class by code starts a booking. If payment is needed, you’ll review the total before paying.</Text>
        <div className="cs-cta"><Button type="submit" loading={busy} disabled={!code.trim() || locked || !!existingId || !canTryCode || ageRefused || cooldown.remaining > 0}>
          {ageRefused ? "Can’t join this class" : busy ? "Finding class" : cooldown.remaining ? `Try again in ${cooldown.remaining}s` : "Find class"}
        </Button></div>
      </form>
      <Feedback loading={busy ? "Finding class…" : undefined}
        error={timedRefusal && !cooldown.remaining ? undefined : error}
        status={timedRefusal && !cooldown.remaining ? "You can try joining a class again." : undefined} />
      {ageRefused && <div className="cs-cta"><a className="cs-link cs-action" href="#nearby-classes">Browse classes</a></div>}
      {locked && <Locked name="Class" />}
      {!busy && existingId && <Recovery bookingId={existingId} />}
      {!busy && !existingId && blocking?.target.startsWith("invitation:") && <Recovery bookingId={blocking.bookingId} otherAttempt={!canTryCode} />}
    </Panel>
    <StoredBookingRecovery attempt={blocking?.target.startsWith("invitation:") ? undefined : blocking} />
    <Text variant="heading">Your classes</Text>
    <ResourceNotice resource={own} loading="Loading your classes…" error="We couldn’t load your classes. Try again." />
    {own.data?.length === 0 && <Text>You haven’t joined a class. Enter the code from your coach.</Text>}
    {own.data?.map((item) => <Link key={item.id} className="cs-link" href={`/bookings?booking=${item.id}`}>Class · {day(item.startsAt, item.timezone)}</Link>)}
    <div id="nearby-classes"><Text variant="heading">Classes near you</Text></div>
    <ResourceNotice resource={discover} loading="Loading classes…" error="We couldn’t load classes. Try again." />
    {discover.data?.length === 0 && <Text>No classes are listed yet.</Text>}
    <div className="cs-grid">{discover.data?.map((item) => <Panel key={item.id}>
      <Text variant="subheading">{item.name}</Text>
      <Text>{day(item.startsAt, item.timezone)} · {time(item.startsAt, item.timezone)}</Text>
      <Text>{money(item.priceCents, item.currency)}</Text>
      <div className="cs-cta"><Button variant="secondary" onPress={() => setSelected(item)}>View class</Button></div>
    </Panel>)}</div>
  </>;
}
