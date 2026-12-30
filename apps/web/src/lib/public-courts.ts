import type { Page } from "./api";
import { request } from "./auth";

export type PublicCourt = {
  id: string;
  parkName: string;
  address?: string | null;
  neighborhood: string | null;
  lat: number;
  lng: number;
  courtCount: number;
  surface: "hard" | "clay" | "grass" | "synthetic" | "mixed" | "other" | null;
  venueType: "indoor" | "outdoor" | "mixed" | null;
  lit: boolean | null;
  lightsOffLocalTime: string | null;
  access: "free_walk_up" | "permit_required" | "reservation_required" | null;
  sourceUrl: string;
  verifiedAt: string;
  liveStatus: { openCourts: number; waitMinutes: number; surfaceCondition: string; isStale: boolean } | null;
};

function readCourt(court: PublicCourt): PublicCourt {
  if (!court?.id || !court.parkName || !Number.isFinite(court.lat) || !Number.isFinite(court.lng) ||
    !Number.isInteger(court.courtCount) || !Number.isFinite(Date.parse(court.verifiedAt)) ||
    new URL(court.sourceUrl).protocol !== "https:") throw new Error("Invalid public court");
  return court;
}

const options = { cache: "no-store", credentials: "omit" } as const;

export type PublicCourtCity = {
  citySlug: string;
  city: string;
  cityStatus: "active" | "coming_soon" | "planned";
};

export async function listPublicCourtCities(cursor?: string): Promise<Page<PublicCourtCity>> {
  const query = cursor ? `?${new URLSearchParams({ cursor })}` : "";
  const page: Page<PublicCourtCity> = await (await request(`/public-courts/cities${query}`, options)).json();
  return page;
}

export async function listPublicCourts(city: string, cursor?: string): Promise<Page<PublicCourt>> {
  const query = new URLSearchParams({ city });
  if (cursor) query.set("cursor", cursor);
  const page: Page<PublicCourt> = await (await request(`/public-courts?${query}`, options)).json();
  return { items: page.items.map(readCourt), nextCursor: page.nextCursor };
}

export async function getPublicCourt(id: string): Promise<PublicCourt> {
  return readCourt(await (await request(`/public-courts/${encodeURIComponent(id)}`, options)).json());
}
