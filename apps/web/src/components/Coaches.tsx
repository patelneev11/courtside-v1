"use client";

import { Badge, Button, Input, Text } from "@courtside/ui/web";
import Link from "next/link";
import { useState } from "react";
import { api, type CoachSlot, type PublicCoach } from "@/lib/api";
import { AuthError } from "@/lib/auth";
import { BookingJourney } from "./BookingJourney";
import { collect, day, futureWindow, money, Panel, ResourceNotice, SelectField, time, useResource } from "./Phase2";

const nameOf = (coach: PublicCoach) => coach.displayName || "Tennis coach";
const cityOf = (coach: PublicCoach) => [coach.homeCity, coach.homeState].filter(Boolean).join(", ");

function Certifications({ certifications }: { certifications: string[] }) {
  return certifications.length ? <div className="cs-row">{certifications.map((item, index) => <Badge key={`${item}-${index}`}>{item}</Badge>)}</div> : null;
}

export function CoachDirectory({ city = "", state, standalone = false }: { city?: string; state?: string; standalone?: boolean }) {
  const [location, setLocation] = useState(city);
  const [filter, setFilter] = useState(city);
  const [price, setPrice] = useState("any");
  const result = useResource(() => collect((cursor) => api.coaches({ city: filter, state: filter === city ? state : undefined, cursor })), `coaches:${filter}`);
  const coaches = result.data?.filter((coach) => price === "any" || (coach.hourlyRateCents !== null &&
    (price === "75+" ? coach.hourlyRateCents >= 7500 : coach.hourlyRateCents < 7500)));
  return <>
    <Text variant={standalone ? "display" : "heading"}>Coach directory</Text>
    <Panel>
      <form className="cs-stack" onSubmit={(event) => { event.preventDefault(); setFilter(location.trim()); }}>
        <div className="cs-grid">
          <Input label="Location" value={location} onChangeText={setLocation} placeholder="City" />
          <SelectField label="Price range" value={price} onChange={setPrice} options={[["any", "Any rate"], ["under", "Under $75/hour"], ["75+", "$75/hour or more"]]} />
        </div>
        <div><Button type="submit">Search coaches</Button></div>
      </form>
    </Panel>
    <ResourceNotice resource={result} loading="Loading coaches…" error="We couldn’t load coaches. Try again." status={coaches && `${coaches.length} coaches found`} />
    {coaches?.length === 0 && <Text>No coaches nearby yet. Try another city.</Text>}
    <ul className="cs-grid cs-list">
      {coaches?.map((coach) => {
        const name = nameOf(coach);
        const city = cityOf(coach);
        const rate = coach.hourlyRateCents === null ? undefined : money(coach.hourlyRateCents);
        return <li key={coach.userId}><Link className="cs-card-link" href={`/coaches/${coach.userId}`} aria-label={[name, city, rate && `from ${rate} per hour`].filter(Boolean).join(", ")}>
          <Panel>
            <div className="cs-row"><span className="cs-avatar" aria-hidden="true">{name.split(/\s+/).slice(0, 2).map((part) => [...part][0]).join("").toUpperCase()}</span><Text variant="subheading">{name}</Text></div>
            {city && <Text>{city}</Text>}
            {rate && <Text>From {rate}/hr</Text>}
            <Certifications certifications={coach.certifications} />
          </Panel>
        </Link></li>;
      })}
    </ul>
  </>;
}

export function CoachDetails({ id }: { id: string }) {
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
    <Text variant="display">Coach profile</Text>
    <ResourceNotice resource={coach} loading="Loading profile…" error={removed ? "This coach is no longer available." : "We couldn’t load this coach. Try again."} />
    <Link className="cs-link" href="/coaches">Back to coaches</Link>
  </>;
  const groups = new Map<string, CoachSlot[]>();
  for (const item of availability.data?.slots ?? []) {
    const date = day(item.startsAt, timezone);
    groups.set(date, [...(groups.get(date) ?? []), item]);
  }
  return <>
    <Text variant="display">{nameOf(coach.data)}</Text>
    {review && slot ? <BookingJourney selection={{
      ...slot, timezone, label: `Lesson with ${nameOf(coach.data)}`, place: cityOf(coach.data),
      input: { kind: "lesson", coachUserId: id, startsAt: slot.startsAt, endsAt: slot.endsAt, slotRef: slot.slotRef },
    }} onBack={() => setReview(false)} /> : <div className="cs-stack cs-detail-layout">
      <div className="cs-stack">
        <Panel>
          {cityOf(coach.data) && <Text>{cityOf(coach.data)}</Text>}
          {coach.data.hourlyRateCents !== null && <Text>{money(coach.data.hourlyRateCents)}/hr</Text>}
          <Certifications certifications={coach.data.certifications} />
          {coach.data.playingBackground && <><Text variant="heading">Playing background</Text><Text>{coach.data.playingBackground}</Text></>}
          {coach.data.bio && <><Text variant="heading">About</Text><Text>{coach.data.bio}</Text></>}
          <Text variant="heading">Reviews</Text><Text>Reviews aren’t available here yet.</Text>
        </Panel>
        <Link className="cs-link" href="/coaches">Back to coaches</Link>
      </div>
      <Panel>
        <Text variant="heading">Available lesson times</Text>
        <ResourceNotice resource={availability} loading="Loading lesson times…" error="We couldn’t load lesson times. Try again." />
        {availability.data?.slots.length === 0 && <Text>No lesson times open. Check back later.</Text>}
        {[...groups].map(([date, slots]) => <div className="cs-stack" key={date}>
          <Text variant="subheading">{date}</Text>
          <div className="cs-row">{slots.map((item) => <Button key={item.slotRef} variant={slot?.slotRef === item.slotRef ? "primary" : "secondary"}
            aria-label={`${date}, ${time(item.startsAt, timezone)}, ${item.durationMinutes} minutes${slot?.slotRef === item.slotRef ? ", selected" : ""}`}
            onPress={() => setSlot(item)}>{time(item.startsAt, timezone)}{slot?.slotRef === item.slotRef ? " · Selected" : ""}</Button>)}</div>
        </div>)}
        <div><Button disabled={!slot} onPress={() => setReview(true)}>Book lesson</Button></div>
      </Panel>
    </div>}
  </>;
}
