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

export interface StripeAdapter {
  createBookingPaymentIntent(
    input: StripeMoney & { bookingId: string; customerId: string; paymentMethodId?: string },
    idempotencyKey: string,
  ): Promise<StripePaymentIntent>;
  capturePaymentIntent(paymentIntentId: string, idempotencyKey: string): Promise<StripePaymentIntent>;
  cancelPaymentIntent(paymentIntentId: string, idempotencyKey?: string): Promise<StripePaymentIntent>;
  refundPayment(paymentIntentId: string, idempotencyKey: string): Promise<{
    id: string;
    paymentIntentId: string;
    status: "succeeded";
  }>;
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
  /** The API callback durably deduplicates accepted event IDs with successful processing. */
  verifyAndParseWebhookEvent(
    rawBody: string | Uint8Array,
    signatureHeader: string,
    webhookSecret: string,
  ): Promise<StripeWebhookOutcome>;
}

export interface StripeConnectAccountStatus {
  id: string;
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
}

export interface StripeConnectExpressAdapter {
  createExpressAccount(coachId: string, idempotencyKey: string): Promise<StripeConnectAccountStatus>;
  createOnboardingLink(accountId: string, idempotencyKey: string): Promise<{ url: string }>;
  getAccountStatus(accountId: string): Promise<StripeConnectAccountStatus>;
  createCoachPayoutTransfer(
    input: StripeMoney & { accountId: string },
    idempotencyKey: string,
  ): Promise<{ id: string; accountId: string } & StripeMoney>;
}
