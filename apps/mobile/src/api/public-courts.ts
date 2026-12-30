import { apiRequest, ApiError } from "./client";
import { listChicagoDirectory } from "./chicago-directory";

export type SurfaceCondition = "dry" | "damp" | "wet" | "unplayable";
export type Crowdedness = "empty" | "light" | "moderate" | "busy" | "full";
export type CourtIssue = "cracked" | "nets_damaged" | "nets_missing" | "lights_out" | "standing_water";
export type LiveStatus = {
  openCourts: number; waitMinutes: number; surfaceCondition: SurfaceCondition; courtIssues: CourtIssue[];
  crowdedness: Crowdedness; checkInCountLast60m: number; lastCheckInAt: string; isStale: boolean;
};
export type PublicCourt = {
  id: string; parkName: string; neighborhood: string | null; timezone?: string; lat: number; lng: number; courtCount: number;
  surface: "hard" | "clay" | "grass" | "synthetic" | "mixed" | "other" | null;
  venueType: "indoor" | "outdoor" | "mixed" | null;
  lit: boolean | null; lightsOffLocalTime: string | null;
  access: "free_walk_up" | "permit_required" | "reservation_required" | null;
  maxGroupRunPlayers: number | null; liveStatus: LiveStatus | null;
};
export type City = { citySlug: string; city: string; cityStatus: "active" | "coming_soon" | "planned" };
export type Observation = {
  openCourts: number; waitMinutes: number; surfaceCondition: SurfaceCondition; courtIssues: CourtIssue[];
  crowdedness: Crowdedness; note?: string;
};
export type RunFormat = "singles" | "doubles" | "group";
export type CourtRun = {
  id: string; format: RunFormat; maxPlayers: number; startsAt: string; endsAt: string;
  status: "open" | "full" | "cancelled" | "completed"; joinedCount: number; waitlistCount: number;
  myStatus: "not_joined" | "joined" | "waitlisted";
};
export type HittingPartner = { playerId: string; displayName: string; playstyle?: string; courtsideRating?: number; selfReportedUtr?: number };
/** `live` is false when this server has no Public Courts API yet, leaving only the city's open directory. */
export type Cities = { live: boolean; items: City[] };

type Page<T> = { items: T[]; nextCursor: string | null };
const court = (id: string) => `/public-courts/${encodeURIComponent(id)}`;
const directoryCities: City[] = [
  { citySlug: "chicago", city: "Chicago", cityStatus: "active" },
  { citySlug: "new-york-city", city: "New York City", cityStatus: "planned" },
  { citySlug: "san-francisco", city: "San Francisco", cityStatus: "planned" },
  { citySlug: "all-us", city: "All US", cityStatus: "planned" },
];

export async function listCities(token: string): Promise<Cities> {
  try {
    return { live: true, items: (await apiRequest<Page<City>>("/public-courts/cities?limit=100", { token })).data.items };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return { live: false, items: directoryCities };
    throw error;
  }
}

export async function listCourts(token: string, citySlug: string, live: boolean) {
  if (!live) return listChicagoDirectory();
  const courts: PublicCourt[] = [];
  let cursor: string | null = null;
  do {
    const query: string = `city=${encodeURIComponent(citySlug)}&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const { data }: { data: Page<PublicCourt> } = await apiRequest<Page<PublicCourt>>(`/public-courts?${query}`, { token });
    courts.push(...data.items);
    cursor = data.nextCursor;
  } while (cursor);
  return courts;
}

export async function checkIn(token: string, courtId: string, report: Observation, proximity: { lat: number; lng: number }, idempotencyKey: string) {
  return (await apiRequest<{ liveStatus: LiveStatus | null }>(`${court(courtId)}/check-ins`, {
    token, method: "POST", body: { ...report, proximityConsent: true, proximity }, idempotencyKey,
  })).data.liveStatus;
}

export async function listRuns(token: string, courtId: string) {
  return (await apiRequest<Page<CourtRun>>(`${court(courtId)}/runs?limit=20`, { token })).data.items;
}

export async function createRun(token: string, courtId: string,
  run: { format: RunFormat; maxPlayers: number; startsAt: string; endsAt: string }, idempotencyKey: string) {
  await apiRequest(`${court(courtId)}/runs`, { token, method: "POST", body: run, idempotencyKey });
}

export async function joinRun(token: string, courtId: string, runId: string, idempotencyKey: string) {
  return (await apiRequest<CourtRun>(`${court(courtId)}/runs/${encodeURIComponent(runId)}/join`, { token, method: "POST", idempotencyKey })).data;
}

export async function leaveRun(token: string, courtId: string, runId: string) {
  await apiRequest(`${court(courtId)}/runs/${encodeURIComponent(runId)}/join`, { token, method: "DELETE" });
}

export async function listPartners(token: string, courtId: string) {
  return (await apiRequest<Page<HittingPartner>>(`${court(courtId)}/matchmaking?limit=10`, { token })).data.items;
}
