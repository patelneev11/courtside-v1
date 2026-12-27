import type { ClubAdapter, ClubSlot } from "@courtside/integrations";
import type { Booking, ClassSession, Club } from "../client/generated.js";
import { ApiError } from "../schemas/auth.js";

type ErrorCode = ApiError["code"];
export type ClubSeed = Pick<Club, "id" | "name" | "city" | "state" | "timezone"> & {
  approved: boolean;
  adapter: ClubAdapter;
  externalBookingUrl?: string;
  courtNames?: Readonly<Record<string, string>>;
  courtIds?: Readonly<Record<string, string>>;
  prioritySlotRefs?: readonly string[];
};
export type BookingClass = ClassSession & {
  discoverable: boolean;
  code?: string;
  capacity: number;
  allowsMinors: boolean;
  minorsOnly?: boolean;
  requiredEntitlement?: string;
};
export type ConfiguredClub = {
  club: Club;
  adapter: ClubAdapter;
  courtNames: Readonly<Record<string, string>>;
  courtIds: Readonly<Record<string, string>>;
  prioritySlotRefs: readonly string[];
};
export type BookRecord = {
  ownerId: string;
  booking: Booking;
  inventoryBlocked: boolean;
  resourceConfirmed: boolean;
  holdRef?: string;
  bookingRef?: string;
  paymentId?: string;
  refundId?: string;
  pendingClub?: { operation: "hold" | "book" | "cancel"; requestId: string };
};
export type BookingResponse = { status: 200 | 201; body: Booking };
export type OutboxEntry = { bookingId: string; channel: "push" | "email" };
export type Replay = { response: BookingResponse } | { error: ErrorCode };
type RequestEntry = { fingerprint: string; replay?: Replay };
export type StripeEventIdentity = { livemode: boolean; account?: string; id: string; type: string };

export function eventKey({ livemode, account, id }: StripeEventIdentity) {
  return JSON.stringify([livemode, account ?? null, id]);
}

function overlaps(a: { startsAt: string; endsAt: string }, b: { startsAt: string; endsAt: string }) {
  return Date.parse(a.startsAt) < Date.parse(b.endsAt) && Date.parse(b.startsAt) < Date.parse(a.endsAt);
}

type Stored<T> = T | Promise<T>;

export interface BookStore {
  atomic<T>(work: () => Promise<T>): Promise<T>;
  listClubs(userId: string): Stored<ConfiguredClub[]>;
  getClub(id: string, userId?: string): Stored<ConfiguredClub | undefined>;
  listClasses(userId: string): Stored<BookingClass[]>;
  listCoachClasses?(coachId: string): Stored<Array<{ session: ClassSession; visibility: "invite_only" | "discoverable" }>>;
  getClass(id: string, userId: string): Stored<BookingClass | undefined>;
  getClassByCode(code: string): Stored<BookingClass | undefined>;
  rememberSlots(clubId: string, slots: readonly ClubSlot[]): Stored<void>;
  getSlot(clubId: string, slotRef: string): Stored<ClubSlot | undefined>;
  listOwned(ownerId: string): Stored<BookRecord[]>;
  getOwned(ownerId: string, bookingId: string): Stored<BookRecord | undefined>;
  getByPayment(paymentId: string): Stored<BookRecord | undefined>;
  hasUnlinkedPaymentInFlight(): Stored<boolean>;
  isCourtReserved(clubId: string, slotRef: string): Stored<boolean>;
  reserve(record: BookRecord, capacity?: number): Stored<{ record: BookRecord; created: boolean }>;
  save(record: BookRecord): Stored<void>;
  startRequest(scope: string, fingerprint: string): Stored<Replay | undefined>;
  finishRequest(scope: string, fingerprint: string, replay: Replay): Stored<void>;
  forgetRequest(scope: string): Stored<void>;
  lockBooking(id: string): Stored<boolean>;
  unlockBooking(id: string): Stored<void>;
  startEvent(event: StripeEventIdentity): Stored<boolean>;
  finishEvent(event: StripeEventIdentity, record?: BookRecord): Stored<void>;
  retryEvent(event: StripeEventIdentity): Stored<void>;
}

