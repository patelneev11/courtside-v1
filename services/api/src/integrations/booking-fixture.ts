import { createFakeClubAdapter, createStripeTestStub, type ClubAdapter, type StripeAdapter } from "@courtside/integrations";

export function createBookingClubFixture(options: Parameters<typeof createFakeClubAdapter>[0]): ClubAdapter {
  const adapter = createFakeClubAdapter(options);
  const maxDuration = options.slots.reduce((longest, slot) =>
    Math.max(longest, Date.parse(slot.endAt) - Date.parse(slot.startAt)), 0);
  return {
    ...adapter,
    async getAvailability({ startAt, endAt }) {
      const end = Date.parse(endAt);
      const widenedEndAt = new Date(Math.min(end + maxDuration, 8.64e15)).toISOString();
      const result = await adapter.getAvailability({ startAt, endAt: widenedEndAt });
      return result.status === "available"
        ? { ...result, slots: result.slots.filter((slot) => Date.parse(slot.startAt) < end) }
        : result;
    },
  };
}

export function createDelayedBookingFixture(): StripeAdapter {
  const stripe = createStripeTestStub("sk_test_courtside_fixture");
  const intents = new Map<string, string>();
  const settle = (id: string) => stripe.capturePaymentIntent(id, `fixture-settle:${id}`);
  return {
    ...stripe,
    async createBookingPaymentIntent(input, key) {
      const intent = await stripe.createBookingPaymentIntent({ ...input, paymentMethodId: "pm_fixture" }, key);
      const publicId = `pi_${Buffer.from(intent.id).toString("hex")}`;
      intents.set(publicId, intent.id);
      return { ...intent, status: "requires_action", client_secret: `${publicId}_secret_fixture` };
    },
    async verifyAndParseWebhookEvent(rawBody, signature, secret) {
      const result = await stripe.verifyAndParseWebhookEvent(rawBody, signature, secret);
      if (result.status !== "accepted") return result;
      const { event } = result;
      const field = event.type === "charge.refunded" ? "payment_intent"
        : event.type.startsWith("payment_intent.") ? "id" : undefined;
      if (!field) return result;
      const object = event.data.object;
      const publicId = object[field];
      const id = typeof publicId === "string" ? intents.get(publicId) : undefined;
      return id ? { ...result, event: { ...event, data: { object: { ...object, [field]: id } } } } : result;
    },
    capturePaymentIntent: settle,
    async refundPayment(id, key) {
      await settle(id);
      return stripe.refundPayment(id, key);
    },
  };
}
