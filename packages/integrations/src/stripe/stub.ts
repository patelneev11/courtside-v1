import { createHmac, timingSafeEqual } from "node:crypto";
import { assertTestModeKey, IntegrationError, withRetryAndTimeout } from "../resilience.js";
import type {
  StripeAdapter,
  StripeBookingPaymentInput,
  StripeClassBookingSplit,
  StripeCoachPayoutTransfer,
  StripeConnectAccountStatus,
  StripeConnectExpressAdapter,
  StripeOnboardingStatus,
  StripePaymentIntent,
  StripeSubscriptionStatus,
  StripeWebhookEvent,
  StripeWebSubscription,
} from "./types.js";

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

  function coachShare(gross: number, fee: number): number {
    requireAmount(gross);
    if (!Number.isSafeInteger(fee) || fee < 0 || fee >= gross) {
      fail("invalid_platform_fee", "The platform fee must be less than the total payment.");
    }
    return gross - fee;
  }

  function requireCallbackUrl(url: string): void {
    const parsed = URL.parse(url);
    if (!parsed || parsed.protocol !== "https:" || parsed.username || parsed.password) {
      fail("invalid_callback_url", "A valid HTTPS callback URL without credentials is required.");
    }
  }

  return { fail, read, write, id, requirePaymentMethodId, requireAmount, coachShare, requireCallbackUrl };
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
  setTestSubscriptionStatus(subscriptionId: string, status: StripeSubscriptionStatus): Promise<StripeWebSubscription>;
} {
  const { fail, read, write, id, requirePaymentMethodId, requireAmount, coachShare, requireCallbackUrl } =
    createTestOperations("stripe", testKey);
  const payments = new Map<string, StripePaymentIntent>();
  const refunds = new Map<string, number>();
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

  function getMutableSubscription(id: string) {
    const subscription = getSubscription(id);
    if (subscription.status === "canceled" || subscription.status === "incomplete_expired") {
      fail("invalid_subscription_state", "An ended subscription cannot be changed.");
    }
    return subscription;
  }

  function requirePriceId(priceId: string): void {
    if (!/^price_[A-Za-z0-9_]+$/.test(priceId)) fail("invalid_price_id", "A Stripe price ID is required.");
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
      ...split,
    };
    payments.set(intent.id, intent);
    return { ...intent };
  }

  return {
    createBookingPaymentIntent({ bookingId, customerId, currency, amountMinor, paymentMethodId }, key) {
      return write("booking", key, [bookingId, customerId, currency, amountMinor, paymentMethodId], () =>
        createPayment({ bookingId, customerId, currency, amountMinor, paymentMethodId }));
    },
    createClassBookingSplitPayment(input, key) {
      const { bookingId, classId, coachAccountId, platformFeeMinor, customerId, currency, amountMinor, paymentMethodId } = input;
      return write("class_booking", key, [
        bookingId, classId, coachAccountId, platformFeeMinor, customerId, currency, amountMinor, paymentMethodId,
      ], () => {
        if (!bookingId.trim() || !classId.trim() || !/^acct_[A-Za-z0-9_]+$/.test(coachAccountId)) {
          fail("invalid_class_booking", "A booking, class and connected coach account are required.");
        }
        const split = {
          bookingId, classId, coachAccountId, platformFeeMinor,
          coachPayoutMinor: coachShare(amountMinor, platformFeeMinor),
        };
        return { ...createPayment(input, split), ...split };
      });
    },
    capturePaymentIntent(paymentIntentId, key) {
      return write("capture", key, [paymentIntentId], () => {
        const payment = getPayment(paymentIntentId);
        if (payment.status !== "requires_capture") fail("invalid_payment_state", "The payment cannot be captured.");
        payment.status = "succeeded";
        return { ...payment };
      });
    },
    cancelPaymentIntent(paymentIntentId, key) {
      const cancel = () => {
        const payment = getPayment(paymentIntentId);
        if (payment.status === "succeeded") fail("invalid_payment_state", "The payment cannot be canceled.");
        payment.status = "canceled";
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
        subscriptions.set(subscriptionId, { id: subscriptionId, status: "incomplete", priceId, cancelAtPeriodEnd: false });
        return { id: sessionId, url: `https://stripe.test/${sessionId}`, subscriptionId };
      });
    },
    getSubscriptionStatus(subscriptionId) {
      return read(() => {
        const { id, status } = getSubscription(subscriptionId);
        return { id, status };
      });
    },
    cancelWebSubscription(subscriptionId, key, { cancelAtPeriodEnd = false } = {}) {
      return write("web_cancel", key, [subscriptionId, cancelAtPeriodEnd], () => {
        const subscription = getMutableSubscription(subscriptionId);
        if (!cancelAtPeriodEnd) subscription.status = "canceled";
        subscription.cancelAtPeriodEnd = cancelAtPeriodEnd;
        return { ...subscription };
      });
    },
    updateWebSubscriptionTier(subscriptionId, priceId, key) {
      return write("web_update_tier", key, [subscriptionId, priceId], () => {
        const subscription = getMutableSubscription(subscriptionId);
        requirePriceId(priceId);
        subscription.priceId = priceId;
        return { ...subscription };
      });
    },
    createBillingPortalSession({ customerId, returnUrl }, key) {
      return write("billing_portal", key, [customerId, returnUrl], () => {
        requireCustomerId(customerId);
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

export function createStripeConnectExpressTestStub(testKey: string): StripeConnectExpressAdapter & {
  setTestAccountPayoutsEnabled(accountId: string, enabled: boolean): Promise<void>;
  setTestAccountOnboardingStatus(accountId: string, status: StripeOnboardingStatus): Promise<void>;
} {
  const { fail, read, write, id, requireAmount, coachShare, requireCallbackUrl } =
    createTestOperations("stripe_connect", testKey);
  const accounts = new Map<string, StripeConnectAccountStatus>();
  const transfers = new Map<string, StripeCoachPayoutTransfer>();
  const paidClassPayments = new Set<string>();
  const reversedTransfers = new Set<string>();

  function getAccount(accountId: string) {
    return accounts.get(accountId) ?? fail("account_not_found", "The coach account was not found.");
  }

  return {
    createExpressAccount(coachId, key) {
      return write("create_account", key, [coachId], () => {
        const account: StripeConnectAccountStatus = {
          id: id("acct"), chargesEnabled: false, payoutsEnabled: false, detailsSubmitted: false,
          requirementsDue: ["individual.verification.document"], onboardingStatus: "not_started",
        };
        accounts.set(account.id, account);
        return structuredClone(account);
      });
    },
    createOnboardingLink(accountId, key, { returnUrl, refreshUrl } = {}) {
      return write("onboarding", key, [accountId, returnUrl, refreshUrl], () => {
        getAccount(accountId);
        if (returnUrl !== undefined) requireCallbackUrl(returnUrl);
        if (refreshUrl !== undefined) requireCallbackUrl(refreshUrl);
        return {
          url: `https://connect.stripe.test/${id("onboarding")}`,
          expiresAt: Math.floor(Date.now() / 1_000) + 300,
        };
      });
    },
    getAccountStatus(accountId) {
      return read(() => structuredClone(getAccount(accountId)));
    },
    setTestAccountPayoutsEnabled(accountId, enabled) {
      return read(() => {
        getAccount(accountId).payoutsEnabled = enabled;
      });
    },
    setTestAccountOnboardingStatus(accountId, status) {
      return read(() => {
        const account = getAccount(accountId);
        const complete = status === "complete";
        account.onboardingStatus = status;
        account.detailsSubmitted = complete;
        account.chargesEnabled = complete;
        account.payoutsEnabled = complete;
        account.requirementsDue = complete ? [] : ["individual.verification.document"];
      });
    },
    createCoachPayoutTransfer({ accountId, currency, amountMinor, classBooking }, key) {
      const source = classBooking && {
        bookingId: classBooking.bookingId, classId: classBooking.classId, paymentIntentId: classBooking.paymentIntentId,
        grossAmountMinor: classBooking.grossAmountMinor, platformFeeMinor: classBooking.platformFeeMinor,
      };
      return write("transfer", key, [accountId, currency, amountMinor, source], () => {
        if (!getAccount(accountId).payoutsEnabled) {
          fail("payouts_disabled", "The coach account is not enabled for payouts.");
        }
        requireAmount(amountMinor);
        if (source) {
          if (!source.bookingId.trim() || !source.classId.trim() || !/^pi_[A-Za-z0-9_]+$/.test(source.paymentIntentId)) {
            fail("invalid_class_booking", "A booking, class and payment intent are required.");
          }
          const expected = coachShare(source.grossAmountMinor, source.platformFeeMinor);
          if (amountMinor !== expected) fail("invalid_payout_amount", "The payout must match the coach share.");
          if (paidClassPayments.has(source.paymentIntentId)) {
            fail("payment_already_transferred", "The coach share has already been transferred.");
          }
          paidClassPayments.add(source.paymentIntentId);
        }
        const transfer = { id: id("tr"), accountId, currency, amountMinor, ...(source && { classBooking: source }) };
        transfers.set(transfer.id, transfer);
        return structuredClone(transfer);
      });
    },
    reverseCoachPayoutTransfer(transferId, key) {
      return write("transfer_reversal", key, [transferId], () => {
        const transfer = transfers.get(transferId) ?? fail("transfer_not_found", "The coach transfer was not found.");
        if (reversedTransfers.has(transferId)) fail("transfer_already_reversed", "The coach transfer was already reversed.");
        reversedTransfers.add(transferId);
        return { id: id("trr"), transferId, amountMinor: transfer.amountMinor, currency: transfer.currency };
      });
    },
  };
}