export class MemoryBookStore implements BookStore {
  private readonly clubs = new Map<string, ConfiguredClub>();
  private readonly classes = new Map<string, BookingClass>();
  private readonly slots = new Map<string, ClubSlot>();
  private readonly bookings = new Map<string, BookRecord>();
  private readonly requests = new Map<string, RequestEntry>();
  private readonly busyBookings = new Set<string>();
  private readonly events = new Map<string, "processing" | "accepted">();
  private readonly outbox = new Map<string, OutboxEntry>();

  constructor({ clubs = [], classes = [] }: { clubs?: ClubSeed[]; classes?: BookingClass[] } = {}) {
    for (const seed of clubs) {
      if (!seed.approved) continue;
      const { id, name, city, state, timezone, adapter, courtNames = {}, courtIds = {}, prioritySlotRefs = [] } = seed;
      if (adapter.clubId !== id) throw new Error("Club adapter does not match inventory");
      const { holds, cancellations, webhooks, bookable } = adapter.capabilities;
      const externalBookingUrl = seed.externalBookingUrl ? URL.parse(seed.externalBookingUrl) : null;
      if (seed.externalBookingUrl && externalBookingUrl?.protocol !== "https:") throw new Error("HTTPS booking URL required");
      if (!bookable && !externalBookingUrl) throw new Error("External club requires a booking URL");
      this.clubs.set(id, {
        club: {
          id, name, city, state, timezone, bookingMode: bookable ? "integrated" : "external_link",
          capabilities: { supportsHold: holds, supportsCancel: cancellations, supportsWebhooks: webhooks },
          externalBookingUrl: externalBookingUrl?.href ?? null,
        },
        adapter, courtNames, courtIds, prioritySlotRefs,
      });
    }
    for (const item of classes) this.classes.set(item.id, structuredClone(item));
  }

