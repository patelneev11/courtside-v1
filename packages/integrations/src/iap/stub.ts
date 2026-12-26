import { createHmac, timingSafeEqual } from "node:crypto";
import { IntegrationError, withRetryAndTimeout } from "../resilience.js";
import type {
  AppleIapAdapter,
  AppleSubscription,
  GooglePlayBillingAdapter,
  GooglePlaySubscription,
  NativeStoreNotification,
  NativeStoreProvider,
  NativeSubscription,
} from "./types.js";

interface FixtureOptions {
  environment: string;
  notificationSigningKey: string;
}

const subscriptionStatuses = new Set(["active", "expired", "revoked", "grace_period", "billing_retry", "refunded"]);
const appleEvents = ["renewed", "refunded", "revoked", "expired"] as const;
const googleEvents = ["renewed", "canceled", "refunded", "expired"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isSubscription(value: unknown, provider: "apple_iap"): value is AppleSubscription;
function isSubscription(value: unknown, provider: "google_play"): value is GooglePlaySubscription;
function isSubscription(value: unknown, provider: NativeStoreProvider): value is AppleSubscription | GooglePlaySubscription {
  if (!isRecord(value) || value.provider !== provider || value.environment !== "sandbox"
    || !isNonempty(value.accountId) || !isNonempty(value.productId) || !isNonempty(value.tierId)
    || typeof value.status !== "string" || !subscriptionStatuses.has(value.status)
    || typeof value.expiresAt !== "string" || !Number.isFinite(Date.parse(value.expiresAt))
    || typeof value.autoRenewing !== "boolean") return false;
  return provider === "apple_iap"
    ? isNonempty(value.transactionId)
    : isNonempty(value.purchaseToken) && typeof value.acknowledged === "boolean";
}

function createFixtureStore<T extends NativeSubscription>(
  provider: NativeStoreProvider,
  { environment, notificationSigningKey }: FixtureOptions,
  entries: Iterable<readonly [string, T]>,
  isProviderSubscription: (value: unknown) => value is T,
) {
  function fail(code: string, userMessage: string): never {
    throw new IntegrationError({ code, provider, userMessage });
  }
  if (environment !== "sandbox" || !/^fixture_[A-Za-z0-9_]+$/.test(notificationSigningKey)) {
    fail("sandbox_required", "Only sandbox configuration and fixture signing keys are supported.");
  }
  const purchases = new Map<string, T>();
  for (const [key, subscription] of entries) {
    if (!isNonempty(key) || !isProviderSubscription(subscription) || purchases.has(key)) {
      fail("invalid_purchase_fixture", "A unique sandbox purchase fixture is required.");
    }
    purchases.set(key, structuredClone(subscription));
  }

  function read<R>(fn: () => R): Promise<R> {
    return withRetryAndTimeout(fn, { provider });
  }

  function requireAccount(accountId: string): void {
    if (!isNonempty(accountId)) fail("account_id_required", "A Courtside account is required.");
  }

  function purchase(accountId: string, key: string): T {
    requireAccount(accountId);
    const subscription = purchases.get(key);
    if (!subscription || subscription.accountId !== accountId) {
      return fail("purchase_not_found", "No sandbox purchase was found for this account.");
    }
    return subscription;
  }

  return {
    read,
    purchase,
    restorePurchases(accountId: string): Promise<readonly T[]> {
      return read(() => {
        requireAccount(accountId);
        return Array.from(purchases.values()).filter((value) => value.accountId === accountId)
          .map((value) => structuredClone(value));
      });
    },
    // This signs normalized fixture JSON, not Apple's JWS or Google's Pub/Sub format.
    parseNotification<Event extends string>(
      rawBody: string | Uint8Array,
      signature: string,
      allowedEvents: readonly Event[],
    ): Promise<NativeStoreNotification<T, Event>> {
      return read(() => {
        const expected = createHmac("sha256", notificationSigningKey).update(`${provider}.`).update(rawBody).digest();
        if (!/^[a-f0-9]{64}$/i.test(signature) || !timingSafeEqual(expected, Buffer.from(signature, "hex"))) {
          fail("invalid_notification_signature", "The sandbox notification signature could not be verified.");
        }
        let event: unknown;
        try {
          event = JSON.parse(typeof rawBody === "string" ? rawBody : Buffer.from(rawBody).toString("utf8"));
        } catch {
          return fail("invalid_notification", "The sandbox notification payload could not be read.");
        }
        if (!isRecord(event) || !isNonempty(event.id) || !isProviderSubscription(event.subscription)) {
          return fail("invalid_notification", "A valid sandbox notification is required.");
        }
        const type = allowedEvents.find((candidate) => candidate === event.type);
        if (type === undefined) return fail("invalid_notification", "A supported sandbox notification type is required.");
        return { id: event.id, type, subscription: event.subscription };
      });
    },
  };
}

export function createAppleIapTestStub(options: FixtureOptions & {
  receipts?: readonly { receipt: string; subscription: AppleSubscription }[];
}): AppleIapAdapter {
  const store = createFixtureStore("apple_iap", options,
    (options.receipts ?? []).map(({ receipt, subscription }) => [receipt, subscription]),
    (value): value is AppleSubscription => isSubscription(value, "apple_iap"));
  return {
    verifyReceipt: ({ accountId, receipt }) => store.read(() => structuredClone(store.purchase(accountId, receipt))),
    restorePurchases: store.restorePurchases,
    verifyAndParseServerNotification: (rawBody, signature) => store.parseNotification(rawBody, signature, appleEvents),
  };
}

export function createGooglePlayBillingTestStub(options: FixtureOptions & {
  purchases?: readonly GooglePlaySubscription[];
}): GooglePlayBillingAdapter {
  const store = createFixtureStore("google_play", options,
    (options.purchases ?? []).map((subscription) => [subscription.purchaseToken, subscription]),
    (value): value is GooglePlaySubscription => isSubscription(value, "google_play"));
  return {
    verifySubscriptionPurchase: ({ accountId, purchaseToken }) =>
      store.read(() => structuredClone(store.purchase(accountId, purchaseToken))),
    acknowledgePurchase: ({ accountId, purchaseToken }) => store.read(() => {
      const subscription = store.purchase(accountId, purchaseToken);
      subscription.acknowledged = true;
      return structuredClone(subscription);
    }),
    restorePurchases: store.restorePurchases,
    verifyAndParseRtdnNotification: (rawBody, signature) => store.parseNotification(rawBody, signature, googleEvents),
  };
}
