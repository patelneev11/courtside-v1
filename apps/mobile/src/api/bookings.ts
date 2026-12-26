import { apiRequest } from "./client";

export type Page<T> = { items: T[]; nextCursor: string | null };
export type PageQuery = { cursor?: string; limit?: number };
export type ClubQuery = PageQuery & { city?: string; state?: string };
export type AvailabilityQuery = PageQuery & { startsAt: string; endsAt: string };

export type Club = {
  id: string;
  name: string;
  city: string;
  state: string;
  timezone: string;
  capabilities: { supportsHold: boolean; supportsCancel: boolean; supportsWebhooks: boolean };
} & (
  | { bookingMode: "integrated"; externalBookingUrl: string | null }
  | { bookingMode: "external_link"; externalBookingUrl: string }
);

export type BookingTime = { startsAt: string; endsAt: string; timezone: string };

export type PublicCoach = {
  userId: string; displayName: string | null; bio: string | null; certifications: string[];
  playingBackground: string | null; hourlyRateCents: number | null; homeCity: string | null; homeState: string | null;
};
export type LessonSlot = Omit<BookingTime, "timezone"> & {
  slotRef: string; durationMinutes: number; priceCents: number; currency: string; bookable: true;
};
export type ClassSession = BookingTime & { id: string; coachUserId: string; name: string; priceCents: number; currency: string };

export type CourtSlot = BookingTime & {
  slotRef: string;
  courtName: string;
  currency: string;
  priceCents: number;
};

export type CreateBookingInput =
  | { kind: "court"; clubId: string; slotRef: string }
  | { kind: "lesson"; coachUserId: string; startsAt: string; endsAt: string; slotRef?: string }
  | { kind: "class"; classId: string };

export type BookingPricing = { currency: string; subtotalCents: number; feeCents: number; totalCents: number };

export type Booking = BookingTime & {
  id: string;
  item: CreateBookingInput;
  status: "pending" | "confirmed" | "cancellation_pending" | "cancelled" | "failed";
  pricing: BookingPricing;
  paymentState: "not_required" | "requires_action" | "processing" | "succeeded" | "failed" | "canceled" | "refunded";
  failureReason: "payment_declined" | "card_expired" | "payment_requires_action_timeout" |
    "provider_rejected" | "hold_expired" | "internal_error" | null;
  retryable: boolean;
  paymentAction: { clientSecret: string } | null;
  createdAt: string;
  updatedAt: string;
};

export function withQuery(path: string, query: Record<string, string | number | undefined>) {
  const entries = Object.entries(query).flatMap(([key, value]) =>
    value === undefined ? [] : [`${encodeURIComponent(key)}=${encodeURIComponent(value)}`]);
  return entries.length ? `${path}?${entries.join("&")}` : path;
}

export async function listClubs(token: string, query: ClubQuery = {}) {
  return (await apiRequest<Page<Club>>(withQuery("/clubs", query), { token })).data;
}

export async function getClubAvailability(token: string, clubId: string, query: AvailabilityQuery) {
  const path = withQuery(`/clubs/${encodeURIComponent(clubId)}/availability`, query);
  return (await apiRequest<Page<CourtSlot>>(path, { token })).data;
}

export async function listCoaches(token: string, query: ClubQuery = {}) {
  return (await apiRequest<Page<PublicCoach>>(withQuery("/coaches", query), { token })).data;
}

export async function getCoach(token: string, coachUserId: string) {
  return (await apiRequest<PublicCoach>(`/coaches/${encodeURIComponent(coachUserId)}`, { token })).data;
}

export async function getCoachAvailability(token: string, coachUserId: string, query: AvailabilityQuery) {
  const path = withQuery(`/coaches/${encodeURIComponent(coachUserId)}/availability`, query);
  return (await apiRequest<Page<LessonSlot> & { timezone: string }>(path, { token })).data;
}

export async function listClasses(token: string, query: PageQuery = {}) {
  return (await apiRequest<Page<ClassSession>>(withQuery("/classes", query), { token })).data;
}

export async function joinClassByCode(token: string, code: string, idempotencyKey: string) {
  return (await apiRequest<Booking>("/classes/join-by-code", { token, method: "POST", body: { code }, idempotencyKey })).data;
}

export async function createBooking(token: string, body: CreateBookingInput, idempotencyKey: string) {
  return (await apiRequest<Booking>("/bookings", { token, method: "POST", body, idempotencyKey })).data;
}

export async function getBooking(token: string, bookingId: string) {
  return (await apiRequest<Booking>(`/bookings/${encodeURIComponent(bookingId)}`, { token })).data;
}

export async function listBookings(token: string, query: PageQuery = {}) {
  return (await apiRequest<Page<Booking>>(withQuery("/bookings", query), { token })).data;
}

export async function cancelBooking(token: string, bookingId: string, idempotencyKey: string) {
  const path = `/bookings/${encodeURIComponent(bookingId)}/cancel`;
  return (await apiRequest<Booking>(path, { token, method: "POST", idempotencyKey })).data;
}
