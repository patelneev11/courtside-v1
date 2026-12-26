export type NativeStoreProvider = "apple_iap" | "google_play";
export type NativeSubscriptionStatus = "active" | "expired" | "revoked" | "grace_period" | "billing_retry" | "refunded";

/** Grant entitlement only for unexpired active or grace-period purchases. */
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

/** Real adapters must commit event ID deduplication and monotonic purchase ordering durably with entitlement updates. */
export interface NativeStoreNotification<
  Subscription extends NativeSubscription,
  EventType extends string,
> {
  eventId: string;
  signedAt: number;
  version: number;
  type: EventType;
  subscription: Subscription;
}

export interface AppleIapAdapter {
  /** Verify the StoreKit JWS signature and certificate chain against Apple roots, and check bundle ID and Sandbox. */
  verifyReceipt(input: { accountId: string; signedTransactionInfo: string }): Promise<AppleSubscription>;
  restorePurchases(accountId: string): Promise<readonly AppleSubscription[]>;
  /** Verify the App Store Server Notifications v2 outer and nested JWS using the same trust policy. */
  verifyAndParseServerNotification(input: { signedPayload: string }):
    Promise<NativeStoreNotification<AppleSubscription, AppleNotificationType>>;
}

export interface GooglePlayPurchaseInput {
  accountId: string;
  packageName: string;
  subscriptionId: string;
  purchaseToken: string;
}

export interface GooglePlayBillingAdapter {
  /** Resolve against the Google Play Developer API and require a test purchase for the configured package. */
  verifySubscriptionPurchase(input: GooglePlayPurchaseInput): Promise<GooglePlaySubscription>;
  acknowledgePurchase(input: GooglePlayPurchaseInput): Promise<GooglePlaySubscription>;
  restorePurchases(accountId: string): Promise<readonly GooglePlaySubscription[]>;
  /** Verify Google OIDC signature, issuer, audience, service account, and time claims before decoding
   * Pub/Sub data; resolve the purchase from Google Play rather than treating RTDN as proof of entitlement. */
  verifyAndParseRtdnNotification(input: {
    oidcToken: string;
    message: { messageId: string; data: string };
  }): Promise<NativeStoreNotification<GooglePlaySubscription, GooglePlayNotificationType>>;
}
