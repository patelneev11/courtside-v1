import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type {
  ClubAdapter, ClubAvailabilityWindow, ClubBooked, ClubCancelled, ClubHeld, ClubReconciliationResult, ClubSlot,
  ClubWriteOutcome, StripeAdapter, StripePaymentIntent, StripeWebhookEvent,
} from "./types.js";

export function httpsBookingUrl(value: string) {
  if (!value.startsWith("https://") || new URL(value).protocol !== "https:") throw new Error("HTTPS booking URL required");
  return value;
}

export function createSandboxClub(clubId: string, slots: readonly ClubSlot[] = [], externalUrl?: string): ClubAdapter {
  const external = externalUrl === undefined ? null : httpsBookingUrl(externalUrl);
  const held = new Map<string, string>();
  const booked = new Map<string, string>();
  const requests = new Map<string, ClubReconciliationResult>();
  const bookedRefs = new Map<string, ClubReconciliationResult>();
  const isLive = (slot: ClubSlot) => Date.parse(slot.endAt) > Date.now();
  const occupied = (slotRef: string) => [...held.values(), ...booked.values()].includes(slotRef);

  function write<T extends ClubHeld | ClubBooked | ClubCancelled>(
    operation: string, id: string, perform: () => ClubWriteOutcome<T>,
  ): ClubWriteOutcome<T> {
    const key = `${operation}:${id}`;
    const previous = requests.get(key);
    if (previous) return previous as ClubWriteOutcome<T>;
    const result = perform();
    requests.set(key, result);
    requests.set(id, result);
    if (result.status === "booked" || result.status === "cancelled") bookedRefs.set(result.bookingRef, result);
    return result;
  }

  return {
    clubId,
    provider: external ? "deep_link" : "fake",
    capabilities: { bookable: !external, holds: !external, cancellations: !external, webhooks: false },
    async getAvailability({ startAt, endAt }: ClubAvailabilityWindow) {
      if (external) return { status: "deep_link", deepLinkUrl: external, collectsPayment: false, providesConfirmation: false };
      return { status: "available", slots: slots.filter((slot) =>
        isLive(slot) && Date.parse(slot.startAt) >= Date.parse(startAt) && Date.parse(slot.startAt) < Date.parse(endAt)
        && !occupied(slot.slotRef)) };
    },
    async hold(slotRef, requestId) {
      return write<ClubHeld>("hold", requestId, () => {
        if (external) return { status: "unsupported" };
        if (!slots.some((slot) => slot.slotRef === slotRef && isLive(slot)) || occupied(slotRef)) return { status: "unavailable" };
        const holdRef = `hold_${randomUUID()}`;
        held.set(holdRef, slotRef);
        return { status: "held", holdRef };
      });
    },
    async book(ref, requestId) {
      return write<ClubBooked>("book", requestId, () => {
        if (external) return { status: "unsupported" };
        const heldSlot = held.get(ref);
        const slotRef = heldSlot ?? ref;
        if (!slots.some((slot) => slot.slotRef === slotRef && isLive(slot)) || (!heldSlot && occupied(slotRef))) {
          return { status: "unavailable" };
        }
        const bookingRef = `booking_${randomUUID()}`;
        held.delete(ref);
        booked.set(bookingRef, slotRef);
        return { status: "booked", bookingRef };
      });
    },
    async cancel(bookingRef, requestId) {
      return write<ClubCancelled>("cancel", requestId, () => {
        if (external) return { status: "unsupported" };
        if (!booked.delete(bookingRef)) return { status: "unavailable" };
        return { status: "cancelled", bookingRef };
      });
    },
    async reconcileOperation(ref) {
      return ("requestId" in ref ? requests.get(ref.requestId) : bookedRefs.get(ref.bookingRef)) ?? { status: "not_found" };
    },
  };
}

const paymentEvents = new Set([
  "payment_intent.amount_capturable_updated", "payment_intent.succeeded", "payment_intent.payment_failed",
  "payment_intent.canceled", "charge.refunded",
]);

function sandboxError(code: string): never {
  throw Object.assign(new Error(code), { code });
}

