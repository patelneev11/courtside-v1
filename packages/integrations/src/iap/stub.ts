import { createHmac, timingSafeEqual } from "node:crypto";
import { IntegrationError, withRetryAndTimeout } from "../resilience.js";
import type {
  AppleIapAdapter,
  AppleSubscription,
  GooglePlayBillingAdapter,
  GooglePlayPurchaseInput,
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
const appleStatuses = { renewed: "active", refunded: "refunded", revoked: "revoked", expired: "expired" } as const;
const googleStatuses = { renewed: "active", canceled: "active", refunded: "refunded", expired: "expired" } as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function effectiveStatus({ status, expiresAt }: NativeSubscription): NativeSubscription["status"] {
  return (status === "active" || status === "grace_period") && Date.parse(expiresAt) <= Date.now() ? "expired" : status;
}

function snapshot<T extends NativeSubscription>(subscription: T): T {
  const result = structuredClone(subscription);
  result.status = effectiveStatus(subscription);
  if (result.status !== subscription.status) {
    result.autoRenewing = false;
  }
  return result;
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
  fixtures: readonly T[],
  getKey: (subscription: T) => string,
  isProviderSubscription: (value: unknown) => value is T,
) {
  function fail(code: string, userMessage: string): never {
    throw new IntegrationError({ code, provider, userMessage });
  }
  if (process.env.NODE_ENV === "production") {
    fail("stub_forbidden_in_production", "Native store fixtures cannot run in production.");
  }
  if (environment !== "sandbox" || !/^fixture_[A-Za-z0-9_]+$/.test(notificationSigningKey)) {
    fail("sandbox_required", "Only sandbox configuration and fixture signing keys are supported.");
  }
  const purchases = new Map<string, T>();
  const seenEvents = new Set<string>();
  const versions = new Map<string, number>();
  for (const subscription of fixtures) {
    if (!isProviderSubscription(subscription) || purchases.has(getKey(subscription))) {
      fail("invalid_purchase_fixture", "A unique sandbox purchase fixture is required.");
    }
    purchases.set(getKey(subscription), structuredClone(subscription));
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

  function parseJson(value: string): unknown {
    try {
      return JSON.parse(value);
    } catch {
      return fail("invalid_provider_payload", "The sandbox provider payload could not be read.");
    }
  }

  // Fixture-only compact tokens: real adapters must use Apple and Google trust roots, never shared fixture keys.
  function verifyFixtureToken(token: string, kind: string): Record<string, unknown> {
    const parts = token.split(".");
    const [header, payload, signature] = parts;
    if (parts.length !== 3 || !header || !payload || !signature
      || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) {
      return fail("invalid_provider_signature", "A signed sandbox fixture token is required.");
    }
    const expected = createHmac("sha256", notificationSigningKey).update(`${header}.${payload}`).digest();
    const actual = Buffer.from(signature, "base64url");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      return fail("invalid_provider_signature", "The sandbox fixture signature could not be verified.");
    }
    const protectedHeader = parseJson(Buffer.from(header, "base64url").toString("utf8"));
    const claims = parseJson(Buffer.from(payload, "base64url").toString("utf8"));
    if (!isRecord(protectedHeader) || protectedHeader.alg !== "HS256" || protectedHeader.typ !== kind || !isRecord(claims)) {
      return fail("invalid_provider_payload", "The sandbox fixture token has an invalid type or payload.");
    }
    return claims;
  }

  function applyEvent<Event extends string>(
    event: Record<string, unknown>, key: string, statuses: Readonly<Record<Event, NativeSubscription["status"]>>,
  ): NativeStoreNotification<T, Event> {
    const { eventId, type, signedAt, version, status } = event;
    if (!isNonempty(eventId) || typeof signedAt !== "number" || !Number.isSafeInteger(signedAt)
      || typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
      return fail("invalid_notification", "An event ID, timestamp and version are required.");
    }
    if (Math.abs(Date.now() - signedAt) > 300_000) {
      fail("notification_outside_window", "The sandbox notification is outside the allowed time window.");
    }
    const eventType = Object.keys(statuses).find((candidate): candidate is Event => candidate === type);
    if (!eventType || statuses[eventType] !== status) {
      return fail("invalid_notification", "The sandbox notification type does not match its purchase status.");
    }
    const subscription = purchases.get(key) ?? fail("purchase_not_found", "No sandbox purchase was found.");
    if (seenEvents.has(eventId)) fail("notification_replayed", "The sandbox event was already processed.");
    if (version <= (versions.get(key) ?? 0)) fail("notification_out_of_order", "A newer sandbox event was already processed.");
    const currentStatus = effectiveStatus(subscription);
    if (currentStatus === "refunded" || currentStatus === "revoked") {
      fail("invalid_subscription_state", "A refunded or revoked sandbox purchase cannot change state.");
    }
    if (eventType === "canceled" && currentStatus !== "active" && currentStatus !== "grace_period") {
      fail("invalid_subscription_state", "Only active or grace-period sandbox purchases can stop auto-renewing.");
    }
    if (eventType === "renewed") {
      const { expiresAt } = event;
      const expiry = typeof expiresAt === "string" ? Date.parse(expiresAt) : NaN;
      if (typeof expiresAt !== "string" || !Number.isFinite(expiry)
        || expiry <= Math.max(Date.now(), Date.parse(subscription.expiresAt))) {
        return fail("invalid_notification", "A sandbox renewal must extend the purchase to a future expiration.");
      }
      subscription.expiresAt = expiresAt;
    }
    if (eventType !== "canceled") subscription.status = statuses[eventType];
    subscription.autoRenewing = eventType === "renewed";
    seenEvents.add(eventId);
    versions.set(key, version);
    return { eventId, signedAt, version, type: eventType, subscription: snapshot(subscription) };
  }

  return {
    fail,
    read,
    purchase,
    parseJson,
    verifyFixtureToken,
    applyEvent,
    restorePurchases(accountId: string): Promise<readonly T[]> {
      return read(() => {
        requireAccount(accountId);
        return Array.from(purchases.values()).filter((value) => value.accountId === accountId)
          .map(snapshot);
      });
    },
  };
}

export function createAppleIapTestStub(options: FixtureOptions & {
  bundleId: string;
  purchases?: readonly AppleSubscription[];
}): AppleIapAdapter {
  const store = createFixtureStore<AppleSubscription>("apple_iap", options, options.purchases ?? [],
    (subscription) => subscription.transactionId,
    (value): value is AppleSubscription => isSubscription(value, "apple_iap"));

  function verifyTransaction(signedTransactionInfo: string): string {
    const claims = store.verifyFixtureToken(signedTransactionInfo, "apple-transaction-fixture");
    if (!isNonempty(options.bundleId) || claims.bundleId !== options.bundleId
      || claims.environment !== "Sandbox" || !isNonempty(claims.transactionId)) {
      return store.fail("invalid_provider_payload", "A signed transaction for the sandbox bundle is required.");
    }
    return claims.transactionId;
  }

  return {
    verifyReceipt: ({ accountId, signedTransactionInfo }) => store.read(() =>
      snapshot(store.purchase(accountId, verifyTransaction(signedTransactionInfo)))),
    restorePurchases: store.restorePurchases,
    verifyAndParseServerNotification: ({ signedPayload }) => store.read(() => {
      const event = store.verifyFixtureToken(signedPayload, "apple-notification-fixture");
      const { data } = event;
      if (!isRecord(data) || data.bundleId !== options.bundleId || data.environment !== "Sandbox"
        || !isNonempty(data.signedTransactionInfo)) {
        return store.fail("invalid_provider_payload", "A signed notification for the sandbox bundle is required.");
      }
      return store.applyEvent(event, verifyTransaction(data.signedTransactionInfo), appleStatuses);
    }),
  };
}

export function createGooglePlayBillingTestStub(options: FixtureOptions & {
  packageName: string;
  audience: string;
  serviceAccountEmail: string;
  purchases?: readonly GooglePlaySubscription[];
}): GooglePlayBillingAdapter {
  const store = createFixtureStore<GooglePlaySubscription>("google_play", options, options.purchases ?? [],
    (subscription) => subscription.purchaseToken,
    (value): value is GooglePlaySubscription => isSubscription(value, "google_play"));

  function resolvePurchase({ accountId, packageName, subscriptionId, purchaseToken }: GooglePlayPurchaseInput) {
    if (!isNonempty(options.packageName) || packageName !== options.packageName) {
      store.fail("invalid_provider_payload", "The purchase must match the configured sandbox package.");
    }
    const subscription = store.purchase(accountId, purchaseToken);
    if (subscription.productId !== subscriptionId) {
      store.fail("purchase_not_found", "No sandbox purchase was found for this product.");
    }
    return subscription;
  }

  return {
    verifySubscriptionPurchase: (input) => store.read(() => snapshot(resolvePurchase(input))),
    acknowledgePurchase: (input) => store.read(() => {
      const subscription = resolvePurchase(input);
      subscription.acknowledged = true;
      return snapshot(subscription);
    }),
    restorePurchases: store.restorePurchases,
    verifyAndParseRtdnNotification: ({ oidcToken, message }) => store.read(() => {
      const claims = store.verifyFixtureToken(oidcToken, "google-oidc-fixture");
      const now = Math.floor(Date.now() / 1_000);
      if (claims.iss !== "https://accounts.google.com" || !isNonempty(options.audience) || claims.aud !== options.audience
        || !isNonempty(options.serviceAccountEmail) || claims.email !== options.serviceAccountEmail || claims.email_verified !== true
        || typeof claims.iat !== "number" || !Number.isSafeInteger(claims.iat) || claims.iat > now
        || typeof claims.exp !== "number" || !Number.isSafeInteger(claims.exp) || claims.exp <= now
        || claims.messageId !== message.messageId || claims.data !== message.data) {
        return store.fail("invalid_provider_payload", "An authenticated sandbox push for the configured subscription is required.");
      }
      const payload = store.parseJson(Buffer.from(message.data, "base64").toString("utf8"));
      if (!isRecord(payload) || !isNonempty(options.packageName) || payload.packageName !== options.packageName
        || payload.environment !== "sandbox" || !isNonempty(payload.purchaseToken)) {
        return store.fail("invalid_provider_payload", "The push must match the configured sandbox package.");
      }
      return store.applyEvent({ ...payload, eventId: message.messageId }, payload.purchaseToken, googleStatuses);
    }),
  };
}
