import { describe, expect, it } from "vitest";
import { createStripeConnectExpressTestStub, createStripeTestStub } from "../src/index.js";

const key = "sk_test_fixture";
const returnUrl = "https://app.courtside.app/billing";
const coachId = "coach_fixture";
const customerId = "cus_fixture";
const starterPrice = "price_masters_monthly";
const upgradedPrice = "price_tour_pro_monthly";
const ownerMismatch = { code: "owner_mismatch" };

describe("Stripe phase 2 fixtures", () => {
  it("pays a captured class booking made by the standalone Connect fixture", async () => {
    const connect = createStripeConnectExpressTestStub(key);
    const { id: coachAccountId } = await connect.createExpressAccount(coachId, "account");
    await connect.setTestAccountOnboardingStatus(coachAccountId, "complete");
    const payment = await connect.payments.createClassBookingSplitPayment({
      bookingId: "booking", classId: "class", coachAccountId, customerId,
      amountMinor: 2_000, currency: "usd", paymentMethodId: "pm_fixture",
    }, "booking");
    const source = { sourcePaymentIntentId: payment.id, expectedCoachId: coachId };
    await expect(connect.createCoachPayoutTransfer(source, "payout"))
      .rejects.toMatchObject({ code: "invalid_payout_source" });
    await connect.payments.capturePaymentIntent(payment.id, "capture");
    await expect(connect.createCoachPayoutTransfer(source, "payout"))
      .resolves.toMatchObject({ accountId: coachAccountId, coachId, amountMinor: 1_800, currency: "usd" });
  });

  it("issues expiring Express links and exposes independent onboarding steps", async () => {
    const connect = createStripeConnectExpressTestStub(key);
    const { id } = await connect.createExpressAccount(coachId, "account");
    await expect(connect.getAccountStatus(id, coachId)).resolves.toMatchObject({
      coachId, onboardingStatus: "not_started", detailsSubmitted: false, requirementsDue: [expect.any(String)],
    });
    await expect(connect.getAccountStatus(id, "other")).rejects.toMatchObject(ownerMismatch);
    await expect(connect.createOnboardingLink(id, "other", "link")).rejects.toMatchObject(ownerMismatch);
    const callbacks = { returnUrl, refreshUrl: "https://coach.courtside.app/restart" };
    const link = await connect.createOnboardingLink(id, coachId, "link", callbacks);
    expect(link.expiresAt).toBeGreaterThan(Date.now() / 1_000);
    await expect(connect.createOnboardingLink(id, coachId, "link", callbacks)).resolves.toEqual(link);
    await expect(connect.createOnboardingLink(id, coachId, "link", {})).rejects.toMatchObject({ code: "idempotency_conflict" });
    for (const badUrl of ["", "https://courtside.app.evil.test/", "https://localhost/", "https://127.0.0.1/",
      "https://169.254.169.254/", "https://user:pass@courtside.app/", "https://10.0.0.1/"]) {
      await expect(connect.createOnboardingLink(id, coachId, "bad", { returnUrl: badUrl }))
        .rejects.toMatchObject({ code: "invalid_callback_url" });
      await expect(connect.createOnboardingLink(id, coachId, "bad", { refreshUrl: badUrl }))
        .rejects.toMatchObject({ code: "invalid_callback_url" });
    }
    await connect.setTestAccountOnboardingStatus(id, "in_progress");
    await expect(connect.getAccountStatus(id, coachId)).resolves.toMatchObject({ onboardingStatus: "in_progress", payoutsEnabled: false });
    await connect.setTestAccountOnboardingStatus(id, "complete");
    await expect(connect.getAccountStatus(id, coachId)).resolves.toMatchObject({
      onboardingStatus: "complete", detailsSubmitted: true, requirementsDue: [], chargesEnabled: true, payoutsEnabled: true,
    });
  });

  it("splits a captured class payment, refunds remaining funds and reverses the coach transfer", async () => {
    const stripe = createStripeTestStub(key);
    const connect = stripe.connect;
    const { id: coachAccountId } = await connect.createExpressAccount(coachId, "account");
    await connect.setTestAccountOnboardingStatus(coachAccountId, "complete");
    const input = { bookingId: "booking_fixture", classId: "class_fixture", coachAccountId,
      customerId, paymentMethodId: "pm_fixture", currency: "usd", amountMinor: 1_301 };
    await expect(stripe.createClassBookingSplitPayment({ ...input, coachAccountId: "acct_unknown" }, "bad"))
      .rejects.toMatchObject({ code: "invalid_class_booking" });
    await stripe.createWebSubscriptionCheckout({ customerId, priceId: upgradedPrice }, "unverified checkout");
    const payment = await stripe.createClassBookingSplitPayment(input, "book");
    expect(payment).toMatchObject({ platformFeeMinor: 130, coachPayoutMinor: 1_171, status: "requires_capture" });
    await expect(stripe.createClassBookingSplitPayment(input, "book")).resolves.toEqual(payment);
    await expect(stripe.refundPayment(payment.id, "premature")).rejects.toMatchObject({ code: "invalid_payment_state" });
    const payout = { sourcePaymentIntentId: payment.id, expectedCoachId: coachId };
    const invalidSource = { code: "invalid_payout_source" };
    await expect(connect.createCoachPayoutTransfer({ ...payout, sourcePaymentIntentId: "" }, "missing"))
      .rejects.toMatchObject(invalidSource);
    await expect(connect.createCoachPayoutTransfer(payout, "premature transfer")).rejects.toMatchObject(invalidSource);
    await stripe.capturePaymentIntent(payment.id, "capture");
    const source = { paymentIntentId: payment.id, bookingId: payment.bookingId, classId: payment.classId,
      grossAmountMinor: payment.amountMinor, platformFeeMinor: payment.platformFeeMinor };
    await expect(connect.createCoachPayoutTransfer({ ...payout, expectedCoachId: "other" }, "bad"))
      .rejects.toMatchObject(ownerMismatch);
    const forged = { ...payout, accountId: "acct_unknown", currency: "eur", amountMinor: 999, platformFeeMinor: 0 };
    const transfer = await connect.createCoachPayoutTransfer(forged, "pay");
    expect(transfer).toMatchObject({ accountId: coachAccountId, coachId, currency: "usd", amountMinor: 1_171, classBooking: source });
    await expect(connect.createCoachPayoutTransfer(payout, "pay")).resolves.toEqual(transfer);
    await expect(connect.createCoachPayoutTransfer(payout, "another")).rejects.toMatchObject({ code: "payment_already_transferred" });
    await expect(connect.reverseCoachPayoutTransfer(transfer.id, "other", "reverse")).rejects.toMatchObject(ownerMismatch);
    await expect(connect.reverseCoachPayoutTransfer(transfer.id, coachId, "no refund"))
      .rejects.toMatchObject({ code: "reversal_exceeds_refund" });

    const partialOptions = { amountMinor: 100, reason: "requested_by_customer" } as const;
    const partial = await stripe.refundPayment(payment.id, "partial", partialOptions);
    expect(partial).toMatchObject({ ...partialOptions, refundedAmountMinor: 100 });
    await expect(stripe.refundPayment(payment.id, "partial", partialOptions)).resolves.toEqual(partial);
    const reversePartial = () => connect.reverseCoachPayoutTransfer(transfer.id, coachId, "partial reverse", { amountMinor: 40 });
    const partiallyReversed = await reversePartial();
    expect(partiallyReversed).toMatchObject({ amountMinor: 40, reversedAmountMinor: 40 });
    await expect(reversePartial()).resolves.toEqual(partiallyReversed);
    await expect(connect.reverseCoachPayoutTransfer(transfer.id, coachId, "over reversal", { amountMinor: 51 }))
      .rejects.toMatchObject({ code: "reversal_exceeds_refund" });
    await expect(connect.reverseCoachPayoutTransfer(transfer.id, coachId, "remaining partial"))
      .resolves.toMatchObject({ amountMinor: 50, reversedAmountMinor: 90 });
    await expect(stripe.refundPayment(payment.id, "zero", { amountMinor: 0 }))
      .rejects.toMatchObject({ code: "invalid_amount" });
    await expect(stripe.refundPayment(payment.id, "over", { amountMinor: 1_202 }))
      .rejects.toMatchObject({ code: "refund_exceeds_payment" });
    await expect(stripe.refundPayment(payment.id, "class canceled", { reason: "class_canceled" }))
      .resolves.toMatchObject({ amountMinor: 1_201, refundedAmountMinor: 1_301, reason: "class_canceled" });
    await expect(connect.reverseCoachPayoutTransfer("", coachId, "missing")).rejects.toMatchObject({ code: "transfer_not_found" });
    const reversal = await connect.reverseCoachPayoutTransfer(transfer.id, coachId, "reverse");
    expect(reversal).toMatchObject({ transferId: transfer.id, amountMinor: 1_081, currency: "usd", reversedAmountMinor: 1_171 });
    await expect(connect.reverseCoachPayoutTransfer(transfer.id, coachId, "reverse")).resolves.toEqual(reversal);
    await expect(connect.reverseCoachPayoutTransfer(transfer.id, coachId, "another reversal"))
      .rejects.toMatchObject({ code: "transfer_already_reversed" });
    await connect.setTestCoachTier(coachAccountId, "tour_pro");
    const refunded = await stripe.createClassBookingSplitPayment(input, "tour pro");
    expect(refunded).toMatchObject({ platformFeeMinor: 0, coachPayoutMinor: 1_301 });
    await stripe.capturePaymentIntent(refunded.id, "tour capture");
    await stripe.refundPayment(refunded.id, "tour refund", { amountMinor: 1 });
    await expect(connect.createCoachPayoutTransfer({ ...payout, sourcePaymentIntentId: refunded.id }, "refunded"))
      .rejects.toMatchObject(invalidSource);
    const canceled = await stripe.createClassBookingSplitPayment(input, "canceled");
    await stripe.cancelPaymentIntent(canceled.id);
    await expect(connect.createCoachPayoutTransfer({ ...payout, sourcePaymentIntentId: canceled.id }, "canceled"))
      .rejects.toMatchObject(invalidSource);
  });

  it("changes tiers, supports both subscription cancellation modes, and opens a test portal", async () => {
    const stripe = createStripeTestStub(key);
    const checkout = () => stripe.createWebSubscriptionCheckout({ customerId, priceId: starterPrice }, "checkout");
    const { subscriptionId } = await checkout();
    await expect(stripe.getSubscriptionStatus(subscriptionId, "cus_other")).rejects.toMatchObject(ownerMismatch);
    await expect(stripe.updateWebSubscriptionTier(subscriptionId, "cus_other", upgradedPrice, "tier"))
      .rejects.toMatchObject(ownerMismatch);
    await expect(stripe.cancelWebSubscription(subscriptionId, "cus_other", "end")).rejects.toMatchObject(ownerMismatch);
    await expect(stripe.createBillingPortalSession({ customerId, returnUrl }, "cus_other", "portal"))
      .rejects.toMatchObject(ownerMismatch);
    await expect(stripe.createWebSubscriptionCheckout({ customerId, priceId: "price_unlisted" }, "unlisted"))
      .rejects.toMatchObject({ code: "invalid_price_id" });
    for (const status of ["trialing", "active", "past_due"] as const) {
      await stripe.setTestSubscriptionStatus(subscriptionId, status);
      await expect(stripe.getSubscriptionStatus(subscriptionId, customerId)).resolves.toEqual({ id: subscriptionId, status, customerId });
    }
    await expect(stripe.updateWebSubscriptionTier(subscriptionId, customerId, "price_unlisted", "tier"))
      .rejects.toMatchObject({ code: "invalid_price_id" });
    const updated = await stripe.updateWebSubscriptionTier(subscriptionId, customerId, upgradedPrice, "tier");
    expect(updated).toMatchObject({ customerId, priceId: upgradedPrice, cancelAtPeriodEnd: false, status: "past_due" });
    await expect(stripe.updateWebSubscriptionTier(subscriptionId, customerId, upgradedPrice, "tier")).resolves.toEqual(updated);
    await expect(stripe.cancelWebSubscription(subscriptionId, customerId, "end", { cancelAtPeriodEnd: true }))
      .resolves.toMatchObject({ cancelAtPeriodEnd: true, status: "past_due" });
    await expect(stripe.setTestSubscriptionStatus(subscriptionId, "canceled"))
      .resolves.toMatchObject({ cancelAtPeriodEnd: false, status: "canceled" });
    await expect(stripe.updateWebSubscriptionTier(subscriptionId, customerId, starterPrice, "closed"))
      .rejects.toMatchObject({ code: "invalid_subscription_state" });
    const immediate = await stripe.createWebSubscriptionCheckout({ customerId, priceId: starterPrice }, "another");
    await expect(stripe.cancelWebSubscription(immediate.subscriptionId, customerId, "now"))
      .resolves.toMatchObject({ status: "canceled", cancelAtPeriodEnd: false });
    await expect(stripe.createBillingPortalSession({ customerId, returnUrl: "https://example.test" }, customerId, "portal"))
      .rejects.toMatchObject({ code: "invalid_callback_url" });
    const portal = await stripe.createBillingPortalSession({ customerId, returnUrl }, customerId, "portal");
    expect(portal.url).toBe(`https://stripe.test/${portal.id}`);
    await expect(stripe.createBillingPortalSession({ customerId, returnUrl }, customerId, "portal")).resolves.toEqual(portal);
    await expect(checkout()).resolves.toMatchObject({ subscriptionId });
  });

  it.each(["incomplete_expired", "canceled"] as const)("rejects tier changes and cancellations for %s subscriptions", async (status) => {
    const stripe = createStripeTestStub(key);
    const { subscriptionId } = await stripe.createWebSubscriptionCheckout(
      { customerId, priceId: starterPrice }, "checkout",
    );
    await stripe.setTestSubscriptionStatus(subscriptionId, status);

    const error = { code: "invalid_subscription_state" };
    await expect(stripe.updateWebSubscriptionTier(subscriptionId, customerId, upgradedPrice, "tier")).rejects.toMatchObject(error);
    await expect(stripe.cancelWebSubscription(subscriptionId, customerId, "scheduled", { cancelAtPeriodEnd: true }))
      .rejects.toMatchObject(error);
    await expect(stripe.cancelWebSubscription(subscriptionId, customerId, "immediate")).rejects.toMatchObject(error);
    await expect(stripe.getSubscriptionStatus(subscriptionId, customerId)).resolves.toEqual({ id: subscriptionId, status, customerId });
  });
});
