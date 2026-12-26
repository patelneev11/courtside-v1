import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createStripeConnectExpressTestStub, createStripeTestStub } from "../src/index.js";

const testKey = "sk_test_fixture";
const booking = { bookingId: "booking_1", amountMinor: 1501, currency: "usd" };

describe("Stripe test stubs", () => {
  it("requires test keys on both factories", () => {
    expect(() => createStripeTestStub("sk_live_fixture")).toThrow("test-mode");
    expect(() => createStripeConnectExpressTestStub("")).toThrow("test-mode");
  });

  it("authorizes, captures and refunds an in-person booking with idempotent results", async () => {
    const stripe = createStripeTestStub(testKey);
    const intent = await stripe.createBookingPaymentIntent(booking, "authorize");
    expect(intent).toMatchObject({ status: "requires_capture", amountMinor: 1501 });
    await expect(stripe.capturePaymentIntent(intent.id, "capture")).resolves.toMatchObject({
      status: "succeeded",
    });
    await expect(stripe.createBookingPaymentIntent(booking, "authorize")).resolves.toEqual(intent);
    await expect(stripe.createBookingPaymentIntent({ ...booking, amountMinor: 2000 }, "authorize"))
      .rejects.toMatchObject({ code: "idempotency_conflict" });
    const refund = await stripe.refundPayment(intent.id, "refund");
    expect(refund).toMatchObject({ paymentIntentId: intent.id, status: "succeeded" });
    await expect(stripe.refundPayment(intent.id, "refund")).resolves.toEqual(refund);
    await expect(stripe.refundPayment(intent.id, "duplicate")).rejects.toMatchObject({ code: "invalid_payment_state" });
  });

  it("splits the full amount across two distinct test links", async () => {
    const stripe = createStripeTestStub(testKey);
    const shares = await stripe.createDoublesSplitPaymentLinks(booking, "split");
    expect(shares.map(({ amountMinor }) => amountMinor)).toEqual([751, 750]);
    expect(shares[0].url).not.toEqual(shares[1].url);
    await expect(stripe.createDoublesSplitPaymentLinks({ ...booking, amountMinor: 1 }, "invalid"))
      .rejects.toMatchObject({ code: "invalid_amount" });
  });

  it("attaches provider IDs only and keeps web subscriptions on a separate path", async () => {
    const stripe = createStripeTestStub(testKey);
    await expect(stripe.attachSavedPaymentMethod("cus_fixture", "pm_fixture", "attach"))
      .resolves.toEqual({ customerId: "cus_fixture", paymentMethodId: "pm_fixture" });
    await expect(stripe.attachSavedPaymentMethod("cus_fixture", "not_a_provider_id", "invalid"))
      .rejects.toMatchObject({ code: "invalid_payment_method" });
    const checkout = await stripe.createWebSubscriptionCheckout({ customerId: "cus_fixture", priceId: "price_fixture" }, "web");
    expect(checkout.url).toContain("https://stripe.test/cs_");
    await expect(stripe.getSubscriptionStatus(checkout.subscriptionId)).resolves.toEqual({
      id: checkout.subscriptionId, status: "incomplete",
    });
    await expect(stripe.getSubscriptionStatus("missing")).rejects.toMatchObject({ code: "subscription_not_found" });
  });

  it("simulates Express onboarding, account status and idempotent coach transfers", async () => {
    const connect = createStripeConnectExpressTestStub(testKey);
    const account = await connect.createExpressAccount("coach_fixture", "express");
    expect(account).toMatchObject({ chargesEnabled: false, payoutsEnabled: false });
    await expect(connect.getAccountStatus(account.id)).resolves.toEqual(account);
    await expect(connect.createOnboardingLink(account.id, "onboard")).resolves.toMatchObject({
      url: expect.stringContaining("https://connect.stripe.test/"),
    });
    const amount = { accountId: account.id, currency: "usd", amountMinor: 1500 };
    const transfer = await connect.createCoachPayoutTransfer(amount, "payout");
    expect(transfer).toMatchObject(amount);
    await expect(connect.createCoachPayoutTransfer(amount, "payout")).resolves.toEqual(transfer);
    await expect(connect.getAccountStatus("missing")).rejects.toMatchObject({ code: "account_not_found" });
  });

  it("verifies Stripe signing against the raw body and rejects invalid or non-test events", async () => {
    const stripe = createStripeTestStub(testKey);
    const secret = "whsec_fixture";
    const event = { id: "evt_fixture", type: "payment_intent.succeeded", data: { object: {} }, livemode: false };
    const raw = JSON.stringify(event);
    const now = Math.floor(Date.now() / 1000);
    function sign(body: string, timestamp = now) {
      const digest = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
      return `t=${timestamp},v1=${digest}`;
    }

    await expect(stripe.verifyAndParseWebhookEvent(Buffer.from(raw), `${sign(raw)},v1=${"0".repeat(64)}`, secret))
      .resolves.toEqual(event);
    await expect(stripe.verifyAndParseWebhookEvent(raw + " ", sign(raw), secret))
      .rejects.toMatchObject({ code: "invalid_webhook_signature" });
    await expect(stripe.verifyAndParseWebhookEvent(raw, sign(raw, now - 301), secret))
      .rejects.toMatchObject({ code: "invalid_webhook_signature" });
    await expect(stripe.verifyAndParseWebhookEvent(raw, "", secret))
      .rejects.toMatchObject({ code: "invalid_webhook_signature" });
    await expect(stripe.verifyAndParseWebhookEvent("", sign(""), secret))
      .rejects.toMatchObject({ code: "invalid_webhook_event" });
    const live = JSON.stringify({ ...event, livemode: true });
    await expect(stripe.verifyAndParseWebhookEvent(live, sign(live), secret))
      .rejects.toMatchObject({ code: "invalid_webhook_event" });
  });
});
