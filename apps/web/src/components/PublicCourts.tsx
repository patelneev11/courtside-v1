"use client";

import { Button, Input, Pill, Text } from "@courtside/ui/web";
import { useCallback, useMemo, useState } from "react";
import courts from "@/lib/chicago-public-courts.json";
import { getPublicCourt, listPublicCourtCities, listPublicCourts, type PublicCourt, type PublicCourtCity } from "@/lib/public-courts";
import { collect, Panel, useResource } from "./Phase2";
import { PublicCourtsMap } from "./PublicCourtsMap";
import { PublicCourtActivity, LiveCourtStatus } from "./PublicCourtActivity";
import { ProductHeader } from "./ProductHeader";

const parkDistrict = "https://www.chicagoparkdistrict.com";
const pageSize = 12;
const captureDate = "2026-12-29";
const directory = courts.map((court) => ({
  ...court, sourceUrl: `${parkDistrict}/parks-facilities/${encodeURIComponent(court.slug)}`,
  verifiedAt: captureDate, facts: null as PublicCourt | null,
}));
const snapshotAddresses = new Map(directory.map((court) => [court.sourceUrl, court.address]));
const rollout: PublicCourtCity[] = [
  { citySlug: "chicago", city: "Chicago", cityStatus: "active" },
  { citySlug: "new-york-city", city: "New York City", cityStatus: "coming_soon" },
  { citySlug: "san-francisco", city: "San Francisco", cityStatus: "coming_soon" },
  { citySlug: "us", city: "US nationwide", cityStatus: "coming_soon" },
];
type Location = (typeof directory)[number];
const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const filters = [
  ["neighborhood", "Neighborhood"], ["surface", "Surface"], ["venueType", "Venue"], ["lit", "Lighting"],
] as const;
type Filter = (typeof filters)[number][0];
const filterLabel = (key: Filter, value: string) => key === "lit" ? (value === "true" ? "Lights" : "No lights") :
  key === "neighborhood" ? value : value.charAt(0).toUpperCase() + value.slice(1);
const streetSuffixes: Record<string, string> = {
  street: "st", avenue: "ave", boulevard: "blvd", road: "rd", drive: "dr", place: "pl", parkway: "pkwy",
};

function normalizeSearch(value: string) {
  return value.toLowerCase().replace(/[.,]/g, " ")
    .replace(/\b(street|avenue|boulevard|road|drive|place|parkway)\b/g, (suffix) => streetSuffixes[suffix])
    .replace(/\s+/g, " ").trim();
}

function CourtDetails({ court, address, showStatus }: { court: PublicCourt; address?: string; showStatus?: boolean }) {
  const detail = useResource(() => getPublicCourt(court.id), showStatus ? court.id : null);
  const facts = detail.data ?? court;
  const access = { free_walk_up: "Free walk-up", permit_required: "Permit required", reservation_required: "Reservation required" };
  return <div className="cs-stack">
    {facts.address && facts.address !== address && <Text>{facts.address}</Text>}
    {detail.loading && <Text>Loading court details…</Text>}
    {!!detail.error && <><Text>Additional court details couldn’t be loaded.</Text>
      <Button variant="secondary" onPress={detail.retry}>Try again</Button></>}
    <Text>{facts.courtCount} {facts.courtCount === 1 ? "court" : "courts"}</Text>
    <Text>{facts.access ? access[facts.access] : "Access rules not listed."}</Text>
    {facts.lightsOffLocalTime && <Text>Lights off at {facts.lightsOffLocalTime} local time.</Text>}
    {showStatus && detail.data && <LiveCourtStatus status={facts.liveStatus} />}
  </div>;
}

function CourtLinks({ court }: { court: Location }) {
  const { latitude, longitude, name, sourceUrl } = court;
  return <>
    <a className="cs-link" href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${latitude},${longitude}`)}`} aria-label={`Get directions to ${name}`}>Get directions</a>
    <a className="cs-link" href={sourceUrl} aria-label={`Park details for ${name}`}>Park details</a>
  </>;
}

