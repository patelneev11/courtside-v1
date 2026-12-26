import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAppleIapTestStub, createGooglePlayBillingTestStub } from "../src/index.js";
import type { AppleSubscription, GooglePlaySubscription } from "../src/index.js";

const options = { environment: "sandbox", notificationSigningKey: "fixture_store_key",
  bundleId: "app.courtside.ios", packageName: "app.courtside.android",
  audience: "https://app.courtside.app/pubsub", serviceAccountEmail: "pubsub@fixture.example.test" };
const accountId = "player_fixture";
const purchaseToken = "token_fixture";
const common = { environment: "sandbox", accountId, productId: "tier_monthly", tierId: "tour",
  expiresAt: "2030-01-01T00:00:00Z", status: "active", autoRenewing: true } as const;
const appleSubscription: AppleSubscription = { ...common, provider: "apple_iap", transactionId: "transaction_fixture" };
const googleSubscription: GooglePlaySubscription = { ...common, provider: "google_play", purchaseToken, acknowledged: false };

function apple() {
  return createAppleIapTestStub({ ...options, purchases: [appleSubscription] });
}

function google() {
  return createGooglePlayBillingTestStub({ ...options, purchases: [googleSubscription] });
}

function sign(typ: string, value: object) {
  const base = [JSON.stringify({ alg: "HS256", typ }), JSON.stringify(value)]
    .map((part) => Buffer.from(part).toString("base64url")).join(".");
  const signature = createHmac("sha256", options.notificationSigningKey).update(base).digest("base64url");
  return `${base}.${signature}`;
}

function tamper(token: string) {
  const [header, payload, signature] = token.split(".");
  return `${header}.${payload}.${signature?.startsWith("A") ? "B" : "A"}${signature?.slice(1)}`;
}

function transaction(overrides: object = {}) {
  return sign("apple-transaction-fixture", {
    bundleId: options.bundleId, environment: "Sandbox", transactionId: appleSubscription.transactionId, ...overrides,
  });
}

function applePush(event: object, overrides: object = {}) {
  return { signedPayload: sign("apple-notification-fixture", { ...event, data: {
    bundleId: options.bundleId, environment: "Sandbox", signedTransactionInfo: transaction(), ...overrides,
  } }) };
}

function googlePush(event: { eventId: string }, payloadOverrides: object = {}, claimsOverrides: object = {}) {
  const data = Buffer.from(JSON.stringify({ ...event, packageName: options.packageName, environment: "sandbox",
    purchaseToken, ...payloadOverrides })).toString("base64");
  const now = Math.floor(Date.now() / 1_000);
  const message = { messageId: event.eventId, data };
  return { message, oidcToken: sign("google-oidc-fixture", {
    iss: "https://accounts.google.com", aud: options.audience, email: options.serviceAccountEmail,
    email_verified: true, iat: now, exp: now + 60, ...message, ...claimsOverrides,
  }) };
}

