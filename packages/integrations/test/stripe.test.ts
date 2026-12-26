import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createStripeConnectExpressTestStub, createStripeTestStub } from "../src/index.js";
import type { StripeWebhookOutcome } from "../src/index.js";

const testKey = "sk_test_fixture";
const booking = { bookingId: "booking_1", customerId: "cus_fixture", amountMinor: 1501, currency: "usd" };
const authorizedBooking = { ...booking, paymentMethodId: "pm_fixture" };

describe("Stripe test stubs", () => {
  it("requires test keys on both factories", () => {
    expect(() => createStripeTestStub("sk_live_fixture")).toThrow("test-mode");
    expect(() => createStripeConnectExpressTestStub("")).toThrow("test-mode");
  });

  it("authorizes, captures and refunds an in-person booking with idempotent results", async () => {
    const stripe = createStripeTestStub(testKey);
    const intent = await stripe.createBookingPaymentIntent(authorizedBooking, "authorize");
    expect(intent).toMatchObject({ status: "requires_capture", amountMinor: 1501 });
    await expect(stripe.capturePaymentIntent(intent.id, "capture")).resolves.toMatchObject({
      status: "succeeded",
    });
    await expect(stripe.createBookingPaymentIntent(authorizedBooking, "authorize")).resolves.toEqual(intent);
    await expect(stripe.createBookingPaymentIntent({ ...authorizedBooking, amountMinor: 2000 }, "authorize"))
      .rejects.toMatchObject({ code: "idempotency_conflict" });
    const refund = await stripe.refundPayment(intent.id, "refund");
    expect(refund).toMatchObject({ paymentIntentId: intent.id, status: "succeeded" });
    await expect(stripe.refundPayment(intent.id, "refund")).resolves.toEqual(refund);
    await expect(stripe.refundPayment(intent.id, "duplicate")).rejects.toMatchObject({ code: "invalid_payment_state" });
    await expect(stripe.cancelPaymentIntent(intent.id)).rejects.toMatchObject({ code: "invalid_payment_state" });
  });

  it("links a payment-method-less intent to the customer without authorizing it", async () => {
    const stripe = createStripeTestStub(testKey);
    const intent = await stripe.createBookingPaymentIntent(booking, "prepare");
    expect(intent).toMatchObject({
      customerId: booking.customerId, client_secret: `${intent.id}_secret_fixture`, status: "requires_payment_method",
    });
    await expect(stripe.capturePaymentIntent(intent.id, "capture")).rejects.toMatchObject({ code: "invalid_payment_state" });
    await expect(stripe.cancelPaymentIntent(intent.id)).resolves.toMatchObject({ status: "canceled" });
  });

  it("voids an uncaptured card hold idempotently and prevents capture after voiding", async () => {
    const stripe = createStripeTestStub(testKey);
    const intent = await stripe.createBookingPaymentIntent(authorizedBooking, "authorize");
    const cancelled = await stripe.cancelPaymentIntent(intent.id, "void");
    expect(cancelled).toMatchObject({ id: intent.id, status: "canceled" });
    await expect(stripe.cancelPaymentIntent(intent.id, "void")).resolves.toEqual(cancelled);
    await expect(stripe.capturePaymentIntent(intent.id, "capture")).rejects.toMatchObject({ code: "invalid_payment_state" });
    await expect(stripe.cancelPaymentIntent("missing")).rejects.toMatchObject({ code: "payment_not_found" });
  });

  it("rejects invalid customer IDs and expired-card fixtures without retrying", async () => {
    const stripe = createStripeTestStub(testKey);
    for (const customerId of ["", " ", "not_a_customer_id", "cus_", "cus_fixture with spaces"]) {
      await expect(stripe.createBookingPaymentIntent({ ...booking, customerId }, "invalid"))
        .rejects.toMatchObject({ code: "invalid_customer_id", retryable: false });
      await expect(stripe.attachSavedPaymentMethod(customerId, "pm_fixture", "attach"))
        .rejects.toMatchObject({ code: "invalid_customer_id", retryable: false });
      await expect(stripe.createWebSubscriptionCheckout({ customerId, priceId: "price_fixture" }, "web"))
        .rejects.toMatchObject({ code: "invalid_customer_id", retryable: false });
    }
    await expect(stripe.createBookingPaymentIntent({ ...booking, paymentMethodId: "pm_card_expired" }, "expired"))
      .rejects.toMatchObject({ code: "CARD_EXPIRED", retryable: false });
  });

  it("splits the full amount across two distinct test links", async () => {
    const stripe = createStripeTestStub(testKey);
    const shares = await stripe.createDoublesSplitPaymentLinks(booking, "split");
    expect(shares.map(({ amountMinor }) => amountMinor)).toEqual([751, 750]);
    expect(shares[0].url).not.toEqual(shares[1].url);
    expect(shares[0].paymentLinkId).not.toEqual(shares[1].paymentLinkId);
    for (const share of shares) expect(share.url).toBe(`https://stripe.test/${share.paymentLinkId}`);
    await expect(stripe.createDoublesSplitPaymentLinks(booking, "split")).resolves.toEqual(shares);
    await expect(stripe.createDoublesSplitPaymentLinks({ ...booking, amountMinor: 1 }, "invalid"))
      .rejects.toMatchObject({ code: "invalid_amount" });
  });

  it("attaches provider IDs only and keeps web subscriptions on a separate path", async () => {
    const stripe = createStripeTestStub(testKey);
    await expect(stripe.attachSavedPaymentMethod("cus_fixture", "pm_fixture", "attach"))
      .resolves.toEqual({ customerId: "cus_fixture", paymentMethodId: "pm_fixture" });
    await expect(stripe.attachSavedPaymentMethod("cus_fixture", "not_a_provider_id", "invalid"))
      .rejects.toMatchObject({ code: "invalid_payment_method" });
    const checkout = await stripe.createWebSubscriptionCheckout({ customerId: "cus_fixture", priceId: "price_masters_monthly" }, "web");
    expect(checkout.url).toContain("https://stripe.test/cs_");
    await expect(stripe.getSubscriptionStatus(checkout.subscriptionId, "cus_fixture")).resolves.toEqual({
      id: checkout.subscriptionId, status: "incomplete", customerId: "cus_fixture",
    });
    await expect(stripe.getSubscriptionStatus("missing", "cus_fixture")).rejects.toMatchObject({ code: "subscription_not_found" });
  });

  it("simulates Express onboarding, account status and idempotent coach transfers", async () => {
    const stripe = createStripeTestStub(testKey);
    const connect = stripe.connect;
    const coachId = "coach_fixture";
    const account = await connect.createExpressAccount(coachId, "express");
    expect(account).toMatchObject({ chargesEnabled: false, payoutsEnabled: false });
    await expect(connect.getAccountStatus(account.id, coachId)).resolves.toEqual(account);
    await expect(connect.createOnboardingLink(account.id, coachId, "onboard")).resolves.toMatchObject({
      url: expect.stringContaining("https://connect.stripe.test/"),
    });
    const payment = await stripe.createClassBookingSplitPayment({
      ...authorizedBooking, classId: "class_fixture", coachAccountId: account.id,
    }, "class");
    await stripe.capturePaymentIntent(payment.id, "capture");
    const source = { sourcePaymentIntentId: payment.id, expectedCoachId: coachId };
    await expect(connect.createCoachPayoutTransfer(source, "payout"))
      .rejects.toMatchObject({ code: "payouts_disabled", retryable: false });
    await connect.setTestAccountPayoutsEnabled(account.id, true);
    await expect(connect.getAccountStatus(account.id, coachId)).resolves.toMatchObject({ payoutsEnabled: true });
    const transfer = await connect.createCoachPayoutTransfer(source, "payout");
    expect(transfer).toMatchObject({ accountId: account.id, currency: "usd", amountMinor: 1351 });
    await expect(connect.createCoachPayoutTransfer(source, "payout")).resolves.toEqual(transfer);
    await expect(connect.getAccountStatus("missing", coachId)).rejects.toMatchObject({ code: "account_not_found" });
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
      .resolves.toEqual({ status: "accepted", event });
    const unknown = { ...event, id: "evt_unknown", type: "unsupported.event" };
    const unknownRaw = JSON.stringify(unknown);
    await expect(stripe.verifyAndParseWebhookEvent(unknownRaw, sign(unknownRaw), secret))
      .resolves.toEqual({ status: "ignored", eventId: unknown.id, reason: "unknown_event" });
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

  it("re-parses redeliveries and leaves deduplication to the caller after a successful commit", async () => {
    const stripe = createStripeTestStub(testKey);
    const secret = "whsec_fixture";
    const event = { id: "evt_redelivery", type: "payment_intent.succeeded", data: { object: {} }, livemode: false };
    const raw = JSON.stringify(event);
    const timestamp = Math.floor(Date.now() / 1000);
    const digest = createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest("hex");
    const signature = `t=${timestamp},v1=${digest}`;
    const committedEventIds = new Set<string>();
    function processWithFixtureStore(outcome: StripeWebhookOutcome, failCommit = false) {
      if (outcome.status !== "accepted") throw new Error("Expected an accepted event");
      if (committedEventIds.has(outcome.event.id)) return "already_committed";
      if (failCommit) throw new Error("Fixture commit failed");
      committedEventIds.add(outcome.event.id);
      return "committed";
    }

    const first = await stripe.verifyAndParseWebhookEvent(raw, signature, secret);
    expect(() => processWithFixtureStore(first, true)).toThrow("Fixture commit failed");
    const retry = await stripe.verifyAndParseWebhookEvent(raw, signature, secret);
    expect(retry).toEqual({ status: "accepted", event });
    expect(processWithFixtureStore(retry)).toBe("committed");
    for (const adapter of [stripe, createStripeTestStub(testKey)]) {
      const duplicate = await adapter.verifyAndParseWebhookEvent(raw, signature, secret);
      expect(duplicate).toEqual({ status: "accepted", event });
      expect(processWithFixtureStore(duplicate)).toBe("already_committed");
    }
  });
});
