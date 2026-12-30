import type { Page } from "./api";
import { request } from "./auth";

export const courtConditions = ["dry", "damp", "wet", "unplayable"] as const;
export const courtIssues = ["cracked", "nets_damaged", "nets_missing", "lights_out", "standing_water"] as const;
export const courtCrowding = ["empty", "light", "moderate", "busy", "full"] as const;
export const courtFormats = ["singles", "doubles", "group"] as const;
export const courtPlaystyles = ["aggressive_baseliner", "defensive_baseliner", "counterpuncher", "all_court", "serve_and_volley", "big_server"] as const;
export const ratingSharing = ["none", "courtside_elo", "self_reported_utr", "both"] as const;
export const partnerFormats = ["singles", "doubles", "hitting"] as const;

type CourtObservation = {
  openCourts: number;
  waitMinutes: number;
  surfaceCondition: (typeof courtConditions)[number];
  courtIssues: (typeof courtIssues)[number][];
  crowdedness: (typeof courtCrowding)[number];
};
export type PublicCourtLiveStatus = CourtObservation & { checkInCountLast60m: number; lastCheckInAt: string; isStale: boolean };
export type CreatePublicCourtCheckInInput = CourtObservation & {
  note?: string; proximityConsent: true; proximity: { lat: number; lng: number };
};
export type PublicCourtCheckInResult = {
  checkIn: CourtObservation & { id: string; courtId: string; createdAt: string; note?: string };
  liveStatus: PublicCourtLiveStatus | null;
};

type Playstyle = (typeof courtPlaystyles)[number];
type RatingRange = { min: number; max: number };
export type MatchmakingCriteria = { playstyle?: Playstyle; eloRange?: RatingRange; utrRange?: RatingRange };
export type CreatePublicCourtRunInput = {
  format: (typeof courtFormats)[number]; maxPlayers: number; startsAt: string; endsAt: string;
  matchmakingCriteria?: MatchmakingCriteria;
};
export type PublicCourtRun = CreatePublicCourtRunInput & {
  id: string; courtId: string; status: "open" | "full" | "cancelled" | "completed"; joinedCount: number;
  waitlistCount: number; myStatus: "not_joined" | "joined" | "waitlisted";
};
export type PublicCourtRunPage = Page<PublicCourtRun>;
export type PublicCourtHittingPartner = {
  playerId: string; displayName: string; playstyle?: Playstyle; courtsideRating?: number | null; selfReportedUtr?: number | null;
};
export type PublicCourtMatchmakingPage = Page<PublicCourtHittingPartner>;
export type PublicCourtMatchmakingPreferences = {
  optedIn: boolean; interestedCourtIds: string[]; sharePlaystyle: boolean; shareRating: (typeof ratingSharing)[number];
  preferredFormats?: (typeof partnerFormats)[number][];
};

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
  maxGroupRunPlayers: number | null;
  liveStatus: PublicCourtLiveStatus | null;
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
