export type ClubProviderId = "courtreserve" | "playbypoint" | "club_automation" | "rec" | "deep_link" | "fake";

export interface ClubCapabilities {
  readonly holds: boolean;
  readonly cancellations: boolean;
  readonly webhooks: boolean;
  readonly bookable: boolean;
}

export interface ClubAvailabilityWindow {
  startAt: string;
  endAt: string;
}

export interface ClubSlot extends ClubAvailabilityWindow {
  slotRef: string;
  clubTimeZone: string;
  quote: { currency: string; amountMinor: number };
}

export interface ClubDeepLink {
  status: "deep_link";
  deepLinkUrl: string;
  collectsPayment: false;
  providesConfirmation: false;
}

export type ClubAvailability = { status: "available"; slots: readonly ClubSlot[] } | ClubDeepLink;

export type ClubHeld = { status: "held"; holdRef: string };
export type ClubBooked = { status: "booked"; bookingRef: string };
export type ClubCancelled = { status: "cancelled"; bookingRef: string };
export type ClubWriteFailure = { status: "unsupported" } | { status: "unavailable" };
export type ClubAmbiguous = { status: "ambiguous"; reconciliationRequired: true };
export type ClubWriteOutcome<T> = T | ClubWriteFailure | ClubAmbiguous;
export type ClubReconciliationRef = { requestId: string } | { bookingRef: string };
export type ClubReconciliationResult = ClubWriteOutcome<ClubHeld | ClubBooked | ClubCancelled>
  | { status: "not_found" };

export interface ClubAdapter {
  readonly clubId: string;
  readonly provider: ClubProviderId;
  readonly capabilities: ClubCapabilities;
  getAvailability(window: ClubAvailabilityWindow): Promise<ClubAvailability>;
  hold(slotRef: string, requestId: string): Promise<ClubWriteOutcome<ClubHeld>>;
  book(slotOrHoldRef: string, requestId: string): Promise<ClubWriteOutcome<ClubBooked>>;
  cancel(bookingRef: string, requestId: string): Promise<ClubWriteOutcome<ClubCancelled>>;
  reconcileOperation(ref: ClubReconciliationRef): Promise<ClubReconciliationResult>;
}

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
