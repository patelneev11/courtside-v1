import { createHmac, timingSafeEqual } from "node:crypto";
import { assertTestModeKey, IntegrationError, withRetryAndTimeout } from "../resilience.js";
import type {
  StripeAdapter,
  StripeBookingPaymentInput,
  StripeClassBookingSplit,
  StripeCoachTier,
  StripeCoachPayoutTransfer,
  StripeConnectAccountStatus,
  StripeConnectExpressAdapter,
  StripeOnboardingStatus,
  StripePaymentIntent,
  StripeSubscriptionStatus,
  StripeWebhookEvent,
  StripeWebSubscription,
} from "./types.js";

const webPriceIds = new Set([
  "price_masters_monthly", "price_masters_yearly", "price_grand_slam_monthly", "price_grand_slam_yearly",
  "price_tour_pro_monthly", "price_tour_pro_yearly",
]);
const redirectOrigins = new Set(["https://courtside.app", "https://app.courtside.app", "https://coach.courtside.app"]);

type StoredPayment = StripePaymentIntent & { split?: StripeClassBookingSplit };
type StoredAccount = { status: StripeConnectAccountStatus; tier: StripeCoachTier };

const supportedWebhookTypes = new Set([
  "payment_intent.amount_capturable_updated",
  "payment_intent.succeeded",
  "payment_intent.payment_failed",
  "payment_intent.canceled",
  "charge.refunded",
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.paid",
  "invoice.payment_failed",
  "account.updated",
]);

function createTestOperations(provider: "stripe" | "stripe_connect", testKey: string) {
  assertTestModeKey(testKey, "sk_test_", provider);
  let sequence = 0;
  const writes = new Map<string, { fingerprint: string; result: unknown }>();

  function fail(code: string, userMessage: string): never {
    throw new IntegrationError({ code, provider, userMessage });
  }

  function read<T>(fn: () => T): Promise<T> {
    return withRetryAndTimeout(fn, { provider });
  }

  function write<T>(operation: string, key: string, args: readonly unknown[], fn: () => T): Promise<T> {
    return read(() => {
      if (!key.trim()) fail("idempotency_key_required", "A request key is required.");
      const fingerprint = JSON.stringify([operation, ...args]);
      const previous = writes.get(key);
      if (previous) {
        if (previous.fingerprint !== fingerprint) {
          fail("idempotency_conflict", "This request key was already used for another payment operation.");
        }
        return structuredClone(previous.result) as T;
      }
      const result = fn();
      writes.set(key, { fingerprint, result: structuredClone(result) });
      return result;
    });
  }

  function id(prefix: string): string {
    return `${prefix}_test_stub_${++sequence}`;
  }

  function requirePaymentMethodId(paymentMethodId: string): void {
    if (!/^pm_[A-Za-z0-9_]+$/.test(paymentMethodId)) {
      fail("invalid_payment_method", "A Stripe payment method ID is required.");
    }
  }

  function requireAmount(amountMinor: number, minimum = 1): void {
    if (!Number.isSafeInteger(amountMinor) || amountMinor < minimum) {
      fail("invalid_amount", "Enter a valid payment amount in minor units.");
    }
  }

  function requireOwner(owner: string, expectedOwner: string): void {
    if (!expectedOwner || owner !== expectedOwner) fail("owner_mismatch", "This resource belongs to another account.");
  }

  function requireCallbackUrl(url: string): void {
    const parsed = URL.parse(url);
    if (!parsed || !redirectOrigins.has(parsed.origin) || parsed.username || parsed.password) {
      fail("invalid_callback_url", "A Courtside HTTPS callback URL without credentials is required.");
    }
  }

  return { fail, read, write, id, requirePaymentMethodId, requireAmount, requireOwner, requireCallbackUrl };
}

function isTestWebhookEvent(value: unknown): value is StripeWebhookEvent {
  if (typeof value !== "object" || value === null) return false;
  if (!("id" in value) || typeof value.id !== "string" || !value.id) return false;
  if (!("type" in value) || typeof value.type !== "string" || !value.type) return false;
  if (!("livemode" in value) || value.livemode !== false) return false;
  if (!("data" in value) || typeof value.data !== "object" || value.data === null) return false;
  return "object" in value.data && typeof value.data.object === "object"
    && value.data.object !== null && !Array.isArray(value.data.object);
}

