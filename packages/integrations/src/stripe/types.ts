export interface StripeMoney {
  currency: string;
  amountMinor: number;
}

export interface StripePaymentIntent extends StripeMoney {
  id: string;
  customerId: string;
  client_secret: string;
  status:
    | "requires_payment_method"
    | "requires_confirmation"
    | "requires_action"
    | "requires_capture"
    | "succeeded"
    | "canceled";
}

export interface StripeSplitPaymentLink extends StripeMoney {
  paymentLinkId: string;
  url: string;
}

export type StripeBookingPaymentInput = StripeMoney & {
  bookingId: string;
  customerId: string;
  paymentMethodId?: string;
};

export interface StripeClassBookingSplit {
  bookingId: string;
  classId: string;
  coachAccountId: string;
  platformFeeMinor: number;
  coachPayoutMinor: number;
}

export type StripeRefundReason = "requested_by_customer" | "duplicate" | "fraudulent" | "class_canceled";

export interface StripeRefund {
  id: string;
  paymentIntentId: string;
  status: "succeeded";
  amountMinor: number;
  refundedAmountMinor: number;
  reason?: StripeRefundReason;
}

export interface StripeWebhookEvent {
  id: string;
  type: string;
  livemode: false;
  data: { object: Record<string, unknown> };
}

export type StripeWebhookOutcome =
  | { status: "accepted"; event: StripeWebhookEvent }
  | { status: "ignored"; eventId: string; reason: "unknown_event" };

export type StripeSubscriptionStatus =
  | "incomplete"
  | "incomplete_expired"
  | "trialing"
  | "active"
  | "past_due"
  | "canceled"
  | "unpaid"
  | "paused";

export interface StripeWebSubscription {
  id: string;
  customerId: string;
  status: StripeSubscriptionStatus;
  priceId: string;
  cancelAtPeriodEnd: boolean;
}

export interface StripeAdapter {
  createBookingPaymentIntent(
    input: StripeBookingPaymentInput,
    idempotencyKey: string,
  ): Promise<StripePaymentIntent>;
  /** Creates a platform charge; the caller separately transfers the coach share after capture. */
  createClassBookingSplitPayment(
    input: StripeBookingPaymentInput & Pick<StripeClassBookingSplit, "classId" | "coachAccountId">,
    idempotencyKey: string,
  ): Promise<StripePaymentIntent & StripeClassBookingSplit>;
  capturePaymentIntent(paymentIntentId: string, idempotencyKey: string): Promise<StripePaymentIntent>;
  cancelPaymentIntent(paymentIntentId: string, idempotencyKey?: string): Promise<StripePaymentIntent>;
  refundPayment(
    paymentIntentId: string,
    idempotencyKey: string,
    options?: { amountMinor?: number; reason?: StripeRefundReason },
  ): Promise<StripeRefund>;
  createDoublesSplitPaymentLinks(
    input: StripeMoney & { bookingId: string },
    idempotencyKey: string,
  ): Promise<readonly [StripeSplitPaymentLink, StripeSplitPaymentLink]>;
  attachSavedPaymentMethod(
    customerId: string,
    paymentMethodId: string,
    idempotencyKey: string,
  ): Promise<{ customerId: string; paymentMethodId: string }>;
  createWebSubscriptionCheckout(
    input: { customerId: string; priceId: string },
    idempotencyKey: string,
  ): Promise<{ id: string; url: string; subscriptionId: string }>;
  getSubscriptionStatus(subscriptionId: string, expectedCustomerId: string):
    Promise<Pick<StripeWebSubscription, "id" | "customerId" | "status">>;
  cancelWebSubscription(
    subscriptionId: string,
    expectedCustomerId: string,
    idempotencyKey: string,
    options?: { cancelAtPeriodEnd?: boolean },
  ): Promise<StripeWebSubscription>;
  updateWebSubscriptionTier(
    subscriptionId: string,
    expectedCustomerId: string,
    priceId: string,
    idempotencyKey: string,
  ): Promise<StripeWebSubscription>;
  createBillingPortalSession(
    input: { customerId: string; returnUrl: string },
    expectedCustomerId: string,
    idempotencyKey: string,
  ): Promise<{ id: string; url: string }>;
  /** Only verified webhooks may inform entitlements, never checkout or tier-change responses.
   * The API callback durably deduplicates accepted event IDs with successful processing. */
  verifyAndParseWebhookEvent(
    rawBody: string | Uint8Array,
    signatureHeader: string,
    webhookSecret: string,
  ): Promise<StripeWebhookOutcome>;
}

export type StripeOnboardingStatus = "not_started" | "in_progress" | "complete";
export type StripeCoachTier = "starter" | "tour_pro";

export interface StripeConnectAccountStatus {
  id: string;
  coachId: string;
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  detailsSubmitted: boolean;
  requirementsDue: readonly string[];
  onboardingStatus: StripeOnboardingStatus;
}

export interface StripeClassPayoutSource {
  paymentIntentId: string;
  bookingId: string;
  classId: string;
  grossAmountMinor: number;
  platformFeeMinor: number;
}

export interface StripeCoachPayoutTransfer extends StripeMoney {
  id: string;
  accountId: string;
  coachId: string;
  classBooking: StripeClassPayoutSource;
  reversedAmountMinor: number;
}

export interface StripeConnectExpressAdapter {
  createExpressAccount(coachId: string, idempotencyKey: string): Promise<StripeConnectAccountStatus>;
  createOnboardingLink(
    accountId: string,
    expectedCoachId: string,
    idempotencyKey: string,
    options?: { returnUrl?: string; refreshUrl?: string },
  ): Promise<{ url: string; expiresAt: number }>;
  getAccountStatus(accountId: string, expectedCoachId: string): Promise<StripeConnectAccountStatus>;
  createCoachPayoutTransfer(
    input: { sourcePaymentIntentId: string; expectedCoachId: string },
    idempotencyKey: string,
  ): Promise<StripeCoachPayoutTransfer>;
  /** Reverses a transfer after the caller cancels/refunds the corresponding class booking. */
  reverseCoachPayoutTransfer(
    transferId: string,
    expectedCoachId: string,
    idempotencyKey: string,
    options?: { amountMinor?: number },
  ): Promise<StripeMoney & { id: string; transferId: string; reversedAmountMinor: number }>;
}
