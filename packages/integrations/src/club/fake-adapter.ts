import { randomUUID } from "node:crypto";
import { IntegrationError, withRetryAndTimeout } from "../resilience.js";
import type { ClubAdapter, ClubCapabilities, ClubSlot } from "./types.js";

export function createFakeClubAdapter(
  { clubId, slots, capabilities: configured }: {
    clubId: string;
    slots: readonly ClubSlot[];
    capabilities?: Partial<ClubCapabilities>;
  },
): ClubAdapter {
  const bookable = configured?.bookable ?? true;
  const capabilities = Object.freeze({
    bookable,
    holds: bookable && (configured?.holds ?? true),
    cancellations: bookable && (configured?.cancellations ?? true),
    webhooks: configured?.webhooks ?? false,
  });
  const inventory = new Map(slots.map((slot) => [slot.slotRef, structuredClone(slot)]));
  const holds = new Map<string, string>();
  const bookings = new Map<string, string>();
  const occupiedSlots = new Set<string>();
  const writes = new Map<string, { fingerprint: string; result: unknown }>();
  const options = { provider: "fake" };

  function write<T>(operation: string, requestId: string, ref: string, fn: () => T): Promise<T> {
    return withRetryAndTimeout(() => {
      if (!requestId.trim()) {
        throw new IntegrationError({
          code: "request_id_required",
          provider: "fake",
          userMessage: "A club booking request ID is required.",
        });
      }
      const fingerprint = JSON.stringify([operation, ref]);
      const previous = writes.get(requestId);
      if (previous) {
        if (fingerprint !== previous.fingerprint) {
          throw new IntegrationError({
            code: "request_id_conflict",
            provider: "fake",
            userMessage: "This request ID was already used for another club operation.",
          });
        }
        return structuredClone(previous.result) as T;
      }
      const result = fn();
      writes.set(requestId, { fingerprint, result: structuredClone(result) });
      return result;
    }, options);
  }

  return {
    clubId,
    provider: "fake",
    capabilities,
    getAvailability({ startAt, endAt }) {
      return withRetryAndTimeout(() => {
        const start = Date.parse(startAt);
        const end = Date.parse(endAt);
        if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
          throw new IntegrationError({
            code: "invalid_availability_window",
            provider: "fake",
            userMessage: "A valid availability window is required.",
          });
        }
        return {
          status: "available",
          slots: [...inventory.values()]
            .filter((slot) => !occupiedSlots.has(slot.slotRef)
              && Date.parse(slot.startAt) >= start && Date.parse(slot.endAt) <= end)
            .map((slot) => structuredClone(slot)),
        };
      }, options);
    },
    hold(slotRef, requestId) {
      return write("hold", requestId, slotRef, () => {
        if (!capabilities.bookable || !capabilities.holds) return { status: "unsupported" };
        if (!inventory.has(slotRef) || occupiedSlots.has(slotRef)) return { status: "unavailable" };
        const holdRef = `hold_${randomUUID()}`;
        occupiedSlots.add(slotRef);
        holds.set(holdRef, slotRef);
        return { status: "held", holdRef };
      });
    },
    book(slotOrHoldRef, requestId) {
      return write("book", requestId, slotOrHoldRef, () => {
        if (!capabilities.bookable) return { status: "unsupported" };
        const heldSlotRef = holds.get(slotOrHoldRef);
        const slotRef = heldSlotRef ?? slotOrHoldRef;
        if (!inventory.has(slotRef) || (heldSlotRef === undefined && occupiedSlots.has(slotRef))) {
          return { status: "unavailable" };
        }
        const bookingRef = `booking_${randomUUID()}`;
        holds.delete(slotOrHoldRef);
        occupiedSlots.add(slotRef);
        bookings.set(bookingRef, slotRef);
        return { status: "booked", bookingRef };
      });
    },
    cancel(bookingRef, requestId) {
      return write("cancel", requestId, bookingRef, () => {
        if (!capabilities.bookable || !capabilities.cancellations) return { status: "unsupported" };
        const slotRef = bookings.get(bookingRef);
        if (slotRef === undefined) return { status: "unavailable" };
        bookings.delete(bookingRef);
        occupiedSlots.delete(slotRef);
        return { status: "cancelled", bookingRef };
      });
    },
  };
}
