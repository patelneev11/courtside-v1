"use client";

import { Badge, Button, Input, Text } from "@courtside/ui/web";
import { useState, type FormEvent } from "react";
import { api, type Club } from "@/lib/api";
import { useAttempts } from "@/lib/bookingAttempts";
import { useAccount } from "./AppShell";
import { BookingJourney, StoredBookingRecovery, type Selection } from "./BookingJourney";
import { collect, localDate, money, Panel, ResourceNotice, SelectField, time, useResource } from "./Phase2";

function clubMidnight(date: string, timezone: string) {
  const utc = new Date(`${date}T00:00:00Z`).getTime();
  const formatter = new Intl.DateTimeFormat("en", { timeZone: timezone, timeZoneName: "longOffset" });
  const offset = (instant: number) => {
    const zone = formatter.formatToParts(instant).find(({ type }) => type === "timeZoneName")?.value ?? "GMT";
    const match = /GMT([+-])(\d{2}):(\d{2})/.exec(zone);
    return match ? (match[1] === "-" ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3])) * 60000 : 0;
  };
  return new Date(utc - offset(utc - offset(utc))).toISOString();
}

function courtWindow(date: string, timezone: string) {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return { startsAt: clubMidnight(date, timezone), endsAt: clubMidnight(next.toISOString().slice(0, 10), timezone) };
}

function IntegratedClub({ club, date, part, refresh, blocking, onChoose }: {
  club: Club; date: string; part: string; refresh: number; blocking?: string; onChoose: (selection: Selection) => void;
}) {
  const result = useResource(
    () => collect((cursor) => api.clubAvailability(club.id, { ...courtWindow(date, club.timezone), cursor })),
    `${club.id}:${date}:${refresh}`,
  );
  const slots = result.data?.filter((slot) => {
    if (part === "any") return true;
    const hour = Number(new Intl.DateTimeFormat("en", { timeZone: slot.timezone, hourCycle: "h23", hour: "numeric" }).format(new Date(slot.startsAt)));
    return (hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening") === part;
  });
  return <>
    <ResourceNotice resource={result} loading="Loading court times…" error={`Live times unavailable for ${club.name}.`} />
    {slots?.length === 0 && <Text>No times available for these filters.</Text>}
    {!!slots?.length && <div className="cs-row">
      {slots.map((slot) => {
        const label = time(slot.startsAt, slot.timezone);
        const price = money(slot.priceCents, slot.currency);
        const input = { kind: "court", clubId: club.id, slotRef: slot.slotRef } as const;
        return <Button key={slot.slotRef} variant="secondary" disabled={!!blocking && blocking !== JSON.stringify(input)} aria-label={`${label} · ${price}, ${slot.courtName}, ${club.name}`} onPress={() => onChoose({
          ...slot, label: `${club.name} · ${slot.courtName}`, place: `${club.city}, ${club.state}`,
          input,
        })}>{label} · {price}</Button>;
      })}
    </div>}
  </>;
}

export function Courts({ city = "", state }: { city?: string; state?: string }) {
  const blocking = useAttempts(useAccount()?.id ?? "")?.[0];
  const today = localDate(new Date());
  const [location, setLocation] = useState({ city, state: state ?? "" });
  const [filter, setFilter] = useState(location);
  const [date, setDate] = useState(today);
  const [part, setPart] = useState("any");
  const [selection, setSelection] = useState<Selection>();
  const [refresh, setRefresh] = useState(0);
  const results = useResource(() => collect((cursor) => api.clubs({ ...filter, cursor })), JSON.stringify(filter));

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFilter({ city: location.city.trim(), state: location.state.trim() });
    results.retry();
  }

  return <>
    <div className="cs-stack" hidden={!!selection} style={selection ? { display: "none" } : undefined}>
      <Panel>
        <Text variant="heading">Find a court</Text>
        <form className="cs-stack" onSubmit={search}>
          <div className="cs-grid">
            <Input label="City" value={location.city} onChangeText={(city) => setLocation({ ...location, city })} />
            <Input label="State" value={location.state} onChangeText={(state) => setLocation({ ...location, state })} />
            <label className="cs-field">Date<input type="date" value={date} onChange={(event) => setDate(event.target.value || today)} /></label>
            <SelectField label="Time of day" value={part} onChange={setPart} options={[["any", "Any time"], ["morning", "Morning"], ["afternoon", "Afternoon"], ["evening", "Evening"]]} />
          </div>
          <div className="cs-cta"><Button type="submit">Search courts</Button></div>
        </form>
      </Panel>
      <ResourceNotice resource={results} loading="Loading courts…" error="We couldn’t load courts. Try again."
        status={results.data && `${results.data.length} ${results.data.length === 1 ? "club" : "clubs"} found`} />
      {!selection && <StoredBookingRecovery attempt={blocking} />}
      {results.data?.length === 0 && <Panel>
        <Text>No courts match. Try another city or date.</Text>
        <div className="cs-cta"><Button variant="secondary" onPress={() => { const empty = { city: "", state: "" }; setLocation(empty); setFilter(empty); setDate(today); setPart("any"); }}>Clear filters</Button></div>
      </Panel>}
      {results.data?.map((club) => <Panel key={club.id}>
        <Text variant="subheading">{club.name}</Text>
        <Text>{club.city}, {club.state}</Text>
        {club.bookingMode === "external_link" ? <>
          <div><Badge>Books on club site</Badge></div>
          {club.externalBookingUrl?.startsWith("https://") && <div className="cs-cta">{blocking ?
            <Button disabled>Book on {club.name} site</Button> :
            <a className="cs-link cs-action" target="_blank" rel="noopener noreferrer" href={club.externalBookingUrl}>Book on {club.name} site</a>}
          </div>}
          <Text>Courtside doesn’t take payment or confirm this booking.</Text>
        </> : <IntegratedClub club={club} date={date} part={part} refresh={refresh} blocking={blocking?.target} onChoose={setSelection} />}
      </Panel>)}
    </div>
    {selection && <BookingJourney selection={selection} onBack={() => setSelection(undefined)} onSlotLost={() => setRefresh((n) => n + 1)} />}
  </>;
}
