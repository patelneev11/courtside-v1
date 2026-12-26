import { createStripeTestStub, type StripeAdapter } from "@courtside/integrations";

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
      if (result.status === "accepted" && result.event.type.startsWith("payment_intent.")) {
        const object = result.event.data.object;
        const id = typeof object.id === "string" ? intents.get(object.id) : undefined;
        if (id) {
          return { ...result, event: { ...result.event, data: {
            object: { ...object, id },
          } } };
        }
      }
      return result;
    },
    capturePaymentIntent: settle,
    async refundPayment(id, key) {
      await settle(id);
      return stripe.refundPayment(id, key);
    },
  };
}
