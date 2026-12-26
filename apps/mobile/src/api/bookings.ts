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

type BookingTime = { startsAt: string; endsAt: string; timezone: string };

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

function withQuery(path: string, query: Record<string, string | number | undefined>) {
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