function testEvent(value: unknown): value is StripeWebhookEvent {
  if (!value || typeof value !== "object") return false;
  const event = value as Partial<StripeWebhookEvent>;
  return typeof event.id === "string" && !!event.id && typeof event.type === "string" && !!event.type
    && event.livemode === false && !!event.data?.object && typeof event.data.object === "object"
    && !Array.isArray(event.data.object);
}

export function createSandboxStripe(): StripeAdapter {
  const payments = new Map<string, StripePaymentIntent>();
  const refunds = new Set<string>();
  const writes = new Map<string, { fingerprint: string; result: unknown }>();

  function write<T>(key: string, fingerprint: unknown[], perform: () => T): T {
    const signature = JSON.stringify(fingerprint);
    const previous = writes.get(key);
    if (previous) {
      if (previous.fingerprint !== signature) sandboxError("idempotency_conflict");
      return structuredClone(previous.result) as T;
    }
    const result = perform();
    writes.set(key, { fingerprint: signature, result: structuredClone(result) });
    return structuredClone(result);
  }

  function intent(id: string) {
    const payment = payments.get(id);
    if (!payment) return sandboxError("payment_not_found");
    return payment;
  }

  async function unsupported(): Promise<never> {
    return sandboxError("unsupported_sandbox_operation");
  }

  return {
    async createBookingPaymentIntent({ bookingId, customerId, currency, amountMinor, paymentMethodId }, key) {
      return write(key, ["create", bookingId, customerId, currency, amountMinor, paymentMethodId], () => {
        const id = `pi_sandbox_${randomUUID()}`;
        const payment: StripePaymentIntent = {
          id, customerId, currency, amountMinor, client_secret: `${id}_secret_${randomUUID()}`, status: "requires_capture",
        };
        payments.set(id, payment);
        return payment;
      });
    },
    async capturePaymentIntent(id, key) {
      return write(key, ["capture", id], () => {
        const payment = intent(id);
        if (payment.status !== "requires_capture") return sandboxError("invalid_payment_state");
        payment.status = "succeeded";
        return payment;
      });
    },
    async cancelPaymentIntent(id, key = `cancel:${id}`) {
      return write(key, ["cancel", id], () => {
        const payment = intent(id);
        if (payment.status === "succeeded") return sandboxError("invalid_payment_state");
        payment.status = "canceled";
        return payment;
      });
    },
    async refundPayment(id, key) {
      return write(key, ["refund", id], () => {
        if (intent(id).status !== "succeeded" || refunds.has(id)) return sandboxError("invalid_payment_state");
        refunds.add(id);
        return { id: `re_sandbox_${randomUUID()}`, paymentIntentId: id, status: "succeeded" as const };
      });
    },
    createDoublesSplitPaymentLinks: unsupported,
    attachSavedPaymentMethod: unsupported,
    createWebSubscriptionCheckout: unsupported,
    getSubscriptionStatus: unsupported,
    async verifyAndParseWebhookEvent(rawBody, header, secret) {
      const fields = header.split(",").map((field) => field.trim().split("="));
      const timestamp = fields.find(([name]) => name === "t")?.[1];
      if (!secret || !timestamp || !/^\d+$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) {
        return sandboxError("invalid_webhook_signature");
      }
      const expected = createHmac("sha256", secret).update(`${timestamp}.`).update(rawBody).digest();
      if (!fields.some(([name, value]) => name === "v1" && /^[0-9a-f]{64}$/i.test(value ?? "")
        && timingSafeEqual(expected, Buffer.from(value, "hex")))) return sandboxError("invalid_webhook_signature");
      let event: unknown;
      try {
        event = JSON.parse(Buffer.from(rawBody).toString("utf8")) as unknown;
      } catch {
        return sandboxError("invalid_webhook_event");
      }
      if (!testEvent(event)) return sandboxError("invalid_webhook_event");
      return paymentEvents.has(event.type) ? { status: "accepted", event }
        : { status: "ignored", eventId: event.id, reason: "unknown_event" };
    },
  };
}