describe("sandbox native tiers", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([createAppleIapTestStub, createGooglePlayBillingTestStub])("rejects non-sandbox configuration", (create) => {
    for (const environment of ["production", "live", ""]) {
      expect(() => create({ ...options, environment })).toThrow(expect.objectContaining({ code: "sandbox_required" }));
    }
    expect(() => create({ ...options, notificationSigningKey: "not_a_fixture_key" }))
      .toThrow(expect.objectContaining({ code: "sandbox_required" }));
    vi.stubEnv("NODE_ENV", "production");
    expect(() => create(options)).toThrow(expect.objectContaining({ code: "stub_forbidden_in_production" }));
  });

  it("verifies Apple receipts and restores only the sandbox account's purchases", async () => {
    const adapter = apple();
    const signedTransactionInfo = transaction();
    await expect(adapter.verifyReceipt({ signedTransactionInfo, accountId })).resolves.toEqual(appleSubscription);
    await expect(adapter.verifyReceipt({ signedTransactionInfo: "", accountId }))
      .rejects.toMatchObject({ code: "invalid_provider_signature" });
    await expect(adapter.verifyReceipt({ signedTransactionInfo, accountId: "other" })).rejects.toMatchObject({ code: "purchase_not_found" });
    for (const override of [{ bundleId: "app.other" }, { environment: "Production" }]) {
      await expect(adapter.verifyReceipt({ signedTransactionInfo: transaction(override), accountId }))
        .rejects.toMatchObject({ code: "invalid_provider_payload" });
    }
    await expect(adapter.restorePurchases(accountId)).resolves.toEqual([appleSubscription]);
    await expect(adapter.restorePurchases("other")).resolves.toEqual([]);
    await expect(adapter.restorePurchases("")).rejects.toMatchObject({ code: "account_id_required" });
  });

  it("verifies, acknowledges idempotently and restores Google Play purchases", async () => {
    const adapter = google();
    const lookup = { accountId, purchaseToken, packageName: options.packageName, subscriptionId: common.productId };
    await expect(adapter.verifySubscriptionPurchase(lookup)).resolves.toEqual(googleSubscription);
    await expect(adapter.verifySubscriptionPurchase({ ...lookup, purchaseToken: "" }))
      .rejects.toMatchObject({ code: "purchase_not_found" });
    await expect(adapter.verifySubscriptionPurchase({ ...lookup, subscriptionId: "other_product" }))
      .rejects.toMatchObject({ code: "purchase_not_found" });
    await expect(adapter.verifySubscriptionPurchase({ ...lookup, packageName: "app.other" }))
      .rejects.toMatchObject({ code: "invalid_provider_payload" });
    await expect(adapter.acknowledgePurchase({ ...lookup, accountId: "other" }))
      .rejects.toMatchObject({ code: "purchase_not_found" });
    const acknowledged = { ...googleSubscription, acknowledged: true };
    await expect(adapter.acknowledgePurchase(lookup)).resolves.toEqual(acknowledged);
    await expect(adapter.acknowledgePurchase(lookup)).resolves.toEqual(acknowledged);
    await expect(adapter.restorePurchases(accountId)).resolves.toEqual([acknowledged]);
    await expect(adapter.restorePurchases("other")).resolves.toEqual([]);
    await expect(adapter.restorePurchases("")).rejects.toMatchObject({ code: "account_id_required" });
  });

  it.each(["active", "grace_period"] as const)("returns expired %s purchases as non-grantable across both stores", async (status) => {
    const expiry = { status, expiresAt: "2000-01-01T00:00:00Z" };
    const appleAdapter = createAppleIapTestStub({ ...options, purchases: [{ ...appleSubscription, ...expiry }] });
    const googleAdapter = createGooglePlayBillingTestStub({ ...options, purchases: [{ ...googleSubscription, ...expiry }] });
    const expected = { status: "expired", autoRenewing: false };
    await expect(appleAdapter.verifyReceipt({ accountId, signedTransactionInfo: transaction() })).resolves.toMatchObject(expected);
    await expect(appleAdapter.restorePurchases(accountId)).resolves.toMatchObject([expected]);
    await expect(googleAdapter.verifySubscriptionPurchase({
      accountId, purchaseToken, packageName: options.packageName, subscriptionId: common.productId,
    })).resolves.toMatchObject(expected);
    await expect(googleAdapter.restorePurchases(accountId)).resolves.toMatchObject([expected]);
  });

  it.each(["apple", "google"] as const)("validates %s notification state, purchase identity, ordering and replay", async (provider) => {
    const appleAdapter = apple();
    const googleAdapter = google();
    const event = { eventId: "renewal", type: "renewed", status: "active", signedAt: Date.now(), version: 2,
      expiresAt: "2030-02-01T00:00:00Z" };
    const parse = (value: typeof event, overrides: object = {}) => provider === "apple"
      ? appleAdapter.verifyAndParseServerNotification(applePush(value, overrides))
      : googleAdapter.verifyAndParseRtdnNotification(googlePush(value, overrides));
    const subscription = { ...(provider === "apple" ? appleSubscription : googleSubscription), expiresAt: event.expiresAt };
    const forged = { ...event, subscription: { accountId: "other", tierId: "other" } };
    await expect(parse(forged)).resolves.toEqual({
      eventId: event.eventId, type: event.type, signedAt: event.signedAt, version: event.version, subscription,
    });
    await expect(parse(event)).rejects.toMatchObject({ code: "notification_replayed" });
    await expect(parse({ ...event, eventId: "older", version: 1 })).rejects.toMatchObject({ code: "notification_out_of_order" });
    await expect(parse({ ...event, eventId: "mismatch", type: "expired" })).rejects.toMatchObject({ code: "invalid_notification" });
    for (const signedAt of [event.signedAt - 310_000, event.signedAt + 310_000]) {
      await expect(parse({ ...event, eventId: "outside", signedAt }))
        .rejects.toMatchObject({ code: "notification_outside_window" });
    }
    const unknown = provider === "apple" ? { signedTransactionInfo: transaction({ transactionId: "unknown" }) }
      : { purchaseToken: "unknown" };
    await expect(parse({ ...event, eventId: "unknown", version: 3 }, unknown)).rejects.toMatchObject({ code: "purchase_not_found" });
    const providerOnlyEvent = provider === "apple" ? { type: "revoked", status: "revoked" }
      : { type: "canceled", status: "active" };
    for (const [index, change] of [providerOnlyEvent, { type: "refunded", status: "refunded" },
      { type: "expired", status: "expired" }].entries()) {
      const next = { ...event, ...change, eventId: change.type, version: index + 3 };
      const result = provider === "apple" ? apple().verifyAndParseServerNotification(applePush(next))
        : google().verifyAndParseRtdnNotification(googlePush(next));
      const original = provider === "apple" ? appleSubscription : googleSubscription;
      await expect(result)
        .resolves.toMatchObject({ type: change.type, subscription: { ...original, status: change.status, autoRenewing: false } });
    }
  });

  it.each(["active", "grace_period"] as const)("keeps a canceled %s Google purchase in its current state", async (status) => {
    const subscription = { ...googleSubscription, status };
    const adapter = createGooglePlayBillingTestStub({ ...options, purchases: [subscription] });
    const event = { eventId: "cancel", type: "canceled", status: "active", signedAt: Date.now(), version: 1 };
    await expect(adapter.verifyAndParseRtdnNotification(googlePush(event)))
      .resolves.toMatchObject({ subscription: { ...subscription, autoRenewing: false } });
    await expect(adapter.restorePurchases(accountId)).resolves.toEqual([{ ...subscription, autoRenewing: false }]);
  });

  it.each([
    ["refunded", googleSubscription.expiresAt],
    ["revoked", googleSubscription.expiresAt],
    ["expired", googleSubscription.expiresAt],
    ["active", "2000-01-01T00:00:00Z"],
  ] as const)("rejects Google cancellation from %s with expiration %s", async (status, expiresAt) => {
    const subscription = { ...googleSubscription, status, expiresAt, autoRenewing: false };
    const adapter = createGooglePlayBillingTestStub({ ...options, purchases: [subscription] });
    const event = { eventId: "cancel", type: "canceled", status: "active", signedAt: Date.now(), version: 1 };
    await expect(adapter.verifyAndParseRtdnNotification(googlePush(event)))
      .rejects.toMatchObject({ code: "invalid_subscription_state" });
    await expect(adapter.restorePurchases(accountId)).resolves.toEqual([
      { ...subscription, status: status === "active" ? "expired" : status },
    ]);
  });

  it.each(["refunded", "revoked"] as const)("rejects later notifications for a %s purchase across both stores", async (status) => {
    const signedAt = Date.now();
    const appleAdapter = createAppleIapTestStub({ ...options, purchases: [{ ...appleSubscription, status, autoRenewing: false }] });
    const googleAdapter = createGooglePlayBillingTestStub({ ...options, purchases: [{ ...googleSubscription, status, autoRenewing: false }] });
    const renewal = { eventId: "renew", type: "renewed", status: "active", signedAt, version: 1,
      expiresAt: "2030-02-01T00:00:00Z" };
    const expiration = { eventId: "expire", type: "expired", status: "expired", signedAt, version: 2 };
    for (const event of [renewal, expiration]) {
      await expect(appleAdapter.verifyAndParseServerNotification(applePush(event)))
        .rejects.toMatchObject({ code: "invalid_subscription_state" });
      await expect(googleAdapter.verifyAndParseRtdnNotification(googlePush(event)))
        .rejects.toMatchObject({ code: "invalid_subscription_state" });
    }
    await expect(appleAdapter.restorePurchases(accountId)).resolves.toMatchObject([{ status, autoRenewing: false }]);
    await expect(googleAdapter.restorePurchases(accountId)).resolves.toMatchObject([{ status, autoRenewing: false }]);
  });

  it.each(["apple", "google"] as const)("renews a lapsed %s purchase only with a future expiration", async (provider) => {
    const expired = { expiresAt: "2000-01-01T00:00:00Z", status: "expired", autoRenewing: false } as const;
    const appleAdapter = createAppleIapTestStub({ ...options, purchases: [{ ...appleSubscription, ...expired }] });
    const googleAdapter = createGooglePlayBillingTestStub({ ...options, purchases: [{ ...googleSubscription, ...expired }] });
    const adapter = provider === "apple" ? appleAdapter : googleAdapter;
    const event = { eventId: "renewed", type: "renewed", status: "active", signedAt: Date.now(), version: 1 };
    const parse = (value: typeof event & { expiresAt?: string }) => provider === "apple"
      ? appleAdapter.verifyAndParseServerNotification(applePush(value))
      : googleAdapter.verifyAndParseRtdnNotification(googlePush(value));

    await expect(adapter.restorePurchases(accountId)).resolves.toMatchObject([expired]);
    for (const expiresAt of [undefined, "not a date", expired.expiresAt, new Date(event.signedAt).toISOString()]) {
      await expect(parse({ ...event, expiresAt })).rejects.toMatchObject({ code: "invalid_notification" });
    }
    const renewed = { status: "active", autoRenewing: true, expiresAt: common.expiresAt };
    await expect(parse({ ...event, expiresAt: renewed.expiresAt })).resolves.toMatchObject({ subscription: renewed });
    await expect(adapter.restorePurchases(accountId)).resolves.toMatchObject([renewed]);
  });

  it("rejects untrusted Apple nested/outer signatures and Google OIDC signatures, claims and Pub/Sub data", async () => {
    const event = { eventId: "event", type: "renewed", status: "active", signedAt: Date.now(), version: 1 };
    const appleAdapter = apple();
    const googleAdapter = google();
    const invalidSignature = { code: "invalid_provider_signature" };
    const invalidPayload = { code: "invalid_provider_payload" };
    const appleMessage = applePush(event);
    await expect(appleAdapter.verifyAndParseServerNotification({ signedPayload: tamper(appleMessage.signedPayload) }))
      .rejects.toMatchObject(invalidSignature);
    await expect(appleAdapter.verifyAndParseServerNotification(applePush(event, { signedTransactionInfo: "unsigned" })))
      .rejects.toMatchObject(invalidSignature);
    await expect(appleAdapter.verifyAndParseServerNotification(applePush(event, { bundleId: "app.other" })))
      .rejects.toMatchObject(invalidPayload);
    const push = googlePush(event);
    await expect(googleAdapter.verifyAndParseRtdnNotification({ ...push, oidcToken: tamper(push.oidcToken) }))
      .rejects.toMatchObject(invalidSignature);
    await expect(googleAdapter.verifyAndParseRtdnNotification({ ...push, message: { ...push.message, data: "" } }))
      .rejects.toMatchObject(invalidPayload);
    await expect(googleAdapter.verifyAndParseRtdnNotification(googlePush(event, { environment: "production" })))
      .rejects.toMatchObject(invalidPayload);
    await expect(googleAdapter.verifyAndParseRtdnNotification(googlePush(event, { packageName: "app.other" })))
      .rejects.toMatchObject(invalidPayload);
    for (const overrides of [{ aud: "https://other.example.test" }, { email: "other@fixture.example.test" },
      { exp: Math.floor(Date.now() / 1_000) - 1 }]) {
      await expect(googleAdapter.verifyAndParseRtdnNotification(googlePush(event, {}, overrides))).rejects.toMatchObject(invalidPayload);
    }
  });
});
