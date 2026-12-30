import type {
  PublicCourtFilters, PublicCourtMatchmakingPreferences, PublicCourtObservation, PublicCourtPlaystyle, PublicCourtRunInput,
  PublicCourtSurface, PublicCourtVenueType,
} from "../schemas/public-courts.js";

type Stored<T> = T | Promise<T>;

export type PublicCourtPage<T> = { items: T[]; nextCursor: string | null };
export type PublicCourtCity = {
  citySlug: string; city: string; state: string; cityStatus: "active" | "coming_soon" | "planned"; timezone: string;
};
export type PublicCourtLiveStatus = Omit<PublicCourtObservation, "note"> & {
  checkInCountLast60m: number; lastCheckInAt: string; isStale: boolean;
};
export type PublicCourt = Omit<PublicCourtCity, "state" | "cityStatus"> & {
  id: string; parkName: string; cityStatus: "active"; neighborhood: string | null; lat: number; lng: number;
  courtCount: number; surface: PublicCourtSurface | null; venueType: PublicCourtVenueType | null;
  lit: boolean | null; lightsOffLocalTime: string | null;
  access: "free_walk_up" | "permit_required" | "reservation_required" | null;
  amenities: { restrooms: boolean | null; water: boolean | null; practiceWall: boolean | null; parking: boolean | null };
  maxGroupRunPlayers: number | null; sourceUrl: string; verifiedAt: string; liveStatus: PublicCourtLiveStatus | null;
};
export type PublicCourtCheckInResult = {
  checkIn: PublicCourtObservation & { id: string; courtId: string; createdAt: string };
  liveStatus: PublicCourtLiveStatus | null;
};
export type PublicCourtRun = PublicCourtRunInput & {
  id: string; courtId: string; status: "open" | "full" | "cancelled" | "completed";
  joinedCount: number; waitlistCount: number;
} & (
  { myStatus: "waitlisted"; waitlistPosition: number }
  | { myStatus: "joined" | "not_joined"; waitlistPosition?: never }
);

export interface PublicCourtStore {
  listCities(): Stored<PublicCourtCity[]>;
  getCity(slug: string): Stored<PublicCourtCity | undefined>;
  // Only verified active-city facilities; hasOpenCourts never matches unknown or stale status.
  listCourts(filters: PublicCourtFilters, now: number): Stored<PublicCourt[]>;
  getCourt(courtId: string, now: number): Stored<PublicCourt | undefined>;
  // Use only the latest eligible report per player within 60m; return aggregate-only public status.
  createCheckIn(courtId: string, actorId: string, observation: PublicCourtObservation, now: number): Stored<PublicCourtCheckInResult>;
  // Return only upcoming and ongoing runs, without other players' membership details.
  listRuns(courtId: string, actorId: string, now: number): Stored<PublicCourtRun[]>;
  getRun(courtId: string, runId: string, actorId: string): Stored<{ run: PublicCourtRun; isClosed: boolean } | undefined>;
  // Create with the host joined; enforce capacity, blocks and FIFO waitlist promotion within the write transaction.
  // Join/leave must scope the run to an active court and report missing/closed runs with the public API errors.
  createRun(courtId: string, actorId: string, input: PublicCourtRunInput): Stored<PublicCourtRun>;
  joinRun(courtId: string, runId: string, actorId: string): Stored<PublicCourtRun>;
  leaveRun(courtId: string, runId: string, actorId: string): Stored<void>;
  getMatchmakingPreferences(actorId: string): Stored<PublicCourtMatchmakingPreferences>;
  setMatchmakingPreferences(actorId: string, preferences: PublicCourtMatchmakingPreferences): Stored<PublicCourtMatchmakingPreferences>;
}

export type PublicCourtHittingPartner = {
  playerId: string; displayName: string; playstyle: PublicCourtPlaystyle | null; courtsideRating?: number; selfReportedUtr?: number;
};
export interface PublicCourtCompetition {
  // Explicit park opt-in, age/block exclusions and run criteria apply before pagination.
  findPartners(input: {
    courtId: string; actorId: string; runId?: string; cursor?: string; limit: number;
  }): Stored<PublicCourtPage<PublicCourtHittingPartner>>;
}
