import { randomUUID } from "node:crypto";
import { IntegrationError, withRetryAndTimeout } from "../resilience.js";
import type {
  ClubAdapter,
  ClubBooked,
  ClubCancelled,
  ClubCapabilities,
  ClubHeld,
  ClubHoldReleased,
  ClubProviderId,
  ClubSlot,
  ClubWriteFailure,
  ClubWriteOutcome,
} from "./types.js";

type ClubWriteResult = ClubHeld | ClubHoldReleased | ClubBooked | ClubCancelled | ClubWriteFailure;

export function createFakeClubAdapter(
  { clubId, slots, provider = "fake", capabilities: configured, ambiguousRequestIds = [], availabilityFault }: {
    clubId: string;
    slots: readonly ClubSlot[];
    provider?: ClubProviderId;
    capabilities?: Partial<ClubCapabilities>;
    ambiguousRequestIds?: readonly string[];
    availabilityFault?: "outage" | "timeout";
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
  const writes = new Map<string, { fingerprint: string; result: ClubWriteResult }>();
  const bookingOutcomes = new Map<string, ClubBooked | ClubCancelled>();
  const lostResponses = new Set(ambiguousRequestIds);
  const options = { provider };

  function write<T extends ClubWriteResult>(
    operation: string, requestId: string, ref: string, fn: () => T,
  ): Promise<ClubWriteOutcome<T>> {
    return withRetryAndTimeout(() => {
      if (!requestId.trim()) {
        throw new IntegrationError({
          code: "request_id_required",
          provider,
          userMessage: "A club booking request ID is required.",
        });
      }
      const fingerprint = JSON.stringify([operation, ref]);
      const previous = writes.get(requestId);
      if (previous) {
        if (fingerprint !== previous.fingerprint) {
          throw new IntegrationError({
            code: "request_id_conflict",
            provider,
            userMessage: "This request ID was already used for another club operation.",
          });
        }
      }
      const result = previous?.result ?? fn();
      if (!previous) {
        writes.set(requestId, { fingerprint, result });
        if (result.status === "booked" || result.status === "cancelled") {
          bookingOutcomes.set(result.bookingRef, result);
        }
      }
      if (lostResponses.has(requestId) && result.status !== "unsupported" && result.status !== "unavailable") {
        return { status: "ambiguous", reconciliationRequired: true };
      }
      return structuredClone(result) as T;
    }, options);
  }

  return {
    clubId,
    provider,
    capabilities,
    getAvailability({ startAt, endAt }) {
      return withRetryAndTimeout((signal) => {
        if (availabilityFault === "outage") {
          throw new IntegrationError({
            code: "club_unavailable",
            provider,
            userMessage: "The club booking service is temporarily unavailable.",
            retryable: true,
          });
        }
        if (availabilityFault === "timeout") {
          return new Promise<never>((_, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        }
        const start = Date.parse(startAt);
        const end = Date.parse(endAt);
        if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
          throw new IntegrationError({
            code: "invalid_availability_window",
            provider,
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
    releaseHold(holdRef, requestId) {
      const release = (): ClubHoldReleased | ClubWriteFailure => {
        if (!capabilities.bookable || !capabilities.holds) return { status: "unsupported" };
        const slotRef = holds.get(holdRef);
        if (slotRef === undefined) return { status: "unavailable" };
        holds.delete(holdRef);
        occupiedSlots.delete(slotRef);
        return { status: "released", holdRef };
      };
      return requestId === undefined ? withRetryAndTimeout(release, options) : write("release_hold", requestId, holdRef, release);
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
    reconcileOperation(ref) {
      return withRetryAndTimeout(() => {
        const result = "requestId" in ref ? writes.get(ref.requestId)?.result : bookingOutcomes.get(ref.bookingRef);
        return structuredClone(result ?? { status: "not_found" });
      }, options);
    },
  };
}