export function PublicCourts({ initialQuery = "" }: { initialQuery?: string } = {}) {
  const [selectedCity, setSelectedCity] = useState("chicago");
  const [query, setQuery] = useState(initialQuery);
  const [limit, setLimit] = useState(pageSize);
  const [view, setView] = useState<"map" | "list">("map");
  const [unavailable, setUnavailable] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [applied, setApplied] = useState<Partial<Record<Filter, string>>>({});
  const cities = useResource(() => collect(listPublicCourtCities), "us");
  const cityOptions = cities.data ?? (cities.loading ? rollout.slice(0, 1) : rollout);
  const activeCities = cityOptions.filter(({ cityStatus }) => cityStatus === "active");
  const city = activeCities.find(({ citySlug }) => citySlug === selectedCity) ?? activeCities[0];
  const citySlug = city?.citySlug;
  const isChicago = citySlug === "chicago";
  const live = useResource(() => collect((cursor) => listPublicCourts(citySlug ?? "chicago", cursor)), citySlug ?? null);
  const mapFailed = useCallback(() => {
    setUnavailable(true);
    setView("list");
  }, []);
  const search = normalizeSearch(query);
  const locations = useMemo(() => live.data ? live.data.map((court) => ({
    slug: court.id, name: court.parkName, latitude: court.lat, longitude: court.lng,
    address: court.address || (isChicago ? snapshotAddresses.get(court.sourceUrl.replace(/\/$/, "")) : "") || "",
    sourceUrl: court.sourceUrl, verifiedAt: court.verifiedAt, facts: court,
  })) : isChicago ? directory : [], [isChicago, live.data]);
  const choices = useMemo(() => filters.map(([key, label]) => ({
    key, label, values: Array.from(new Set(locations.flatMap(({ facts }) =>
      facts?.[key] != null ? [String(facts[key])] : []))).sort(),
  })).filter(({ values }) => values.length), [locations]);
  const matching = useMemo(() => locations.filter(({ name, address, facts }) =>
    [name, address, facts?.neighborhood ?? ""].some((field) => normalizeSearch(field).includes(search)) &&
    filters.every(([key]) => !applied[key] || String(facts?.[key]) === applied[key])), [applied, locations, search]);
  const activeCourt = matching.find(({ slug }) => slug === selected)?.facts;
  function openActivity(slug: string) {
    setSelected(slug);
    requestAnimationFrame(() => document.getElementById("public-court-activity")?.focus());
  }

  return <>
    <ProductHeader title={city ? `${city.city} Public Courts` : "Public Courts"} kicker="Play in the city" />
    <Text>Find a public park court by name, street, or ZIP code.</Text>
    <Panel>
      <label>City{" "}
        <select value={citySlug ?? ""} onChange={(event) => {
          setSelectedCity(event.target.value);
          setQuery(""); setApplied({}); setLimit(pageSize);
          setSelected(undefined); setUnavailable(false);
        }}>
          {!city && <option value="" disabled>No active cities</option>}
          {cityOptions.map(({ citySlug, city, cityStatus }) => {
            const active = cityStatus === "active";
            return <option key={citySlug} value={citySlug} disabled={!active}>
              {city} — {active ? "Active" : "Coming soon"}
            </option>;
          })}
        </select>
      </label>
      <Input label="Find a court" type="search" value={query} onChangeText={(value) => { setQuery(value); setLimit(pageSize); }} />
      {choices.length > 0 && <div className="cs-cta" role="group" aria-label="Court filters">
        {choices.map(({ key, label, values }) => <label key={key}>{label}{" "}
          <select value={applied[key] ?? ""} onChange={(event) => { setApplied({ ...applied, [key]: event.target.value }); setLimit(pageSize); }}>
            <option value="">Any</option>
            {values.map((value) => <option key={value} value={value}>{filterLabel(key, value)}</option>)}
          </select>
        </label>)}
      </div>}
      {(query || Object.values(applied).some(Boolean)) && <div><Button variant="secondary" onPress={() => {
        setQuery(""); setApplied({}); setLimit(pageSize);
      }}>Clear filters</Button></div>}
      {isChicago && !live.data && <Text variant="caption">Showing the official Chicago Park District directory snapshot{live.loading ? " while checking the live directory" : ""}. Neighborhood, surface, venue and lighting filters require verified details.</Text>}
      <div role="status">{!city ? "No cities are active yet." :
        !isChicago && live.loading ? `Loading courts in ${city.city}…` :
        !isChicago && live.error ? `Court listings for ${city.city} are unavailable right now.` :
        matching.length ? `${matching.length} ${matching.length === 1 ? "court location" : "court locations"}` :
        "No courts match your search."}</div>
      <div role="group" aria-label="Court view" className="cs-cta">
        <Pill selected={view === "list"} onPress={() => setView("list")}>List</Pill>
        <Pill selected={view === "map"} onPress={() => { setUnavailable(false); setView("map"); }}>Map</Pill>
      </div>
      {unavailable && <p role="alert">Map unavailable. Use the court directory below.</p>}
      {view === "map" && city && !!matching.length && <>
        <Text variant="caption"><strong>OpenStreetMap tiles:</strong> When you open this map, your device requests tiles from OpenStreetMap. The provider receives your IP address and the area shown on the map to deliver those tiles. See the <a href="https://osmfoundation.org/wiki/Privacy_Policy">OpenStreetMap Foundation Privacy Policy</a>.</Text>
        <PublicCourtsMap key={citySlug} city={city.city} locations={matching} onUnavailable={mapFailed} renderDetail={(court) => <>
          <h2 tabIndex={-1}>{court.name}</h2>
          {court.address && <Text>{court.address}</Text>}
          {filters.map(([key]) => court.facts?.[key] != null && <Text key={key}>{filterLabel(key, String(court.facts[key]))}</Text>)}
          <Text variant="caption">Verified {date.format(new Date(court.verifiedAt))}</Text>
          <div className="cs-cta"><CourtLinks court={court} /></div>
          {court.facts && <><CourtDetails court={court.facts} address={court.address} showStatus={activeCourt?.id !== court.slug} />
            <button type="button" className="cs-link cs-action" onClick={() => openActivity(court.slug)}>Open live court activity</button></>}
        </>} />
      </>}
      {view === "list" && city && !!matching.length && <ul className="cs-court-directory" aria-label={`${city.city} public court locations`}>
        {matching.slice(0, limit).map((court) => {
          const { slug, name, address, verifiedAt, facts } = court;
          return <li key={slug}>
            <div>
              <Text variant="label">{name}</Text>{address && <Text variant="caption">{address}</Text>}
              {filters.map(([key]) => facts?.[key] != null && <Text key={key} variant="caption">{filterLabel(key, String(facts[key]))}</Text>)}
              <Text variant="caption">Verified {date.format(new Date(verifiedAt))}</Text>
            </div>
            <div className="cs-cta">
              <CourtLinks court={court} />
              {facts && <button type="button" className="cs-link cs-action" aria-expanded={selected === slug}
                aria-controls={selected === slug ? "public-court-activity" : undefined}
                onClick={() => selected === slug ? setSelected(undefined) : openActivity(slug)}>
                {selected === slug ? "Hide court details" : "View court details"}
              </button>}
            </div>
            {facts && selected === slug && <CourtDetails court={facts} address={address} />}
          </li>;
        })}
      </ul>}
      {view === "list" && matching.length > limit && <div><Button variant="secondary" onPress={() => setLimit(limit + pageSize)}>Show more courts</Button></div>}
      {isChicago && <a className="cs-link" href={`${parkDistrict}/facilities/tennis-courts`}>Directory source: Chicago Park District</a>}
    </Panel>
    {activeCourt && <PublicCourtActivity key={activeCourt.id} court={activeCourt} />}
    {!live.data && <><Panel>
      <Text variant="subheading">Court details and availability</Text>
      <Text>Court counts, surfaces, and capacity limits aren’t listed in Courtside yet.</Text>
      <Text>Live conditions and player check-ins aren’t available yet. Check the park’s official page before heading out.</Text>
    </Panel>
    <Panel>
      <Text variant="subheading">Public court matchmaking</Text>
      <Text>Finding players with a similar playstyle and UTR or Courtside Elo isn’t available yet.</Text>
    </Panel></>}
  </>;
}
