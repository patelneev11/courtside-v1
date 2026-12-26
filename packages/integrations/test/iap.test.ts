import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createAppleIapTestStub, createGooglePlayBillingTestStub } from "../src/index.js";
import type { AppleSubscription, GooglePlaySubscription, NativeStoreProvider } from "../src/index.js";

const options = { environment: "sandbox", notificationSigningKey: "fixture_store_key" };
const accountId = "player_fixture";
const receipt = "receipt_fixture";
const purchaseToken = "token_fixture";
const common = { environment: "sandbox", accountId, productId: "tier_monthly", tierId: "tour",
  expiresAt: "2030-01-01T00:00:00Z", status: "active", autoRenewing: true } as const;
const appleSubscription: AppleSubscription = { ...common, provider: "apple_iap", transactionId: "transaction_fixture" };
const googleSubscription: GooglePlaySubscription = { ...common, provider: "google_play", purchaseToken, acknowledged: false };

function apple() {
  return createAppleIapTestStub({ ...options, receipts: [{ receipt, subscription: appleSubscription }] });
}

function google() {
  return createGooglePlayBillingTestStub({ ...options, purchases: [googleSubscription] });
}

function sign(provider: NativeStoreProvider, body: string) {
  return createHmac("sha256", options.notificationSigningKey).update(`${provider}.`).update(body).digest("hex");
}

describe("sandbox native tiers", () => {
  it.each([createAppleIapTestStub, createGooglePlayBillingTestStub])("rejects non-sandbox configuration", (create) => {
    for (const environment of ["production", "live", ""]) {
      expect(() => create({ ...options, environment })).toThrow(expect.objectContaining({ code: "sandbox_required" }));
    }
    expect(() => create({ ...options, notificationSigningKey: "not_a_fixture_key" }))
      .toThrow(expect.objectContaining({ code: "sandbox_required" }));
  });

  it("verifies Apple receipts and restores only the sandbox account's purchases", async () => {
    const adapter = apple();
    await expect(adapter.verifyReceipt({ receipt, accountId })).resolves.toEqual(appleSubscription);
    await expect(adapter.verifyReceipt({ receipt: "", accountId })).rejects.toMatchObject({ code: "purchase_not_found" });
    await expect(adapter.verifyReceipt({ receipt, accountId: "other" })).rejects.toMatchObject({ code: "purchase_not_found" });
    await expect(adapter.restorePurchases(accountId)).resolves.toEqual([appleSubscription]);
    await expect(adapter.restorePurchases("other")).resolves.toEqual([]);
    await expect(adapter.restorePurchases("")).rejects.toMatchObject({ code: "account_id_required" });
  });

  it("verifies, acknowledges idempotently and restores Google Play purchases", async () => {
    const adapter = google();
    const lookup = { accountId, purchaseToken };
    await expect(adapter.verifySubscriptionPurchase(lookup)).resolves.toEqual(googleSubscription);
    await expect(adapter.verifySubscriptionPurchase({ ...lookup, purchaseToken: "" }))
      .rejects.toMatchObject({ code: "purchase_not_found" });
    await expect(adapter.acknowledgePurchase({ ...lookup, accountId: "other" }))
      .rejects.toMatchObject({ code: "purchase_not_found" });
    const acknowledged = { ...googleSubscription, acknowledged: true };
    await expect(adapter.acknowledgePurchase(lookup)).resolves.toEqual(acknowledged);
    await expect(adapter.acknowledgePurchase(lookup)).resolves.toEqual(acknowledged);
    await expect(adapter.restorePurchases(accountId)).resolves.toEqual([acknowledged]);
    await expect(adapter.restorePurchases("other")).resolves.toEqual([]);
    await expect(adapter.restorePurchases("")).rejects.toMatchObject({ code: "account_id_required" });
  });

  it.each([
    ["apple_iap", appleSubscription, apple().verifyAndParseServerNotification, ["renewed", "refunded", "revoked", "expired"]],
    ["google_play", googleSubscription, google().verifyAndParseRtdnNotification, ["renewed", "canceled", "refunded", "expired"]],
  ] as const)("parses signed %s sandbox notifications without consuming them", async (provider, subscription, parse, events) => {
    for (const type of events) {
      const event = { id: "event_fixture", type, subscription };
      const raw = JSON.stringify(event);
      const signature = sign(provider, raw);
      await expect(parse(Buffer.from(raw), signature)).resolves.toEqual(event);
      await expect(parse(raw, signature)).resolves.toEqual(event);
      await expect(parse(raw + " ", signature)).rejects.toMatchObject({ code: "invalid_notification_signature" });
      const otherProvider = provider === "apple_iap" ? "google_play" : "apple_iap";
      await expect(parse(raw, sign(otherProvider, raw))).rejects.toMatchObject({ code: "invalid_notification_signature" });
    }
    for (const raw of [
      "",
      JSON.stringify({ id: "event_fixture", type: "renewed", subscription: { ...subscription, environment: "production" } }),
      JSON.stringify({ id: "event_fixture", type: "unsupported", subscription }),
    ]) {
      await expect(parse(raw, sign(provider, raw))).rejects.toMatchObject({ code: "invalid_notification" });
    }
  });
});
