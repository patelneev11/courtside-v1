import type { HittingPartner, PublicCourt } from "../../api/public-courts";

export const courtCount = (count: number) => `${count} ${count === 1 ? "court" : "courts"}`;
export const words = (value: string) => value.charAt(0).toUpperCase() + value.slice(1).replace(/_/g, " ");

export function badges(court: PublicCourt) {
  return [
    court.surface && words(court.surface),
    court.venueType === "indoor" || court.venueType === "mixed" ? "Indoor" : court.venueType && "Outdoor",
    court.lit && "Lights",
  ].filter((item): item is string => !!item);
}

/** Live reports that are recent enough to act on. */
export const fresh = (court: PublicCourt) => court.liveStatus && !court.liveStatus.isStale ? court.liveStatus : undefined;

export function availability(court: PublicCourt): { kind: "open" | "full" | "unknown"; label?: string; short?: string } {
  const status = fresh(court);
  if (!status) return { kind: "unknown" };
  return status.openCourts > 0 ? { kind: "open", label: `${status.openCourts} reported open`, short: `${status.openCourts} open` }
    : { kind: "full", label: "Reported full", short: "Full" };
}

export type CourtFilters = { surface?: "hard" | "clay" | "grass"; open?: "open" | "full"; lit?: boolean; indoor?: boolean;
  condition?: "dry" | "damp" | "wet" };

export const matchesCourt = (court: PublicCourt, filters: CourtFilters) =>
  (!filters.surface || court.surface === filters.surface)
  && (!filters.open || availability(court).kind === filters.open)
  && (!filters.lit || court.lit === true)
  && (!filters.indoor || court.venueType === "indoor" || court.venueType === "mixed")
  && (!filters.condition || fresh(court)?.surfaceCondition === filters.condition);

export const playstyles = ["aggressive_baseliner", "defensive_baseliner", "counterpuncher", "all_court", "serve_and_volley", "big_server"] as const;
export type PlayerFilters = { playstyle?: string; utr: string; elo: string };

const near = (target: string, value: number | undefined, range: number) =>
  !target.trim() || (value !== undefined && Math.abs(value - Number(target)) <= range);

export const matchesPlayer = (player: Partial<HittingPartner>, filters: PlayerFilters) =>
  (!filters.playstyle || player.playstyle === filters.playstyle)
  && near(filters.utr, player.selfReportedUtr, 1)
  && near(filters.elo, player.courtsideRating, 150);
