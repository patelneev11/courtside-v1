export type NativeStoreProvider = "apple_iap" | "google_play";
export type NativeSubscriptionStatus = "active" | "expired" | "revoked" | "grace_period" | "billing_retry" | "refunded";

export interface NativeSubscription {
  environment: "sandbox";
  provider: NativeStoreProvider;
  accountId: string;
  productId: string;
  tierId: string;
  status: NativeSubscriptionStatus;
  expiresAt: string;
  autoRenewing: boolean;
}

export interface AppleSubscription extends NativeSubscription {
  provider: "apple_iap";
  transactionId: string;
}

export interface GooglePlaySubscription extends NativeSubscription {
  provider: "google_play";
  purchaseToken: string;
  acknowledged: boolean;
}

export type AppleNotificationType = "renewed" | "refunded" | "revoked" | "expired";
export type GooglePlayNotificationType = "renewed" | "canceled" | "refunded" | "expired";

export interface NativeStoreNotification<
  Subscription extends NativeSubscription,
  EventType extends string,
> {
  id: string;
  type: EventType;
  subscription: Subscription;
}

export interface AppleIapAdapter {
  verifyReceipt(input: { accountId: string; receipt: string }): Promise<AppleSubscription>;
  restorePurchases(accountId: string): Promise<readonly AppleSubscription[]>;
  verifyAndParseServerNotification(
    rawBody: string | Uint8Array,
    signature: string,
  ): Promise<NativeStoreNotification<AppleSubscription, AppleNotificationType>>;
}

export interface GooglePlayBillingAdapter {
  verifySubscriptionPurchase(input: { accountId: string; purchaseToken: string }): Promise<GooglePlaySubscription>;
  acknowledgePurchase(input: { accountId: string; purchaseToken: string }): Promise<GooglePlaySubscription>;
  restorePurchases(accountId: string): Promise<readonly GooglePlaySubscription[]>;
  verifyAndParseRtdnNotification(
    rawBody: string | Uint8Array,
    signature: string,
  ): Promise<NativeStoreNotification<GooglePlaySubscription, GooglePlayNotificationType>>;
}
