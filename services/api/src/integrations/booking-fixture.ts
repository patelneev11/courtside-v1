import {
  createFakeClubAdapter, createStripeTestStub, type ClubAdapter, type StripeAdapter, type StripeBookingPaymentInput,
} from "@courtside/integrations";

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

export function delayedFixturePaymentAction(intentId: string) {
  return { clientSecret: `${intentId}_secret_fixture` };
}

export function createDelayedBookingFixture(): StripeAdapter {
  const stripe = createStripeTestStub("sk_test_courtside_fixture");
  const intents = new Map<string, string>();
  const internalId = (id: string) => intents.get(id) ?? id;
  const settle = (id: string) => stripe.capturePaymentIntent(internalId(id), `fixture-settle:${id}`);
  return {
    ...stripe,
    async createBookingPaymentIntent(input, key) {
      const intent = await stripe.createBookingPaymentIntent({ ...input, paymentMethodId: "pm_fixture" }, key);
      const publicId = `pi_${input.bookingId.replaceAll("-", "")}`;
      intents.set(publicId, intent.id);
      return { ...intent, id: publicId, status: "requires_action", client_secret: delayedFixturePaymentAction(publicId).clientSecret };
    },
    capturePaymentIntent: settle,
    cancelPaymentIntent: (id, key) => stripe.cancelPaymentIntent(internalId(id), key),
    async refundPayment(id, key) {
      await settle(id);
      const refund = await stripe.refundPayment(internalId(id), key);
      return { ...refund, id: `re_${id}`, paymentIntentId: id };
    },
  };
}

/** Local sandbox fixture that settles paid bookings immediately without an external Stripe webhook. */
export function createInstantBookingFixture(
  loadSettledPayment?: (id: string) => Promise<StripeBookingPaymentInput | undefined>,
): StripeAdapter {
  const stripe = createStripeTestStub("sk_test_courtside_fixture");
  const intents = new Map<string, string>();
  const internalId = (id: string) => intents.get(id) ?? id;
  return {
    ...stripe,
    async createBookingPaymentIntent(input, key) {
      const intent = await stripe.createBookingPaymentIntent({ ...input, paymentMethodId: "pm_fixture" }, key);
      const publicId = `pi_${input.bookingId.replaceAll("-", "")}`;
      intents.set(publicId, intent.id);
      return { ...intent, id: publicId };
    },
    capturePaymentIntent: (id, key) => stripe.capturePaymentIntent(internalId(id), key),
    cancelPaymentIntent: (id, key) => stripe.cancelPaymentIntent(internalId(id), key),
    async refundPayment(id, key, options) {
      if (!intents.has(id)) {
        const input = await loadSettledPayment?.(id);
        if (input) {
          const intent = await stripe.createBookingPaymentIntent({ ...input, paymentMethodId: "pm_fixture" }, `fixture-restore:${id}`);
          await stripe.capturePaymentIntent(intent.id, `fixture-restore-capture:${id}`);
          intents.set(id, intent.id);
        }
      }
      const refund = await stripe.refundPayment(internalId(id), key, options);
      return { ...refund, id: `re_${id}`, paymentIntentId: id };
    },
  };
}
