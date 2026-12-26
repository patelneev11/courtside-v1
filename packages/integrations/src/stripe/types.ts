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
    input: StripeBookingPaymentInput & Pick<StripeClassBookingSplit, "classId" | "coachAccountId" | "platformFeeMinor">,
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
  getSubscriptionStatus(subscriptionId: string): Promise<{ id: string; status: StripeSubscriptionStatus }>;
  cancelWebSubscription(
    subscriptionId: string,
    idempotencyKey: string,
    options?: { cancelAtPeriodEnd?: boolean },
  ): Promise<StripeWebSubscription>;
  updateWebSubscriptionTier(
    subscriptionId: string,
    priceId: string,
    idempotencyKey: string,
  ): Promise<StripeWebSubscription>;
  createBillingPortalSession(
    input: { customerId: string; returnUrl: string },
    idempotencyKey: string,
  ): Promise<{ id: string; url: string }>;
  /** The API callback durably deduplicates accepted event IDs with successful processing. */
  verifyAndParseWebhookEvent(
    rawBody: string | Uint8Array,
    signatureHeader: string,
    webhookSecret: string,
  ): Promise<StripeWebhookOutcome>;
}

export type StripeOnboardingStatus = "not_started" | "in_progress" | "complete";

export interface StripeConnectAccountStatus {
  id: string;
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
  classBooking?: StripeClassPayoutSource;
}

export interface StripeConnectExpressAdapter {
  createExpressAccount(coachId: string, idempotencyKey: string): Promise<StripeConnectAccountStatus>;
  createOnboardingLink(
    accountId: string,
    idempotencyKey: string,
    options?: { returnUrl?: string; refreshUrl?: string },
  ): Promise<{ url: string; expiresAt: number }>;
  getAccountStatus(accountId: string): Promise<StripeConnectAccountStatus>;
  createCoachPayoutTransfer(
    input: StripeMoney & { accountId: string; classBooking?: StripeClassPayoutSource },
    idempotencyKey: string,
  ): Promise<StripeCoachPayoutTransfer>;
  /** Reverses a transfer after the caller cancels/refunds the corresponding class booking. */
  reverseCoachPayoutTransfer(
    transferId: string,
    idempotencyKey: string,
  ): Promise<{ id: string; transferId: string; amountMinor: number; currency: string }>;
}
