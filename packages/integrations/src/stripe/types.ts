export interface StripeMoney {
  currency: string;
  amountMinor: number;
}

export interface StripePaymentIntent extends StripeMoney {
  id: string;
  status: "requires_capture" | "succeeded";
}

export interface StripeWebhookEvent {
  id: string;
  type: string;
  livemode: false;
  data: { object: Record<string, unknown> };
}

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
    input: StripeMoney & { bookingId: string; paymentMethodId?: string },
    idempotencyKey: string,
  ): Promise<StripePaymentIntent>;
  capturePaymentIntent(paymentIntentId: string, idempotencyKey: string): Promise<StripePaymentIntent>;
  refundPayment(paymentIntentId: string, idempotencyKey: string): Promise<{
    id: string;
    paymentIntentId: string;
    status: "succeeded";
  }>;
  createDoublesSplitPaymentLinks(
    input: StripeMoney & { bookingId: string },
    idempotencyKey: string,
  ): Promise<readonly [StripeMoney & { url: string }, StripeMoney & { url: string }]>;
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
  verifyAndParseWebhookEvent(
    rawBody: string | Uint8Array,
    signatureHeader: string,
    webhookSecret: string,
  ): Promise<StripeWebhookEvent>;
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
