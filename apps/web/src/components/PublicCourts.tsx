"use client";

import { Button, Input, Text } from "@courtside/ui/web";
import { useCallback, useMemo, useState } from "react";
import courts from "@/lib/chicago-public-courts.json";
import { Panel } from "./Phase2";
import { PublicCourtsMap } from "./PublicCourtsMap";

const parkDistrict = "https://www.chicagoparkdistrict.com";
const pageSize = 12;
const streetSuffixes: Record<string, string> = {
  street: "st", avenue: "ave", boulevard: "blvd", road: "rd", drive: "dr", place: "pl", parkway: "pkwy",
};

function normalizeSearch(value: string) {
  return value.toLowerCase().replace(/[.,]/g, " ")
    .replace(/\b(street|avenue|boulevard|road|drive|place|parkway)\b/g, (suffix) => streetSuffixes[suffix])
    .replace(/\s+/g, " ").trim();
}

export function PublicCourts() {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(pageSize);
  const [view, setView] = useState<"map" | "list">("list");
  const [unavailable, setUnavailable] = useState(false);
  const mapFailed = useCallback(() => {
    setUnavailable(true);
    setView("list");
  }, []);
  const search = normalizeSearch(query);
  const matching = useMemo(() => courts.filter(({ name, address }) =>
    [name, address].some((field) => normalizeSearch(field).includes(search))), [search]);

  return <>
    <div className="cs-stack">
      <Text variant="kicker">Play in the city</Text>
      <Text variant="display">Chicago Public Courts</Text>
      <Text>Find a public park court by name, street, or ZIP code.</Text>
    </div>
    <Panel>
      <Input label="Find a court" type="search" value={query} onChangeText={(value) => { setQuery(value); setLimit(pageSize); }} />
      <div role="status">{matching.length ? `${matching.length} ${matching.length === 1 ? "court location" : "court locations"}` : "No courts match your search."}</div>
      <div role="group" aria-label="Court view" className="cs-cta">
        <Button variant="secondary" aria-pressed={view === "list"} onPress={() => setView("list")}>List</Button>
        <Button variant="secondary" aria-pressed={view === "map"} onPress={() => { setUnavailable(false); setView("map"); }}>Map</Button>
      </div>
      {unavailable && <p role="alert">Map unavailable. Use the court directory below.</p>}
      {view === "map" && <PublicCourtsMap locations={matching} onUnavailable={mapFailed} />}
      {view === "list" && !!matching.length && <ul className="cs-court-directory" aria-label="Chicago public court locations">
        {matching.slice(0, limit).map(({ slug, name, address }) => <li key={slug}>
          <div><Text variant="label">{name}</Text>{address && <Text variant="caption">{address}</Text>}</div>
          <a className="cs-link" href={`${parkDistrict}/parks-facilities/${encodeURIComponent(slug)}`} aria-label={`Park details for ${name}`}>Park details</a>
        </li>)}
      </ul>}
      {view === "list" && matching.length > limit && <div><Button variant="secondary" onPress={() => setLimit(limit + pageSize)}>Show more courts</Button></div>}
      <a className="cs-link" href={`${parkDistrict}/facilities/tennis-courts`}>Directory source: Chicago Park District</a>
    </Panel>
    <Panel>
      <Text variant="subheading">Court details and availability</Text>
      <Text>Court counts, surfaces, and capacity limits aren’t listed in Courtside yet.</Text>
      <Text>Live conditions and player check-ins aren’t available yet. Check the park’s official page before heading out.</Text>
    </Panel>
    <Panel>
      <Text variant="subheading">Public court matchmaking</Text>
      <Text>Finding players with a similar playstyle and UTR or Courtside Elo isn’t available yet.</Text>
    </Panel>
  </>;
}
