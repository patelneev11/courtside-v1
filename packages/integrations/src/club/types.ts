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

export type ClubWriteOutcome<T> =
  | T
  | { status: "unsupported" }
  | { status: "unavailable" }
  | { status: "ambiguous"; reconciliationRequired: true };

export interface ClubAdapter {
  readonly clubId: string;
  readonly provider: ClubProviderId;
  readonly capabilities: ClubCapabilities;
  getAvailability(window: ClubAvailabilityWindow): Promise<ClubAvailability>;
  hold(slotRef: string, requestId: string): Promise<ClubWriteOutcome<{ status: "held"; holdRef: string }>>;
  book(slotOrHoldRef: string, requestId: string): Promise<ClubWriteOutcome<{ status: "booked"; bookingRef: string }>>;
  cancel(bookingRef: string, requestId: string): Promise<ClubWriteOutcome<{ status: "cancelled"; bookingRef: string }>>;
}
