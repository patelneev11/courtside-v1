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
export type ClubHoldReleased = { status: "released"; holdRef: string };
export type ClubBooked = { status: "booked"; bookingRef: string };
export type ClubCancelled = { status: "cancelled"; bookingRef: string };
export type ClubWriteFailure = { status: "unsupported" } | { status: "unavailable" };
export type ClubAmbiguous = { status: "ambiguous"; reconciliationRequired: true };
export type ClubWriteOutcome<T> = T | ClubWriteFailure | ClubAmbiguous;
export type ClubReconciliationRef = { requestId: string } | { bookingRef: string };
export type ClubReconciliationResult = ClubWriteOutcome<ClubHeld | ClubHoldReleased | ClubBooked | ClubCancelled>
  | { status: "not_found" };

export interface ClubAdapter {
  readonly clubId: string;
  readonly provider: ClubProviderId;
  readonly capabilities: ClubCapabilities;
  getAvailability(window: ClubAvailabilityWindow): Promise<ClubAvailability>;
  hold(slotRef: string, requestId: string): Promise<ClubWriteOutcome<ClubHeld>>;
  releaseHold(holdRef: string, requestId?: string): Promise<ClubWriteOutcome<ClubHoldReleased>>;
  book(slotOrHoldRef: string, requestId: string): Promise<ClubWriteOutcome<ClubBooked>>;
  cancel(bookingRef: string, requestId: string): Promise<ClubWriteOutcome<ClubCancelled>>;
  reconcileOperation(ref: ClubReconciliationRef): Promise<ClubReconciliationResult>;
}