export function createStripeTestStub(testKey: string): StripeAdapter & {
  connect: ReturnType<typeof createConnectStub>;
  setTestSubscriptionStatus(subscriptionId: string, status: StripeSubscriptionStatus): Promise<StripeWebSubscription>;
} {
  const { fail, read, write, id, requirePaymentMethodId, requireAmount, requireOwner, requireCallbackUrl } =
    createTestOperations("stripe", testKey);
  const payments = new Map<string, StoredPayment>();
  const refunds = new Map<string, number>();
  const accounts = new Map<string, StoredAccount>();
  const subscriptions = new Map<string, StripeWebSubscription>();

  function requireCustomerId(customerId: string): void {
    if (!/^cus_[A-Za-z0-9_]+$/.test(customerId)) {
      fail("invalid_customer_id", "A valid Stripe customer ID is required.");
    }
  }

  function getPayment(id: string) {
    return payments.get(id) ?? fail("payment_not_found", "The payment was not found.");
  }

  function getSubscription(id: string) {
    return subscriptions.get(id) ?? fail("subscription_not_found", "The subscription was not found.");
  }

  function getOwnedSubscription(id: string, expectedCustomerId: string) {
    const subscription = getSubscription(id);
    requireOwner(subscription.customerId, expectedCustomerId);
    return subscription;
  }

  function getMutableSubscription(id: string, expectedCustomerId: string) {
    const subscription = getOwnedSubscription(id, expectedCustomerId);
    if (subscription.status === "canceled" || subscription.status === "incomplete_expired") {
      fail("invalid_subscription_state", "An ended subscription cannot be changed.");
    }
    return subscription;
  }

  function requirePriceId(priceId: string): void {
    if (!webPriceIds.has(priceId)) fail("invalid_price_id", "A Courtside web tier price ID is required.");
  }

  function createPayment(
    { customerId, currency, amountMinor, paymentMethodId }: StripeBookingPaymentInput,
    split?: StripeClassBookingSplit,
  ): StripePaymentIntent {
    requireAmount(amountMinor);
    requireCustomerId(customerId);
    if (paymentMethodId !== undefined) requirePaymentMethodId(paymentMethodId);
    if (paymentMethodId === "pm_card_expired") fail("CARD_EXPIRED", "This card has expired. Use another card.");
    const paymentIntentId = id("pi");
    const intent: StripePaymentIntent = {
      id: paymentIntentId,
      customerId,
      currency,
      amountMinor,
      client_secret: `${paymentIntentId}_secret_fixture`,
      status: paymentMethodId === undefined ? "requires_payment_method" : "requires_capture",
    };
    payments.set(intent.id, { ...intent, split });
    return { ...intent };
  }

  return {
    connect: createConnectStub(testKey, accounts, payments, refunds),
    createBookingPaymentIntent({ bookingId, customerId, currency, amountMinor, paymentMethodId }, key) {
      return write("booking", key, [bookingId, customerId, currency, amountMinor, paymentMethodId], () =>
        createPayment({ bookingId, customerId, currency, amountMinor, paymentMethodId }));
    },
    createClassBookingSplitPayment(input, key) {
      const { bookingId, classId, coachAccountId, customerId, currency, amountMinor, paymentMethodId } = input;
      return write("class_booking", key, [
        bookingId, classId, coachAccountId, customerId, currency, amountMinor, paymentMethodId,
      ], () => {
        const coach = accounts.get(coachAccountId);
        if (!bookingId.trim() || !classId.trim() || !coach) {
          return fail("invalid_class_booking", "A booking, class and connected coach account are required.");
        }
        requireAmount(amountMinor);
        const platformFeeMinor = coach.tier === "tour_pro" ? 0 : Math.floor(amountMinor / 10);
        const split = {
          bookingId, classId, coachAccountId, platformFeeMinor,
          coachPayoutMinor: amountMinor - platformFeeMinor,
        };
        return { ...createPayment(input, split), ...split };
      });
    },
    capturePaymentIntent(paymentIntentId, key) {
      return write("capture", key, [paymentIntentId], () => {
        const { split, ...payment } = getPayment(paymentIntentId);
        if (payment.status !== "requires_capture") fail("invalid_payment_state", "The payment cannot be captured.");
        payment.status = "succeeded";
        payments.set(paymentIntentId, { ...payment, split });
        return { ...payment };
      });
    },
    cancelPaymentIntent(paymentIntentId, key) {
      const cancel = () => {
        const { split, ...payment } = getPayment(paymentIntentId);
        if (payment.status === "succeeded") fail("invalid_payment_state", "The payment cannot be canceled.");
        payment.status = "canceled";
        payments.set(paymentIntentId, { ...payment, split });
        return { ...payment };
      };
      return key === undefined ? read(cancel) : write("cancel", key, [paymentIntentId], cancel);
    },
    refundPayment(paymentIntentId, key, { amountMinor, reason } = {}) {
      return write("refund", key, [paymentIntentId, amountMinor, reason], () => {
        const payment = getPayment(paymentIntentId);
        const refunded = refunds.get(paymentIntentId) ?? 0;
        const remaining = payment.amountMinor - refunded;
        if (payment.status !== "succeeded" || remaining === 0) {
          fail("invalid_payment_state", "The payment cannot be refunded.");
        }
        const amount = amountMinor ?? remaining;
        requireAmount(amount);
        if (amount > remaining) fail("refund_exceeds_payment", "The refund exceeds the remaining payment balance.");
        const refundedAmountMinor = refunded + amount;
        refunds.set(paymentIntentId, refundedAmountMinor);
        return { id: id("re"), paymentIntentId, status: "succeeded", amountMinor: amount, refundedAmountMinor,
          ...(reason === undefined ? {} : { reason }) };
      });
    },
    createDoublesSplitPaymentLinks({ bookingId, currency, amountMinor }, key) {
      return write("split", key, [bookingId, currency, amountMinor], () => {
        requireAmount(amountMinor, 2);
        const firstShare = Math.ceil(amountMinor / 2);
        const link = (amountMinor: number) => {
          const paymentLinkId = id("plink");
          return { paymentLinkId, currency, amountMinor, url: `https://stripe.test/${paymentLinkId}` };
        };
        return [link(firstShare), link(amountMinor - firstShare)];
      });
    },
    attachSavedPaymentMethod(customerId, paymentMethodId, key) {
      return write("attach", key, [customerId, paymentMethodId], () => {
        requireCustomerId(customerId);
        requirePaymentMethodId(paymentMethodId);
        return { customerId, paymentMethodId };
      });
    },
    createWebSubscriptionCheckout({ customerId, priceId }, key) {
      return write("web_checkout", key, [customerId, priceId], () => {
        requireCustomerId(customerId);
        requirePriceId(priceId);
        const sessionId = id("cs");
        const subscriptionId = id("sub");
        subscriptions.set(subscriptionId, { id: subscriptionId, customerId, status: "incomplete", priceId, cancelAtPeriodEnd: false });
        return { id: sessionId, url: `https://stripe.test/${sessionId}`, subscriptionId };
      });
    },
    getSubscriptionStatus(subscriptionId, expectedCustomerId) {
      return read(() => {
        const { id, status, customerId } = getOwnedSubscription(subscriptionId, expectedCustomerId);
        return { id, status, customerId };
      });
    },
    cancelWebSubscription(subscriptionId, expectedCustomerId, key, { cancelAtPeriodEnd = false } = {}) {
      return write("web_cancel", key, [subscriptionId, expectedCustomerId, cancelAtPeriodEnd], () => {
        const subscription = getMutableSubscription(subscriptionId, expectedCustomerId);
        if (!cancelAtPeriodEnd) subscription.status = "canceled";
        subscription.cancelAtPeriodEnd = cancelAtPeriodEnd;
        return { ...subscription };
      });
    },
    updateWebSubscriptionTier(subscriptionId, expectedCustomerId, priceId, key) {
      return write("web_update_tier", key, [subscriptionId, expectedCustomerId, priceId], () => {
        const subscription = getMutableSubscription(subscriptionId, expectedCustomerId);
        requirePriceId(priceId);
        subscription.priceId = priceId;
        return { ...subscription };
      });
    },
    createBillingPortalSession({ customerId, returnUrl }, expectedCustomerId, key) {
      return write("billing_portal", key, [customerId, expectedCustomerId, returnUrl], () => {
        requireCustomerId(customerId);
        requireOwner(customerId, expectedCustomerId);
        requireCallbackUrl(returnUrl);
        const sessionId = id("bps");
        return { id: sessionId, url: `https://stripe.test/${sessionId}` };
      });
    },
    setTestSubscriptionStatus(subscriptionId, status) {
      return read(() => {
        const subscription = getSubscription(subscriptionId);
        subscription.status = status;
        if (status === "canceled") subscription.cancelAtPeriodEnd = false;
        return { ...subscription };
      });
    },
    verifyAndParseWebhookEvent(rawBody, signatureHeader, webhookSecret) {
      return read(() => {
        const parts = signatureHeader.split(",").map((part) => part.trim().split("="));
        const timestamp = parts.find(([key]) => key === "t")?.[1];
        if (!timestamp || !/^\d+$/.test(timestamp)
          || Math.abs(Date.now() / 1_000 - Number(timestamp)) > 300
          || !webhookSecret) {
          fail("invalid_webhook_signature", "The Stripe event signature could not be verified.");
        }
        const expected = createHmac("sha256", webhookSecret).update(`${timestamp}.`).update(rawBody).digest();
        const valid = parts.some(([key, value]) =>
          key === "v1" && value !== undefined && /^[0-9a-f]{64}$/i.test(value)
          && timingSafeEqual(expected, Buffer.from(value, "hex")),
        );
        if (!valid) fail("invalid_webhook_signature", "The Stripe event signature could not be verified.");

        let event: unknown;
        try {
          event = JSON.parse(typeof rawBody === "string" ? rawBody : Buffer.from(rawBody).toString("utf8"));
        } catch {
          return fail("invalid_webhook_event", "The Stripe event payload could not be read.");
        }
        if (!isTestWebhookEvent(event)) return fail("invalid_webhook_event", "A valid test-mode Stripe event is required.");
        if (!supportedWebhookTypes.has(event.type)) {
          return { status: "ignored", eventId: event.id, reason: "unknown_event" };
        }
        return { status: "accepted", event };
      });
    },
  };
}

