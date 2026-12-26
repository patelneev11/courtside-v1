import { describe, expect, it } from "vitest";
import { createStripeConnectExpressTestStub, createStripeTestStub } from "../src/index.js";

const key = "sk_test_fixture";
const returnUrl = "https://courtside.example.test/billing";

describe("Stripe phase 2 fixtures", () => {
  it("issues expiring Express links and exposes independent onboarding steps", async () => {
    const connect = createStripeConnectExpressTestStub(key);
    const { id } = await connect.createExpressAccount("coach_fixture", "account");
    await expect(connect.getAccountStatus(id)).resolves.toMatchObject({
      onboardingStatus: "not_started", detailsSubmitted: false, requirementsDue: [expect.any(String)],
    });
    const callbacks = { returnUrl, refreshUrl: "https://courtside.example.test/restart" };
    const link = await connect.createOnboardingLink(id, "link", callbacks);
    expect(link.expiresAt).toBeGreaterThan(Date.now() / 1_000);
    await expect(connect.createOnboardingLink(id, "link", callbacks)).resolves.toEqual(link);
    await expect(connect.createOnboardingLink(id, "link", {})).rejects.toMatchObject({ code: "idempotency_conflict" });
    await expect(connect.createOnboardingLink(id, "bad", { returnUrl: "" }))
      .rejects.toMatchObject({ code: "invalid_callback_url" });
    await connect.setTestAccountOnboardingStatus(id, "in_progress");
    await expect(connect.getAccountStatus(id)).resolves.toMatchObject({ onboardingStatus: "in_progress", payoutsEnabled: false });
    await connect.setTestAccountOnboardingStatus(id, "complete");
    await expect(connect.getAccountStatus(id)).resolves.toMatchObject({
      onboardingStatus: "complete", detailsSubmitted: true, requirementsDue: [], chargesEnabled: true, payoutsEnabled: true,
    });
  });

  it("splits a captured class payment, refunds remaining funds and reverses the coach transfer", async () => {
    const stripe = createStripeTestStub(key);
    const connect = createStripeConnectExpressTestStub(key);
    const { id: coachAccountId } = await connect.createExpressAccount("coach_fixture", "account");
    await connect.setTestAccountOnboardingStatus(coachAccountId, "complete");
    const input = { bookingId: "booking_fixture", classId: "class_fixture", coachAccountId, platformFeeMinor: 301,
      customerId: "cus_fixture", paymentMethodId: "pm_fixture", currency: "usd", amountMinor: 1_301 };
    for (const platformFeeMinor of [-1, 0.5, input.amountMinor]) {
      await expect(stripe.createClassBookingSplitPayment({ ...input, platformFeeMinor }, "bad"))
        .rejects.toMatchObject({ code: "invalid_platform_fee" });
    }
    const payment = await stripe.createClassBookingSplitPayment(input, "book");
    expect(payment).toMatchObject({ platformFeeMinor: 301, coachPayoutMinor: 1_000, status: "requires_capture" });
    await expect(stripe.createClassBookingSplitPayment(input, "book")).resolves.toEqual(payment);
    await expect(stripe.refundPayment(payment.id, "premature")).rejects.toMatchObject({ code: "invalid_payment_state" });
    await stripe.capturePaymentIntent(payment.id, "capture");
    const source = { paymentIntentId: payment.id, bookingId: payment.bookingId, classId: payment.classId,
      grossAmountMinor: payment.amountMinor, platformFeeMinor: payment.platformFeeMinor };
    const payout = { accountId: coachAccountId, currency: payment.currency, amountMinor: payment.coachPayoutMinor,
      classBooking: source };
    await expect(connect.createCoachPayoutTransfer({ ...payout, amountMinor: 999 }, "bad"))
      .rejects.toMatchObject({ code: "invalid_payout_amount" });
    const transfer = await connect.createCoachPayoutTransfer(payout, "pay");
    expect(transfer).toMatchObject(payout);
    await expect(connect.createCoachPayoutTransfer(payout, "pay")).resolves.toEqual(transfer);
    await expect(connect.createCoachPayoutTransfer(payout, "another")).rejects.toMatchObject({ code: "payment_already_transferred" });

    const partialOptions = { amountMinor: 100, reason: "requested_by_customer" } as const;
    const partial = await stripe.refundPayment(payment.id, "partial", partialOptions);
    expect(partial).toMatchObject({ ...partialOptions, refundedAmountMinor: 100 });
    await expect(stripe.refundPayment(payment.id, "partial", partialOptions)).resolves.toEqual(partial);
    await expect(stripe.refundPayment(payment.id, "zero", { amountMinor: 0 }))
      .rejects.toMatchObject({ code: "invalid_amount" });
    await expect(stripe.refundPayment(payment.id, "over", { amountMinor: 1_202 }))
      .rejects.toMatchObject({ code: "refund_exceeds_payment" });
    await expect(stripe.refundPayment(payment.id, "class canceled", { reason: "class_canceled" }))
      .resolves.toMatchObject({ amountMinor: 1_201, refundedAmountMinor: 1_301, reason: "class_canceled" });
    await expect(connect.reverseCoachPayoutTransfer("", "missing")).rejects.toMatchObject({ code: "transfer_not_found" });
    const reversal = await connect.reverseCoachPayoutTransfer(transfer.id, "reverse");
    expect(reversal).toMatchObject({ transferId: transfer.id, amountMinor: 1_000, currency: "usd" });
    await expect(connect.reverseCoachPayoutTransfer(transfer.id, "reverse")).resolves.toEqual(reversal);
    await expect(connect.reverseCoachPayoutTransfer(transfer.id, "another reversal"))
      .rejects.toMatchObject({ code: "transfer_already_reversed" });
  });

  it("changes tiers, supports both subscription cancellation modes, and opens a test portal", async () => {
    const stripe = createStripeTestStub(key);
    const customerId = "cus_fixture";
    const checkout = () => stripe.createWebSubscriptionCheckout({ customerId, priceId: "price_starter" }, "checkout");
    const { subscriptionId } = await checkout();
    for (const status of ["trialing", "active", "past_due"] as const) {
      await stripe.setTestSubscriptionStatus(subscriptionId, status);
      await expect(stripe.getSubscriptionStatus(subscriptionId)).resolves.toEqual({ id: subscriptionId, status });
    }
    await expect(stripe.updateWebSubscriptionTier(subscriptionId, "", "tier"))
      .rejects.toMatchObject({ code: "invalid_price_id" });
    const updated = await stripe.updateWebSubscriptionTier(subscriptionId, "price_tour", "tier");
    expect(updated).toMatchObject({ priceId: "price_tour", cancelAtPeriodEnd: false, status: "past_due" });
    await expect(stripe.updateWebSubscriptionTier(subscriptionId, "price_tour", "tier")).resolves.toEqual(updated);
    await expect(stripe.cancelWebSubscription(subscriptionId, "end", { cancelAtPeriodEnd: true }))
      .resolves.toMatchObject({ cancelAtPeriodEnd: true, status: "past_due" });
    await expect(stripe.setTestSubscriptionStatus(subscriptionId, "canceled"))
      .resolves.toMatchObject({ cancelAtPeriodEnd: false, status: "canceled" });
    await expect(stripe.updateWebSubscriptionTier(subscriptionId, "price_starter", "closed"))
      .rejects.toMatchObject({ code: "invalid_subscription_state" });
    const immediate = await stripe.createWebSubscriptionCheckout({ customerId, priceId: "price_starter" }, "another");
    await expect(stripe.cancelWebSubscription(immediate.subscriptionId, "now"))
      .resolves.toMatchObject({ status: "canceled", cancelAtPeriodEnd: false });
    await expect(stripe.createBillingPortalSession({ customerId, returnUrl: "http://example.test" }, "portal"))
      .rejects.toMatchObject({ code: "invalid_callback_url" });
    const portal = await stripe.createBillingPortalSession({ customerId, returnUrl }, "portal");
    expect(portal.url).toBe(`https://stripe.test/${portal.id}`);
    await expect(stripe.createBillingPortalSession({ customerId, returnUrl }, "portal")).resolves.toEqual(portal);
    await expect(checkout()).resolves.toMatchObject({ subscriptionId });
  });

  it.each(["incomplete_expired", "canceled"] as const)("rejects tier changes and cancellations for %s subscriptions", async (status) => {
    const stripe = createStripeTestStub(key);
    const { subscriptionId } = await stripe.createWebSubscriptionCheckout(
      { customerId: "cus_fixture", priceId: "price_starter" }, "checkout",
    );
    await stripe.setTestSubscriptionStatus(subscriptionId, status);

    const error = { code: "invalid_subscription_state" };
    await expect(stripe.updateWebSubscriptionTier(subscriptionId, "price_tour", "tier")).rejects.toMatchObject(error);
    await expect(stripe.cancelWebSubscription(subscriptionId, "scheduled", { cancelAtPeriodEnd: true }))
      .rejects.toMatchObject(error);
    await expect(stripe.cancelWebSubscription(subscriptionId, "immediate")).rejects.toMatchObject(error);
    await expect(stripe.getSubscriptionStatus(subscriptionId)).resolves.toEqual({ id: subscriptionId, status });
  });
});