  atomic<T>(work: () => Promise<T>) { return work(); }
  listClubs() { return [...this.clubs.values()]; }
  getClub(id: string) { return this.clubs.get(id); }
  listClasses() { return [...this.classes.values()].filter((item) => item.discoverable); }
  listCoachClasses(coachId: string) {
    return [...this.classes.values()]
      .filter((item) => item.coachUserId === coachId)
      .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || a.id.localeCompare(b.id))
      .map((item) => ({
        session: {
          id: item.id, coachUserId: item.coachUserId, name: item.name, startsAt: item.startsAt, endsAt: item.endsAt,
          timezone: item.timezone, currency: item.currency, priceCents: item.priceCents,
        },
        visibility: (item.discoverable ? "discoverable" : "invite_only") as "discoverable" | "invite_only",
      }));
  }
  getClass(id: string) { return this.classes.get(id); }
  getClassByCode(code: string) { return [...this.classes.values()].find((item) => item.code === code); }

  rememberSlots(clubId: string, slots: readonly ClubSlot[]) {
    for (const slot of slots) this.slots.set(JSON.stringify([clubId, slot.slotRef]), structuredClone(slot));
  }

  getSlot(clubId: string, slotRef: string) {
    return this.slots.get(JSON.stringify([clubId, slotRef]));
  }

  listOwned(ownerId: string) {
    return [...this.bookings.values()].filter((record) => record.ownerId === ownerId).map((record) => structuredClone(record));
  }

  getOwned(ownerId: string, bookingId: string) {
    const record = this.bookings.get(bookingId);
    return record?.ownerId === ownerId ? structuredClone(record) : undefined;
  }

  getByPayment(paymentId: string) {
    const record = [...this.bookings.values()].find((entry) => entry.paymentId === paymentId);
    return record && structuredClone(record);
  }

  hasUnlinkedPaymentInFlight() {
    return [...this.bookings.values()].some(({ paymentId, booking }) =>
      !paymentId && booking.paymentState === "processing" && this.busyBookings.has(booking.id));
  }

  isCourtReserved(clubId: string, slotRef: string) {
    return [...this.bookings.values()].some(({ inventoryBlocked, booking: { item } }) =>
      inventoryBlocked && item.kind === "court" && item.clubId === clubId && item.slotRef === slotRef);
  }

  reserve(record: BookRecord, capacity?: number) {
    const { item } = record.booking;
    const coach = (entry: Booking["item"]) => entry.kind === "lesson" ? entry.coachUserId
      : entry.kind === "class" ? this.classes.get(entry.classId)?.coachUserId : undefined;
    const coachId = coach(item);
    let enrollmentCount = 0;
    for (const existing of this.bookings.values()) {
      if (!existing.inventoryBlocked) continue;
      const reserved = existing.booking.item;
      if (item.kind === "court" && reserved.kind === "court" && item.clubId === reserved.clubId) {
        const ids = this.clubs.get(item.clubId)?.courtIds;
        if (item.slotRef === reserved.slotRef || (ids && Object.hasOwn(ids, item.slotRef)
          && Object.hasOwn(ids, reserved.slotRef) && ids[item.slotRef] === ids[reserved.slotRef]
          && overlaps(record.booking, existing.booking))) throw new ApiError("BOOKING_CONFLICT");
      }
      if (item.kind !== "class" || reserved.kind !== "class" || item.classId !== reserved.classId) {
        if (coachId && coachId === coach(reserved) && overlaps(record.booking, existing.booking)) {
          throw new ApiError("BOOKING_CONFLICT");
        }
        continue;
      }
      if (existing.ownerId === record.ownerId) {
        if (existing.booking.status === "failed") throw new ApiError("BOOKING_CONFLICT");
        return { record: structuredClone(existing), created: false };
      }
      enrollmentCount++;
    }
    if (capacity !== undefined && enrollmentCount >= capacity) throw new ApiError("BOOKING_UNAVAILABLE");
    this.save(record);
    return { record, created: true };
  }

  save(record: BookRecord) {
    const { id, status } = record.booking;
    this.bookings.set(id, structuredClone(record));
    if (status !== "confirmed") return;
    for (const channel of ["push", "email"] as const) {
      const key = JSON.stringify([id, channel]);
      if (!this.outbox.has(key)) this.outbox.set(key, { bookingId: id, channel });
    }
  }

  getOutbox(bookingId: string) {
    return [...this.outbox.values()].filter((entry) => entry.bookingId === bookingId);
  }

  startRequest(scope: string, fingerprint: string) {
    const request = this.requests.get(scope);
    if (!request) {
      this.requests.set(scope, { fingerprint });
      return undefined;
    }
    if (request.fingerprint !== fingerprint) throw new ApiError("IDEMPOTENCY_CONFLICT");
    if (!request.replay) throw new ApiError("IDEMPOTENCY_IN_PROGRESS");
    return structuredClone(request.replay);
  }

  finishRequest(scope: string, _fingerprint: string, replay: Replay) {
    this.requests.get(scope)!.replay = structuredClone(replay);
  }

  forgetRequest(scope: string) { this.requests.delete(scope); }

  lockBooking(id: string) {
    if (this.busyBookings.has(id)) return false;
    this.busyBookings.add(id);
    return true;
  }

  unlockBooking(id: string) { this.busyBookings.delete(id); }

  startEvent(event: StripeEventIdentity) {
    const id = eventKey(event);
    const state = this.events.get(id);
    if (state === "accepted") return false;
    if (state === "processing") throw new ApiError("WEBHOOK_UNAVAILABLE");
    this.events.set(id, "processing");
    return true;
  }

  finishEvent(event: StripeEventIdentity, record?: BookRecord) {
    if (record) this.save(record);
    this.events.set(eventKey(event), "accepted");
  }

  retryEvent(event: StripeEventIdentity) { this.events.delete(eventKey(event)); }
}
