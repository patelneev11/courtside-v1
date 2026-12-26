import { apiRequest } from "./client";

export type PlayerTier = "qualis" | "masters" | "grand_slam";
export type CoachTier = "starter_coach" | "tour_pro_coach";
export type ProvisionalSkillBand = "3.0" | "3.5" | "4.0" | "4.5";

type HomeLocation = {
  homeCity: string | null;
  homeState: string | null;
};

type ProfileIdentity = {
  userId: string;
  createdAt: string;
  updatedAt: string;
};

type PlayerFields = HomeLocation & {
  displayName: string | null;
  selfReportedUtr: number | null;
  selfReportedNtrp: number | null;
  dominantHand: "right" | "left" | "ambidextrous" | null;
  backhandStyle: "one_handed" | "two_handed" | null;
  preferredSurface: "hard" | "clay" | "grass" | "indoor" | "any" | null;
  homeZip: string | null;
  homeRadiusMiles: number | null;
};

export type PlayerProfileInput = Partial<PlayerFields> & { provisionalSkillBand?: ProvisionalSkillBand };
export type PlayerProfile = PlayerFields & ProfileIdentity & {
  courtsideRating: number;
  ratingConfidence: "provisional" | "established";
  subscriptionTier: PlayerTier;
};

type CoachFields = HomeLocation & {
  displayName: string | null;
  bio: string | null;
  certifications: string[];
  playingBackground: string | null;
  hourlyRateCents: number | null;
  isPublic: boolean;
};

export type CoachProfileInput = Partial<CoachFields>;
export type CoachProfile = CoachFields & ProfileIdentity & {
  subscriptionTier: CoachTier;
  stripeConnectAccountId?: string | null;
};

export type MembershipBilling = {
  provider: "stripe_billing" | "apple_app_store" | "google_play" | null;
  trialEndsAt: string | null;
};

export type Entitlements = {
  playerMembership: { tier: PlayerTier; billing: MembershipBilling } | null;
  coachMembership: { tier: CoachTier; billing: MembershipBilling } | null;
  grantedEntitlements: string[];
};

export async function getPlayerProfile(token: string) {
  return (await apiRequest<PlayerProfile>("/profiles/player/me", { token })).data;
}

export async function upsertPlayerProfile(token: string, body: PlayerProfileInput) {
  return (await apiRequest<PlayerProfile>("/profiles/player/me", { token, method: "PUT", body })).data;
}

export async function getCoachProfile(token: string) {
  return (await apiRequest<CoachProfile>("/profiles/coach/me", { token })).data;
}

export async function upsertCoachProfile(token: string, body: CoachProfileInput) {
  return (await apiRequest<CoachProfile>("/profiles/coach/me", { token, method: "PUT", body })).data;
}

export async function getEntitlements(token: string) {
  return (await apiRequest<Entitlements>("/me/entitlements", { token })).data;
}
