import { createHmac, timingSafeEqual } from "node:crypto";
import { assertTestModeKey, IntegrationError, withRetryAndTimeout } from "../resilience.js";
import type {
  StripeAdapter,
  StripeConnectAccountStatus,
  StripeConnectExpressAdapter,
  StripePaymentIntent,
  StripeWebhookEvent,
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

  return { fail, read, write, id, requirePaymentMethodId, requireAmount };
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

export function createStripeTestStub(testKey: string): StripeAdapter {
  const { fail, read, write, id, requirePaymentMethodId, requireAmount } = createTestOperations("stripe", testKey);
  const payments = new Map<string, StripePaymentIntent & { refunded?: boolean }>();
  const subscriptions = new Set<string>();
  const seenWebhookEvents = new Set<string>();

  function requireCustomerId(customerId: string): void {
    if (!customerId.trim()) fail("invalid_customer_id", "A Stripe customer ID is required.");
  }

  function getPayment(id: string) {
    return payments.get(id) ?? fail("payment_not_found", "The payment was not found.");
  }

  return {
    createBookingPaymentIntent({ bookingId, customerId, currency, amountMinor, paymentMethodId }, key) {
      return write("booking", key, [bookingId, customerId, currency, amountMinor, paymentMethodId], () => {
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
        payments.set(intent.id, intent);
        return { ...intent };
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
    refundPayment(paymentIntentId, key) {
      return write("refund", key, [paymentIntentId], () => {
        const payment = getPayment(paymentIntentId);
        if (payment.status !== "succeeded" || payment.refunded) {
          fail("invalid_payment_state", "The payment cannot be refunded.");
        }
        payment.refunded = true;
        return { id: id("re"), paymentIntentId, status: "succeeded" };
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
        const sessionId = id("cs");
        const subscriptionId = id("sub");
        subscriptions.add(subscriptionId);
        return { id: sessionId, url: `https://stripe.test/${sessionId}`, subscriptionId };
      });
    },
    getSubscriptionStatus(subscriptionId) {
      return read(() => {
        if (!subscriptions.has(subscriptionId)) fail("subscription_not_found", "The subscription was not found.");
        return { id: subscriptionId, status: "incomplete" };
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
        if (seenWebhookEvents.has(event.id)) {
          return { status: "ignored", eventId: event.id, reason: "duplicate" };
        }
        seenWebhookEvents.add(event.id);
        return { status: "accepted", event };
      });
    },
  };
}

export function createStripeConnectExpressTestStub(testKey: string): StripeConnectExpressAdapter & {
  setTestAccountPayoutsEnabled(accountId: string, enabled: boolean): Promise<void>;
} {
  const { fail, read, write, id, requireAmount } = createTestOperations("stripe_connect", testKey);
  const accounts = new Map<string, StripeConnectAccountStatus>();

  function getAccount(accountId: string) {
    return accounts.get(accountId) ?? fail("account_not_found", "The coach account was not found.");
  }

  return {
    createExpressAccount(coachId, key) {
      return write("create_account", key, [coachId], () => {
        const account = { id: id("acct"), chargesEnabled: false, payoutsEnabled: false };
        accounts.set(account.id, account);
        return { ...account };
      });
    },
    createOnboardingLink(accountId, key) {
      return write("onboarding", key, [accountId], () => {
        getAccount(accountId);
        return { url: `https://connect.stripe.test/${id("onboarding")}` };
      });
    },
    getAccountStatus(accountId) {
      return read(() => ({ ...getAccount(accountId) }));
    },
    setTestAccountPayoutsEnabled(accountId, enabled) {
      return read(() => {
        getAccount(accountId).payoutsEnabled = enabled;
      });
    },
    createCoachPayoutTransfer({ accountId, currency, amountMinor }, key) {
      return write("transfer", key, [accountId, currency, amountMinor], () => {
        if (!getAccount(accountId).payoutsEnabled) {
          fail("payouts_disabled", "The coach account is not enabled for payouts.");
        }
        requireAmount(amountMinor);
        return { id: id("tr"), accountId, currency, amountMinor };
      });
    },
  };
}
