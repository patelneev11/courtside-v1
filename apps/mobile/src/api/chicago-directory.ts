// Chicago Park District facilities, City of Chicago Data Portal (public domain). Not a Courtside API.
import type { PublicCourt } from "./public-courts";

const source = "https://data.cityofchicago.org/resource/eix4-gf83.json";
const query = new URLSearchParams({
  $select: "park,park_no,x_coord,y_coord", $where: "facility_n='TENNIS COURT'", $limit: "2000",
}).toString();

type Row = { park?: string; park_no?: string; x_coord?: string; y_coord?: string };

export function parkName(raw: string) {
  const [, surname, inParens = "", rest] = /^(.*?)\s*\((.*)\)\s*(.*)$/.exec(raw) ?? [];
  const [given, suffix] = inParens.split(",");
  const full = surname ? [given, surname, suffix, rest].filter(Boolean).join(" ") : raw;
  return full.toLowerCase().replace(/(^|[\s\-.'/])([a-z])/g, (_, before, letter) => before + letter.toUpperCase())
    .replace(/'S\b/g, "'s").replace(/\bMc([a-z])/g, (_, letter) => "Mc" + letter.toUpperCase());
}

/** Parks are public venues: about 11 m keeps neighbours apart. ADR 0012's two decimals are for a person's location. */
const facility = (value: number) => Math.round(value * 10_000) / 10_000;

export function groupParks(rows: Row[]): PublicCourt[] {
  const parks = new Map<string, PublicCourt>();
  for (const row of rows) {
    const lng = Number(row.x_coord), lat = Number(row.y_coord);
    if (!row.park || !(lat > 41 && lat < 43) || !(lng > -89 && lng < -87)) continue;
    const id = row.park_no ?? row.park;
    const park = parks.get(id);
    if (park) park.courtCount += 1;
    else parks.set(id, { id, parkName: parkName(row.park), courtCount: 1, lat: facility(lat), lng: facility(lng), neighborhood: null, surface: null,
      venueType: null, lit: null, lightsOffLocalTime: null, access: null, maxGroupRunPlayers: null, liveStatus: null });
  }
  return [...parks.values()].sort((a, b) => a.parkName.localeCompare(b.parkName));
}

export async function listChicagoDirectory() {
  const response = await fetch(`${source}?${query}`, { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error(`Chicago Data Portal responded ${response.status}`);
  return groupParks(await response.json() as Row[]);
}