export function createStripeConnectExpressTestStub(testKey: string) {
  assertTestModeKey(testKey, "sk_test_", "stripe_connect");
  const { connect, ...payments } = createStripeTestStub(testKey);
  return { ...connect, payments };
}

function createConnectStub(
  testKey: string,
  accounts: Map<string, StoredAccount>,
  payments: Map<string, StoredPayment>,
  refunds: Map<string, number>,
): StripeConnectExpressAdapter & {
  setTestAccountPayoutsEnabled(accountId: string, enabled: boolean): Promise<void>;
  setTestAccountOnboardingStatus(accountId: string, status: StripeOnboardingStatus): Promise<void>;
  setTestCoachTier(accountId: string, tier: StripeCoachTier): Promise<void>;
} {
  const { fail, read, write, id, requireAmount, requireOwner, requireCallbackUrl } =
    createTestOperations("stripe_connect", testKey);
  const transfers = new Map<string, StripeCoachPayoutTransfer>();
  const paidClassPayments = new Set<string>();

  function getAccount(accountId: string) {
    return accounts.get(accountId) ?? fail("account_not_found", "The coach account was not found.");
  }

  function getOwnedAccount(accountId: string, expectedCoachId: string) {
    const { status } = getAccount(accountId);
    requireOwner(status.coachId, expectedCoachId);
    return status;
  }

  return {
    createExpressAccount(coachId, key) {
      return write("create_account", key, [coachId], () => {
        if (!coachId.trim()) fail("invalid_coach_id", "A Courtside coach ID is required.");
        const account: StripeConnectAccountStatus = {
          id: id("acct"), coachId, chargesEnabled: false, payoutsEnabled: false, detailsSubmitted: false,
          requirementsDue: ["individual.verification.document"], onboardingStatus: "not_started",
        };
        accounts.set(account.id, { status: account, tier: "starter" });
        return structuredClone(account);
      });
    },
    createOnboardingLink(accountId, expectedCoachId, key, { returnUrl, refreshUrl } = {}) {
      return write("onboarding", key, [accountId, expectedCoachId, returnUrl, refreshUrl], () => {
        getOwnedAccount(accountId, expectedCoachId);
        if (returnUrl !== undefined) requireCallbackUrl(returnUrl);
        if (refreshUrl !== undefined) requireCallbackUrl(refreshUrl);
        return {
          url: `https://connect.stripe.test/${id("onboarding")}`,
          expiresAt: Math.floor(Date.now() / 1_000) + 300,
        };
      });
    },
    getAccountStatus(accountId, expectedCoachId) {
      return read(() => structuredClone(getOwnedAccount(accountId, expectedCoachId)));
    },
    setTestAccountPayoutsEnabled(accountId, enabled) {
      return read(() => {
        getAccount(accountId).status.payoutsEnabled = enabled;
      });
    },
    setTestAccountOnboardingStatus(accountId, status) {
      return read(() => {
        const account = getAccount(accountId).status;
        const complete = status === "complete";
        account.onboardingStatus = status;
        account.detailsSubmitted = complete;
        account.chargesEnabled = complete;
        account.payoutsEnabled = complete;
        account.requirementsDue = complete ? [] : ["individual.verification.document"];
      });
    },
    setTestCoachTier(accountId, tier) {
      return read(() => { getAccount(accountId).tier = tier; });
    },
    createCoachPayoutTransfer({ sourcePaymentIntentId, expectedCoachId }, key) {
      return write("transfer", key, [sourcePaymentIntentId, expectedCoachId], () => {
        const payment = payments.get(sourcePaymentIntentId);
        if (!payment?.split) return fail("invalid_payout_source", "A class booking payment is required.");
        const { coachAccountId, bookingId, classId, platformFeeMinor, coachPayoutMinor } = payment.split;
        const account = getOwnedAccount(coachAccountId, expectedCoachId);
        if (payment.status !== "succeeded" || (refunds.get(payment.id) ?? 0) > 0) {
          fail("invalid_payout_source", "The class booking payment must be captured and unrefunded.");
        }
        if (!account.payoutsEnabled) {
          fail("payouts_disabled", "The coach account is not enabled for payouts.");
        }
        if (paidClassPayments.has(payment.id)) {
          fail("payment_already_transferred", "The coach share has already been transferred.");
        }
        paidClassPayments.add(payment.id);
        const transfer = {
          id: id("tr"), accountId: account.id, coachId: account.coachId, currency: payment.currency,
          amountMinor: coachPayoutMinor, reversedAmountMinor: 0,
          classBooking: { paymentIntentId: payment.id, bookingId, classId, grossAmountMinor: payment.amountMinor, platformFeeMinor },
        };
        transfers.set(transfer.id, transfer);
        return structuredClone(transfer);
      });
    },
    reverseCoachPayoutTransfer(transferId, expectedCoachId, key, { amountMinor } = {}) {
      return write("transfer_reversal", key, [transferId, expectedCoachId, amountMinor], () => {
        const transfer = transfers.get(transferId) ?? fail("transfer_not_found", "The coach transfer was not found.");
        requireOwner(transfer.coachId, expectedCoachId);
        if (transfer.reversedAmountMinor === transfer.amountMinor) {
          fail("transfer_already_reversed", "The coach transfer was already reversed.");
        }
        const { paymentIntentId, grossAmountMinor } = transfer.classBooking;
        const refunded = refunds.get(paymentIntentId) ?? 0;
        const limit = Number(BigInt(refunded) * BigInt(transfer.amountMinor) / BigInt(grossAmountMinor));
        const remaining = limit - transfer.reversedAmountMinor;
        if (remaining <= 0) fail("reversal_exceeds_refund", "No additional refunded coach share is available to reverse.");
        const amount = amountMinor ?? remaining;
        requireAmount(amount);
        if (amount > remaining) fail("reversal_exceeds_refund", "The reversal exceeds the refunded coach share.");
        transfer.reversedAmountMinor += amount;
        return { id: id("trr"), transferId, amountMinor: amount, currency: transfer.currency,
          reversedAmountMinor: transfer.reversedAmountMinor };
      });
    },
  };
}
