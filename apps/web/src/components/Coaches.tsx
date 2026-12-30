"use client";

import { Badge, Button, Input, Text } from "@courtside/ui/web";
import Link from "next/link";
import { useState } from "react";
import { api, type CoachSlot, type PublicCoach } from "@/lib/api";
import { AuthError } from "@/lib/auth";
import { useAttempts } from "@/lib/bookingAttempts";
import { useAccount } from "./AppShell";
import { BookingJourney, StoredBookingRecovery } from "./BookingJourney";
import { collect, day, futureWindow, money, Panel, ResourceNotice, time, useResource } from "./Phase2";
import { ProductHeader } from "./ProductHeader";

const nameOf = (coach: PublicCoach) => coach.displayName || "Tennis coach";
const cityOf = (coach: PublicCoach) => [coach.homeCity, coach.homeState].filter(Boolean).join(", ");

function Certifications({ certifications }: { certifications: string[] }) {
  return certifications.length ? <div className="cs-row">{certifications.map((item, index) => <Badge key={`${item}-${index}`}>{item}</Badge>)}</div> : null;
}

type CoachFilters = { city: string; state: string };

export function CoachDirectory({ city = "", state = "", standalone = false }: { city?: string; state?: string; standalone?: boolean }) {
  const blocking = useAttempts(useAccount()?.id ?? "")?.[0];
  const [location, setLocation] = useState({ city, state });
  const [filter, setFilter] = useState(location);
  const result = useResource(() => collect((cursor) => api.coaches({ ...filter, cursor })), JSON.stringify(filter));
  const coaches = result.data;
  return <>
    <Text variant={standalone ? "display" : "heading"}>Coach directory</Text>
    <StoredBookingRecovery attempt={blocking} />
    <Panel>
      <form className="cs-stack" onSubmit={(event) => { event.preventDefault(); setFilter({ city: location.city.trim(), state: location.state.trim() }); result.retry(); }}>
        <div className="cs-grid">
          <Input label="City" value={location.city} onChangeText={(city) => setLocation({ ...location, city })} />
          <Input label="State" value={location.state} onChangeText={(state) => setLocation({ ...location, state })} />
        </div>
        <div className="cs-cta"><Button type="submit">Search coaches</Button></div>
      </form>
    </Panel>
    <ResourceNotice resource={result} loading="Loading coaches…" error="We couldn’t load coaches. Try again."
      status={coaches && `${coaches.length} ${coaches.length === 1 ? "coach" : "coaches"} found`} />
    {coaches?.length === 0 && <Text>No coaches nearby yet. Try another city.</Text>}
    <ul className="cs-grid cs-list">
      {coaches?.map((coach) => {
        const name = nameOf(coach);
        const city = cityOf(coach);
        const rate = coach.hourlyRateCents === null ? undefined : money(coach.hourlyRateCents);
        return <li key={coach.userId}><Link className="cs-card-link" href={`/coaches/${encodeURIComponent(coach.userId)}?${new URLSearchParams(filter)}`}>
          <Panel>
            <div className="cs-row"><span className="cs-avatar" aria-hidden="true">{name.split(/\s+/).slice(0, 2).map((part) => [...part][0]).join("").toUpperCase()}</span><Text variant={standalone ? "heading" : "subheading"}>{name}</Text></div>
            {city && <Text>{city}</Text>}
            {rate && <Text>From {rate}/hr</Text>}
            <Certifications certifications={coach.certifications} />
          </Panel>
        </Link></li>;
      })}
    </ul>
  </>;
}

export function CoachDetails({ id, filters }: { id: string; filters?: CoachFilters }) {
  const blocking = useAttempts(useAccount()?.id ?? "")?.[0];
  const backHref = `/book?${new URLSearchParams({ tab: "coaches", ...filters })}`;
  const coach = useResource(() => api.publicCoach(id), id);
  const availability = useResource(async () => {
    const window = futureWindow();
    const first = await api.coachAvailability(id, window);
    const remaining = first.nextCursor ? await collect((cursor) => api.coachAvailability(id, { ...window, cursor: cursor ?? first.nextCursor! })) : [];
    return { timezone: first.timezone, slots: [...first.items, ...remaining] };
  }, coach.data ? id : null);
  const [slot, setSlot] = useState<CoachSlot>();
  const [review, setReview] = useState(false);
  const timezone = availability.data?.timezone;
  const removed = coach.error instanceof AuthError && coach.error.code === "COACH_NOT_FOUND";
  if (!coach.data) return <>
    <ProductHeader title="Coach profile" kicker="Coaching and availability" />
    <StoredBookingRecovery attempt={blocking} />
    <ResourceNotice resource={coach} loading="Loading profile…" error={removed ? "This coach is no longer available." : "We couldn’t load this coach. Try again."} />
    <Link className="cs-link" href={backHref}>Back to coaches</Link>
  </>;
  const groups = new Map<string, CoachSlot[]>();
  for (const item of availability.data?.slots ?? []) {
    const date = day(item.startsAt, timezone);
    groups.set(date, [...(groups.get(date) ?? []), item]);
  }
  return <>
    <ProductHeader title={nameOf(coach.data)} kicker="Coaching and availability" />
    {!review && <StoredBookingRecovery attempt={blocking} />}
    {review && slot ? <BookingJourney selection={{
      ...slot, timezone, label: `Lesson with ${nameOf(coach.data)}`, place: cityOf(coach.data),
      input: { kind: "lesson", coachUserId: id, startsAt: slot.startsAt, endsAt: slot.endsAt, slotRef: slot.slotRef },
    }} onBack={() => { setReview(false); setSlot(undefined); }} onSlotLost={availability.retry} coachesHref={backHref} /> : <div className="cs-stack cs-detail-layout">
      <div className="cs-stack">
        <Panel>
          {cityOf(coach.data) && <Text>{cityOf(coach.data)}</Text>}
          {coach.data.hourlyRateCents !== null && <Text>{money(coach.data.hourlyRateCents)}/hr</Text>}
          <Certifications certifications={coach.data.certifications} />
          {coach.data.playingBackground && <><Text variant="heading">Playing background</Text><Text>{coach.data.playingBackground}</Text></>}
          {coach.data.bio && <><Text variant="heading">About</Text><Text>{coach.data.bio}</Text></>}
          <Text variant="heading">Reviews</Text><Text>Reviews aren’t available here yet.</Text>
        </Panel>
        <Link className="cs-link" href={backHref}>Back to coaches</Link>
      </div>
      <Panel>
        <Text variant="heading">Available lesson times</Text>
        <ResourceNotice resource={availability} loading="Loading lesson times…" error="We couldn’t load lesson times. Try again." />
        {availability.data?.slots.length === 0 && <Text>No lesson times open. Check back later.</Text>}
        {[...groups].map(([date, slots]) => <div className="cs-stack" key={date}>
          <Text variant="subheading">{date}</Text>
          <div className="cs-row cs-tabs">{slots.map((item) => <button type="button" key={item.slotRef} aria-pressed={slot?.slotRef === item.slotRef}
            aria-label={`${time(item.startsAt, timezone)}, ${date}, ${item.durationMinutes} minutes`}
            onClick={() => setSlot(item)}>{time(item.startsAt, timezone)}</button>)}</div>
        </div>)}
        <div className="cs-cta"><Button disabled={!slot} onPress={() => setReview(true)}>Book lesson</Button></div>
      </Panel>
    </div>}
  </>;
}
