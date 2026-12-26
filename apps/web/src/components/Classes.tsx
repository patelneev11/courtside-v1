"use client";

import { Button, Text } from "@courtside/ui/web";
import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";
import { api, type Booking, type ClassSession } from "@/lib/api";
import { AuthError } from "@/lib/auth";
import { BookingJourney, BookingStatus } from "./BookingJourney";
import { collect, day, Feedback, Locked, money, Panel, ResourceNotice, time, useResource } from "./Phase2";

export function Classes() {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [locked, setLocked] = useState(false);
  const [selected, setSelected] = useState<ClassSession>();
  const [booking, setBooking] = useState<Booking>();
  const attempt = useRef<{ code: string; key: string } | undefined>(undefined);
  const discover = useResource(() => collect((cursor) => api.classes({ cursor })), "classes");
  const own = useResource(async () => (await collect((cursor) => api.bookings({ cursor })))
    .filter((item) => item.item.kind === "class" && ["pending", "confirmed"].includes(item.status) && new Date(item.endsAt).getTime() > Date.now()), "my-classes");
  const coach = useResource(() => api.publicCoach(selected!.coachUserId), selected?.coachUserId ?? null);

  async function findClass(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalized = code.trim();
    if (!normalized || busy) return;
    if (attempt.current?.code !== normalized) attempt.current = { code: normalized, key: crypto.randomUUID() };
    setBusy(true);
    setError("");
    setLocked(false);
    try {
      const result = await api.joinClassByCode(normalized, attempt.current.key);
      attempt.current = undefined;
      setBooking(result);
      own.retry();
    } catch (failure) {
      const reason = failure instanceof AuthError ? failure.code : "";
      if (reason === "CLASS_CODE_NOT_FOUND") setError("That code didn’t match a class. Check it and try again.");
      else if (reason === "ENTITLEMENT_REQUIRED") setLocked(true);
      else if (reason === "AGE_INELIGIBLE" || reason === "MINOR_BOOKING_RESTRICTED") setError("This account is not eligible to join this class.");
      else setError("We couldn’t find a class right now. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (booking) return <>
    <BookingStatus booking={booking} onChange={setBooking} />
    <div><Button variant="secondary" onPress={() => setBooking(undefined)}>Back to classes</Button></div>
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
            onChange={(event) => { setCode(event.target.value); setLocked(false); }} />
        </label>
        <Text>Finding a class by code starts a booking. If payment is needed, you’ll review the total before paying.</Text>
        <div><Button type="submit" loading={busy} disabled={!code.trim() || locked}>{busy ? "Finding class" : "Find class"}</Button></div>
      </form>
      <Feedback loading={busy ? "Finding class…" : undefined} error={error} />
      {locked && <Locked name="Class" />}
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
      <div><Button variant="secondary" onPress={() => setSelected(item)}>View class</Button></div>
    </Panel>)}</div>
  </>;
}
