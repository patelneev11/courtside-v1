import type { ClassSession, Page } from "./bookings";
import { apiRequest } from "./client";

export type Visibility = "invite_only" | "discoverable";
export type ClassVenue = { name: string; address: string; city: string; state: string };
export type CoachClass = { session: ClassSession & { venue?: ClassVenue }; visibility: Visibility };
export type CreateCoachClassInput = {
  name: string; startsAt: string; endsAt: string; timezone: string; currency: string;
  priceCents: number; capacity: number; venue: ClassVenue; visibility: Visibility;
};
export type CreatedCoachClass = CoachClass & { capacity: number; joinCode: string | null };
export type RosterEntry = { displayName: string; enrolledAt: string };
export type ConnectStatus = {
  mode: "sandbox"; onboardingState: "not_started" | "pending" | "complete";
  chargesEnabled: boolean; payoutsEnabled: boolean;
};
export type Payout = {
  id: string; currency: string; amountCents: number; status: "pending" | "in_transit" | "paid" | "failed" | "canceled";
  createdAt: string; estimatedArrivalAt: string | null;
};

const paged = (path: string, cursor?: string) => cursor ? `${path}?cursor=${encodeURIComponent(cursor)}` : path;

export async function listMyClasses(token: string, cursor?: string) {
  return (await apiRequest<Page<CoachClass>>(paged("/coaches/me/classes", cursor), { token })).data;
}

export async function listClassRoster(token: string, classId: string, cursor?: string) {
  return (await apiRequest<Page<RosterEntry>>(paged(`/classes/${encodeURIComponent(classId)}/roster`, cursor), { token })).data;
}

export async function createCoachClass(token: string, body: CreateCoachClassInput, idempotencyKey: string) {
  return (await apiRequest<CreatedCoachClass>("/classes", { token, method: "POST", body, idempotencyKey })).data;
}

export async function getConnectStatus(token: string) {
  return (await apiRequest<ConnectStatus>("/coaches/me/connect", { token })).data;
}

export async function createConnectOnboarding(token: string, idempotencyKey: string) {
  return (await apiRequest<{ url: string; expiresAt: string }>("/coaches/me/connect/onboarding", {
    token, method: "POST", idempotencyKey,
  })).data;
}

export async function listPayouts(token: string, cursor?: string) {
  return (await apiRequest<Page<Payout>>(paged("/coaches/me/payouts", cursor), { token })).data;
}
