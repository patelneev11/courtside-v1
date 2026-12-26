"use client";

import { Button, Text } from "@courtside/ui/web";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { api, type Booking, type ClassSession } from "@/lib/api";
import { AuthError } from "@/lib/auth";
import { bookingRefusal, classTarget, finishAttempt, isAmbiguous, startAttempt, useAttempts } from "@/lib/bookingAttempts";
import { useAccount } from "./AppShell";
import { BookingJourney, BookingStatus, Recovery } from "./BookingJourney";
import { collect, day, Feedback, Locked, money, Panel, ResourceNotice, time, useResource } from "./Phase2";

export function Classes() {
  const accountId = useAccount()?.id ?? "";
  const attempts = useAttempts(accountId);
  const [existingId, setExistingId] = useState<string>();
  const ambiguous = attempts?.some((attempt) => !attempt.bookingId);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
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
    if (!normalized || busy || ambiguous || existingId) return;
    setBusy(true);
    setError("");
    setLocked(false);
    try {
      const target = await classTarget(normalized);
      const existing = attempts?.find((item) => item.target === target);
      if (existing?.bookingId) { setExistingId(existing.bookingId); return; }
      const key = startAttempt(accountId, target);
      if (!key) return;
      let result: Booking;
      try {
        result = await api.joinClassByCode(normalized, key);
      } catch (failure) {
        if (isAmbiguous(failure)) return;
        finishAttempt(accountId, key);
        const reason = failure instanceof AuthError ? failure.code : "";
        if (reason === "CLASS_CODE_NOT_FOUND") setError("That code didn’t match a class. Check it and try again.");
        else if (reason === "ENTITLEMENT_REQUIRED") setLocked(true);
        else setError(bookingRefusal(failure, true) ?? "We couldn’t find a class right now. Try again.");
        return;
      }
      finishAttempt(accountId, key, result);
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
    <BookingJourney selection={{ ...selected, label: selected.name, input: { kind: "class", classId: selected.id } }} onBack={() => setSelected(undefined)} />
  </>;

  return <>
    <Panel>
      <Text variant="heading">Find a class</Text>
      <form className="cs-stack" onSubmit={findClass}>
        <label className="cs-field">Class code
          <input value={code} required autoCapitalize="none" autoCorrect="off" spellCheck={false} disabled={busy}
            onChange={(event) => { setCode(event.target.value); setLocked(false); setExistingId(undefined); }} />
        </label>
        <Text>Finding a class by code starts a booking. If payment is needed, you’ll review the total before paying.</Text>
        <div className="cs-cta"><Button type="submit" loading={busy} disabled={!code.trim() || locked || !!ambiguous || !!existingId}>{busy ? "Finding class" : "Find class"}</Button></div>
      </form>
      <Feedback loading={busy ? "Finding class…" : undefined} error={error} />
      {locked && <Locked name="Class" />}
      {!busy && (ambiguous || existingId) && <Recovery bookingId={ambiguous ? undefined : existingId} />}
    </Panel>
    <Text variant="heading">Your classes</Text>
    <ResourceNotice resource={own} loading="Loading your classes…" error="We couldn’t load your classes. Try again." />
    {own.data?.length === 0 && <Text>You haven’t joined a class. Enter the code from your coach.</Text>}
    {own.data?.map((item) => <Link key={item.id} className="cs-link" href={`/bookings?booking=${item.id}`}>Class · {day(item.startsAt, item.timezone)}</Link>)}
    <Text variant="heading">Classes near you</Text>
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
