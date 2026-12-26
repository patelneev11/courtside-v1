import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type {
  ClubAdapter, ClubAvailabilityWindow, ClubBooked, ClubCancelled, ClubHeld, ClubReconciliationResult, ClubWriteOutcome,
  StripeAdapter, StripePaymentIntent, StripeWebhookEvent,
} from "@courtside/integrations";
import type { Booking, BookingPricing, CourtSlot, CreateBookingInput, PlayerTier } from "./client/generated.js";
import type { BookingClass, BookingResponse, BookRecord, BookStore, ConfiguredClub } from "./db/book-store.js";
import type { AccountRecord, AuthStore } from "./db/types.js";
import { ApiError } from "./schemas/auth.js";

type ClubOperation = NonNullable<BookRecord["pendingClub"]>["operation"];
type Release = "released" | "rejected" | "unresolved";
type ReleasedHold = { status: "released"; holdRef: string };
type HoldReleasingAdapter = ClubAdapter & {
  releaseHold?(holdRef: string, requestId?: string): Promise<ClubWriteOutcome<ReleasedHold>>;
};
const outcome = { hold: "held", book: "booked", cancel: "cancelled" } as const;
const feePercent = { qualis: 8, masters: 2, grand_slam: 0 } satisfies Record<PlayerTier, number>;
const providerTimeoutMs = 2_000;

async function withinTimeout<T>(run: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([run(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Provider timed out")), providerTimeoutMs);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

function providerCode(error: unknown) {
  return error && typeof error === "object" && "code" in error ? error.code : undefined;
}

function failedPaymentReason(code: unknown): Booking["failureReason"] {
  if (code === "CARD_EXPIRED" || code === "card_expired" || code === "expired_card") return "card_expired";
  if (code === "CARD_DECLINED" || code === "card_declined") return "payment_declined";
  return null;
}

async function readAvailability(adapter: ClubAdapter, window: ClubAvailabilityWindow) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await withinTimeout(() => adapter.getAvailability(window));
    } catch {
      if (attempt >= 1) throw new ApiError("BOOKING_PROVIDER_UNAVAILABLE");
      await delay(20);
    }
  }
}

export function bookingPricing(currency: string, subtotalCents: number, tier: PlayerTier): BookingPricing {
  const feeCents = Math.round(subtotalCents * feePercent[tier] / 100);
  return { currency: currency.toUpperCase(), subtotalCents, feeCents, totalCents: subtotalCents + feeCents };
}

export class BookingService {
  constructor(
    readonly store: BookStore, private readonly auth: AuthStore,
    private readonly stripe: StripeAdapter, private readonly paymentsEnabled = true,
  ) {}

  async availability(ownerId: string, clubId: string, startsAt: string, endsAt: string): Promise<CourtSlot[]> {
    const club = await this.store.getClub(clubId, ownerId);
    if (!club) throw new ApiError("CLUB_NOT_FOUND");
    if (club.club.bookingMode === "external_link") throw new ApiError("EXTERNAL_BOOKING_REQUIRED");
    const result = await readAvailability(club.adapter, { startAt: startsAt, endAt: endsAt });
    if (result.status === "deep_link") throw new ApiError("EXTERNAL_BOOKING_REQUIRED");
    const now = Date.now();
    const slots = [];
    for (const slot of result.slots) {
      if (Date.parse(slot.endAt) > now && Date.parse(slot.startAt) >= Date.parse(startsAt)
        && Date.parse(slot.startAt) < Date.parse(endsAt) && !await this.store.isCourtReserved(clubId, slot.slotRef)) slots.push(slot);
    }
    await this.store.rememberSlots(clubId, slots);
    return slots.map(({ slotRef, startAt, endAt, clubTimeZone, quote }) => ({
      slotRef, courtName: Object.hasOwn(club.courtNames, slotRef) ? club.courtNames[slotRef] : club.club.name,
      startsAt: startAt, endsAt: endAt, timezone: clubTimeZone, currency: quote.currency.toUpperCase(), priceCents: quote.amountMinor,
    })).sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || a.slotRef.localeCompare(b.slotRef));
  }

  private async idempotent(
    ownerId: string, operation: string, key: string, input: unknown, run: () => Promise<BookingResponse>,
  ) {
    const scope = JSON.stringify([ownerId, operation, key]);
    const fingerprint = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    const result = await this.store.atomic(async () => {
      const replay = await this.store.startRequest(scope, fingerprint);
      if (replay) return replay;
      let response: BookingResponse;
      try {
        response = await run();
      } catch (error) {
        if (!(error instanceof ApiError)) {
          await this.store.forgetRequest(scope);
          throw error;
        }
        const failure = { error: error.code } as const;
        if (failure.error === "RATE_LIMITED" || failure.error === "IDEMPOTENCY_IN_PROGRESS") await this.store.forgetRequest(scope);
        else await this.store.finishRequest(scope, fingerprint, failure);
        return failure;
      }
      await this.store.finishRequest(scope, fingerprint, { response });
      return { response };
    });
    if ("error" in result) throw new ApiError(result.error);
    return result.response;
  }

  create(account: AccountRecord, item: CreateBookingInput, key: string) {
    return this.idempotent(account.id, "create", key, item, () => this.reserve(account, item));
  }

  join(account: AccountRecord, code: string, key: string, onAttempt: () => void) {
    return this.idempotent(account.id, "join", key, { code }, async () => {
      onAttempt();
      if (!account.ageScreenedAt) throw new ApiError("AGE_INELIGIBLE");
      const item = await this.store.getClassByCode(code);
      if (!item) throw new ApiError("CLASS_CODE_NOT_FOUND");
      return this.reserve(account, { kind: "class", classId: item.id }, item);
    });
  }

  private async reserve(account: AccountRecord, item: CreateBookingInput, invitation?: BookingClass): Promise<BookingResponse> {
    if (item.kind !== "court" && !account.ageScreenedAt) throw new ApiError("AGE_INELIGIBLE");
    const access = await this.auth.getEntitlements(account);
    const tier = access.playerMembership?.tier ?? "qualis";
    const requireEntitlement = (key: string | undefined) => {
      if (key && !access.grantedEntitlements.includes(key)) throw new ApiError("ENTITLEMENT_REQUIRED");
    };
    let resource: { startsAt: string; endsAt: string; timezone: string; currency: string; priceCents: number };
    let club: ConfiguredClub | undefined;
    let capacity: number | undefined;
    if (item.kind === "court") {
      club = await this.store.getClub(item.clubId, account.id);
      if (!club || !club.adapter.capabilities.bookable) throw new ApiError("BOOKABLE_ITEM_NOT_FOUND");
      requireEntitlement(club.prioritySlotRefs.includes(item.slotRef) ? "booking.priority" : undefined);
      if (await this.store.isCourtReserved(item.clubId, item.slotRef)) throw new ApiError("BOOKING_CONFLICT");
      const quote = await this.store.getSlot(item.clubId, item.slotRef);
      if (!quote) throw new ApiError("BOOKABLE_ITEM_NOT_FOUND");
      const result = await readAvailability(club.adapter, { startAt: quote.startAt, endAt: quote.endAt });
      if (await this.store.isCourtReserved(item.clubId, item.slotRef)) throw new ApiError("BOOKING_CONFLICT");
      const slot = result.status === "available" && result.slots.find((slot) => slot.slotRef === item.slotRef);
      if (!slot || !(Date.parse(slot.endAt) > Date.now())) throw new ApiError("BOOKING_UNAVAILABLE");
      resource = {
        startsAt: slot.startAt, endsAt: slot.endAt, timezone: slot.clubTimeZone,
        currency: slot.quote.currency, priceCents: slot.quote.amountMinor,
      };
    } else if (item.kind === "lesson") {
      if (account.isMinor) throw new ApiError("MINOR_BOOKING_RESTRICTED");
      const start = Date.parse(item.startsAt);
      const end = Date.parse(item.endsAt);
      let offset = 0;
      for (;;) {
        const openings = await this.auth.listCoachAvailability(account.id, item.coachUserId, {
          startsAt: item.startsAt, endsAt: item.endsAt, limit: 100, offset, includeReserved: true,
        });
        if (!openings) throw new ApiError("COACH_NOT_FOUND");
        const slot = openings.items.find((slot) => slot.bookable && Date.parse(slot.startsAt) === start
          && Date.parse(slot.endsAt) === end && (item.slotRef === undefined || item.slotRef === slot.slotRef));
        if (slot) {
          resource = { ...slot, timezone: openings.timezone };
          break;
        }
        if (openings.items.length <= 100) throw new ApiError("BOOKABLE_ITEM_NOT_FOUND");
        offset += 100;
      }
    } else {
      const session = invitation ?? await this.store.getClass(item.classId, account.id);
      if (!session || (!invitation && !session.discoverable)) throw new ApiError("BOOKABLE_ITEM_NOT_FOUND");
      if (account.isMinor && !session.allowsMinors) throw new ApiError("MINOR_BOOKING_RESTRICTED");
      if (!account.isMinor && session.minorsOnly) throw new ApiError("AGE_INELIGIBLE");
      requireEntitlement(session.requiredEntitlement);
      resource = session;
      capacity = session.capacity;
    }
    const { startsAt, endsAt, timezone, currency, priceCents } = resource;
    if (!Number.isSafeInteger(priceCents) || priceCents < 0 || !/^[a-z]{3}$/i.test(currency)) {
      throw new ApiError("BOOKING_PROVIDER_UNAVAILABLE");
    }
    if (priceCents > 0 && !this.paymentsEnabled) throw new ApiError("BOOKING_PROVIDER_UNAVAILABLE");
    const now = new Date().toISOString();
    const record: BookRecord = {
      ownerId: account.id, inventoryBlocked: true, resourceConfirmed: false,
      booking: {
        id: randomUUID(), item, startsAt, endsAt, timezone, pricing: bookingPricing(currency, priceCents, tier),
        status: "pending", paymentState: priceCents ? "processing" : "not_required", failureReason: null,
        paymentAction: null, retryable: false, createdAt: now, updatedAt: now,
      },
    };
    const result = await this.store.reserve(record, capacity);
    if (!result.created) return { status: 200, body: result.record.booking };
    await this.store.lockBooking(record.booking.id);
    try {
      await this.fulfil(record, club?.adapter);
      await this.save(record);
      return { status: 201, body: record.booking };
    } finally {
      await this.store.unlockBooking(record.booking.id);
    }
  }

  private save(record: BookRecord) {
    record.booking.updatedAt = new Date().toISOString();
    return this.store.save(record);
  }

  private confirm(record: BookRecord) {
    const booking = record.booking;
    if (booking.status === "pending" && record.resourceConfirmed
      && (booking.paymentState === "succeeded" || booking.paymentState === "not_required")) {
      Object.assign(booking, { status: "confirmed", paymentAction: null, failureReason: null, retryable: false });
    }
  }

  private async reconcile(adapter: ClubAdapter, requestId: string): Promise<ClubReconciliationResult> {
    try {
      return await withinTimeout(() => adapter.reconcileOperation({ requestId }));
    } catch {
      return { status: "ambiguous", reconciliationRequired: true };
    }
  }

  private async clubWrite(
    record: BookRecord, adapter: ClubAdapter, operation: ClubOperation, ref: string,
  ): Promise<ClubReconciliationResult> {
    const requestId = `${record.booking.id}:${operation}`;
    const write: () => Promise<ClubWriteOutcome<ClubHeld | ClubBooked | ClubCancelled>> = () => adapter[operation](ref, requestId);
    let response: ClubReconciliationResult;
    try {
      response = await withinTimeout(write);
    } catch {
      response = { status: "ambiguous", reconciliationRequired: true };
    }
    if (response.status === "ambiguous") {
      response = await this.reconcile(adapter, requestId);
      if (response.status !== outcome[operation] && response.status !== "unavailable" && response.status !== "unsupported") {
        record.pendingClub = { operation, requestId };
        return { status: "ambiguous", reconciliationRequired: true };
      }
    }
    return response;
  }

  private async fulfil(record: BookRecord, adapter?: ClubAdapter) {
    const { booking } = record;
    const { item } = booking;
    if (adapter?.capabilities.holds && item.kind === "court") {
      if (Date.parse(booking.endsAt) <= Date.now()) {
        booking.paymentState = "not_required";
        await this.fail(record, "provider_rejected", adapter);
        return;
      }
      const held = await this.clubWrite(record, adapter, "hold", item.slotRef);
      if (held.status === "ambiguous") return;
      if (held.status !== "held") {
        booking.paymentState = "not_required";
        await this.fail(record, "provider_rejected", adapter);
        return;
      }
      record.holdRef = held.holdRef;
      await this.save(record);
    }

    let payment: StripePaymentIntent | undefined;
    if (booking.pricing.totalCents > 0) {
      try {
        payment = await withinTimeout(() => this.stripe.createBookingPaymentIntent({
          bookingId: booking.id, customerId: `cus_${record.ownerId.replaceAll("-", "")}`,
          currency: booking.pricing.currency, amountMinor: booking.pricing.totalCents,
        }, `${booking.id}:intent`));
        record.paymentId = payment.id;
        if (payment.status === "canceled") {
          booking.paymentState = "canceled";
          await this.fail(record, "payment_declined", adapter);
          return;
        }
        this.applyPayment(record, payment);
      } catch (error) {
        const reason = failedPaymentReason(providerCode(error));
        if (reason) booking.paymentState = "failed";
        await this.fail(record, reason ?? "internal_error", adapter);
        return;
      }
      await this.save(record);
    }

    if (adapter && item.kind === "court") {
      const booked: ClubReconciliationResult = Date.parse(booking.endsAt) > Date.now()
        ? await this.clubWrite(record, adapter, "book", record.holdRef ?? item.slotRef)
        : { status: "unavailable" };
      if (booked.status === "ambiguous") return;
      if (booked.status !== "booked") {
        if (!payment) booking.paymentState = "not_required";
        await this.reversePayment(record);
        await this.fail(record, "provider_rejected", adapter);
        return;
      }
      record.bookingRef = booked.bookingRef;
      record.holdRef = undefined;
    }
    record.resourceConfirmed = true;
    await this.save(record);
    if (payment?.status === "requires_capture") await this.capture(record);
    this.confirm(record);
  }

  private applyPayment(record: BookRecord, payment: StripePaymentIntent) {
    const { booking } = record;
    if (payment.status === "succeeded") {
      Object.assign(booking, { paymentState: "succeeded", paymentAction: null });
    } else if (payment.status === "requires_action" || payment.status === "requires_payment_method"
      || payment.status === "requires_confirmation") {
      Object.assign(booking, { paymentState: "requires_action", paymentAction: { clientSecret: payment.client_secret } });
    } else {
      booking.paymentState = payment.status === "canceled" ? "canceled" : "processing";
      booking.paymentAction = null;
    }
  }

  private async capture(record: BookRecord) {
    if (!record.paymentId) return;
    try {
      const paymentId = record.paymentId;
      this.applyPayment(record, await withinTimeout(() =>
        this.stripe.capturePaymentIntent(paymentId, `${record.booking.id}:capture`)));
      if (record.booking.paymentState === "canceled") await this.fail(record, "payment_declined", await this.adapterFor(record));
    } catch (error) {
      const reason = failedPaymentReason(providerCode(error));
      if (reason) {
        if (await this.reversePayment(record)) record.booking.paymentState = "failed";
        await this.fail(record, reason, await this.adapterFor(record));
      }
    }
  }

  private async releaseResource(record: BookRecord, adapter?: HoldReleasingAdapter): Promise<Release> {
    if (record.pendingClub) return "unresolved";
    if (adapter && record.bookingRef) {
      if (!adapter.capabilities.cancellations) return "rejected";
      const result = await this.clubWrite(record, adapter, "cancel", record.bookingRef);
      if (result.status === "ambiguous") return "unresolved";
      if (result.status !== "cancelled") return "rejected";
      record.bookingRef = undefined;
    }
    if (record.holdRef) {
      const releaseHold = adapter?.releaseHold?.bind(adapter);
      if (!adapter || !releaseHold) return "unresolved";
      const { holdRef } = record;
      const requestId = `${record.booking.id}:release-hold`;
      let result: ClubWriteOutcome<ReleasedHold> | ClubReconciliationResult;
      try {
        result = await withinTimeout(() => releaseHold(holdRef, requestId));
      } catch {
        result = { status: "ambiguous", reconciliationRequired: true };
      }
      if (result.status === "ambiguous") result = await this.reconcile(adapter, requestId);
      if (result.status !== "released" || result.holdRef !== holdRef) return "unresolved";
      record.holdRef = undefined;
    }
    record.resourceConfirmed = false;
    return "released";
  }

  private async reversePayment(record: BookRecord) {
    const { paymentId, booking } = record;
    if (!paymentId) return booking.paymentState !== "processing";
    if (["canceled", "failed", "refunded"].includes(booking.paymentState)) return true;
    try {
      if (booking.paymentState === "succeeded") {
        const refund = await withinTimeout(() => this.stripe.refundPayment(paymentId, `${booking.id}:refund`));
        record.refundId = refund.id;
        booking.paymentState = "refunded";
      } else {
        const cancelled = await withinTimeout(() => this.stripe.cancelPaymentIntent(paymentId, `${booking.id}:cancel-intent`));
        if (cancelled.status !== "canceled") return false;
        booking.paymentState = "canceled";
      }
      return true;
    } catch {
      return false;
    }
  }

  private async fail(record: BookRecord, reason: Booking["failureReason"], adapter?: ClubAdapter) {
    const released = await this.releaseResource(record, adapter);
    const retryable = released === "released"
      && ["failed", "refunded", "canceled", "not_required"].includes(record.booking.paymentState);
    record.inventoryBlocked = !retryable;
    Object.assign(record.booking, { status: "failed", failureReason: reason, paymentAction: null, retryable });
  }

  private async adapterFor(record: BookRecord) {
    const item = record.booking.item;
    return item.kind === "court" ? (await this.store.getClub(item.clubId))?.adapter : undefined;
  }

  private async resolvePendingClub(record: BookRecord, adapter?: ClubAdapter) {
    const pending = record.pendingClub;
    if (!pending || !adapter) return;
    const answer = await this.reconcile(adapter, pending.requestId);
    if (answer.status === outcome[pending.operation]) {
      record.pendingClub = undefined;
      if (answer.status === "held") record.holdRef = answer.holdRef;
      if (answer.status === "booked") {
        record.bookingRef = answer.bookingRef;
        record.holdRef = undefined;
        record.resourceConfirmed = true;
      }
      if (answer.status === "cancelled") {
        record.bookingRef = undefined;
        record.resourceConfirmed = false;
      }
    } else if (answer.status === "unavailable" || answer.status === "unsupported") {
      record.pendingClub = undefined;
    }
  }

  cancel(ownerId: string, bookingId: string, key: string) {
    return this.idempotent(ownerId, `cancel:${bookingId}`, key, { bookingId }, async () => {
      if (!await this.store.getOwned(ownerId, bookingId)) throw new ApiError("BOOKING_NOT_FOUND");
      if (!await this.store.lockBooking(bookingId)) throw new ApiError("IDEMPOTENCY_IN_PROGRESS");
      try {
        const record = await this.store.getOwned(ownerId, bookingId);
        if (!record) throw new ApiError("BOOKING_NOT_FOUND");
        if (record.booking.status === "cancelled") return { status: 200, body: record.booking };
        if (Date.parse(record.booking.startsAt) <= Date.now()) throw new ApiError("CANCELLATION_NOT_ALLOWED");
        const adapter = await this.adapterFor(record);
        await this.resolvePendingClub(record, adapter);
        if (record.holdRef && !record.pendingClub) {
          await this.save(record);
          throw new ApiError("CANCELLATION_NOT_ALLOWED");
        }
        const released = await this.releaseResource(record, adapter);
        if (released === "rejected") throw new ApiError("CANCELLATION_NOT_ALLOWED");
        const settled = released === "released" && await this.reversePayment(record);
        record.inventoryBlocked = !settled;
        Object.assign(record.booking, {
          status: settled ? "cancelled" : "cancellation_pending", paymentAction: null, failureReason: null, retryable: false,
        });
        await this.save(record);
        return { status: 200, body: record.booking };
      } finally {
        await this.store.unlockBooking(bookingId);
      }
    });
  }

  async receive(rawBody: Uint8Array, signature: string, secret: string, expectedAccount?: string) {
    let result: Awaited<ReturnType<StripeAdapter["verifyAndParseWebhookEvent"]>>;
    try {
      result = await withinTimeout(() => this.stripe.verifyAndParseWebhookEvent(rawBody, signature, secret));
    } catch (error) {
      switch (providerCode(error)) {
        case "invalid_webhook_signature": throw new ApiError("INVALID_WEBHOOK_SIGNATURE");
        case "invalid_webhook_event": throw new ApiError("VALIDATION_ERROR");
        default: throw new ApiError("WEBHOOK_UNAVAILABLE");
      }
    }
    if (result.status === "ignored") return;
    const { event } = result;
    const account = "account" in event ? event.account : undefined;
    if (event.livemode !== false || account !== expectedAccount) throw new ApiError("VALIDATION_ERROR");
    await this.store.atomic(() => this.acceptEvent(event, expectedAccount));
  }

  private async acceptEvent(event: StripeWebhookEvent, account?: string) {
    const identity = { id: event.id, type: event.type, livemode: event.livemode, account };
    if (!await this.store.startEvent(identity)) return;
    const object = event.data.object;
    const paymentId = event.type === "charge.refunded" ? object.payment_intent : object.id;
    let record = typeof paymentId === "string" ? await this.store.getByPayment(paymentId) : undefined;
    if (!record && typeof paymentId === "string") {
      if (await this.store.hasUnlinkedPaymentInFlight()) {
        await this.store.retryEvent(identity);
        throw new ApiError("WEBHOOK_UNAVAILABLE");
      }
      record = await this.store.getByPayment(paymentId);
    }
    if (!record || typeof paymentId !== "string") {
      await this.store.finishEvent(identity);
      return;
    }
    const bookingId = record.booking.id;
    if (!await this.store.lockBooking(bookingId)) {
      await this.store.retryEvent(identity);
      throw new ApiError("WEBHOOK_UNAVAILABLE");
    }
    try {
      const current = await this.store.getByPayment(paymentId);
      if (!current) throw new ApiError("WEBHOOK_UNAVAILABLE");
      await this.reconcilePayment(current, event);
      current.booking.updatedAt = new Date().toISOString();
      await this.store.finishEvent(identity, current);
    } catch (error) {
      await this.store.retryEvent(identity);
      throw error;
    } finally {
      await this.store.unlockBooking(bookingId);
    }
  }

  private async reconcilePayment(record: BookRecord, { type, data }: StripeWebhookEvent) {
    const { booking } = record;
    const { object } = data;
    const adapter = await this.adapterFor(record);
    if (booking.paymentState === "refunded") return;
    if (type === "payment_intent.succeeded" || type === "payment_intent.amount_capturable_updated") {
      if (typeof object.amount === "number" && object.amount !== booking.pricing.totalCents
        || typeof object.currency === "string" && object.currency.toUpperCase() !== booking.pricing.currency) {
        throw new ApiError("VALIDATION_ERROR");
      }
      if (booking.status === "confirmed") return;
      await this.resolvePendingClub(record, adapter);
      if (record.pendingClub) throw new ApiError("WEBHOOK_UNAVAILABLE");
      if (type === "payment_intent.succeeded") {
        booking.paymentState = "succeeded";
        booking.paymentAction = null;
        if (booking.status !== "pending" || !record.resourceConfirmed) {
          if (!await this.reversePayment(record)) throw new ApiError("WEBHOOK_UNAVAILABLE");
          if (booking.status === "pending") await this.fail(record, "provider_rejected", adapter);
          else if (booking.status === "cancellation_pending" && await this.releaseResource(record, adapter) === "released") {
            booking.status = "cancelled";
            record.inventoryBlocked = false;
          }
        }
      } else if (booking.status === "pending" && record.resourceConfirmed) {
        await this.capture(record);
        if (booking.paymentState === "processing") throw new ApiError("WEBHOOK_UNAVAILABLE");
      }
      this.confirm(record);
    } else if (type === "payment_intent.payment_failed" && booking.status === "pending" && booking.paymentState !== "succeeded") {
      const error = object.last_payment_error;
      const reason = failedPaymentReason(error && typeof error === "object" && "code" in error ? error.code : undefined);
      if (object.status === "requires_payment_method" && reason !== "card_expired" && booking.paymentState === "requires_action" && record.resourceConfirmed) {
        Object.assign(booking, { paymentState: "requires_action", failureReason: reason ?? "payment_declined", retryable: true });
        return;
      }
      if (await this.reversePayment(record)) booking.paymentState = "failed";
      await this.resolvePendingClub(record, adapter);
      await this.fail(record, reason ?? "payment_declined", adapter);
    } else if (type === "payment_intent.canceled" && booking.paymentState !== "succeeded"
      || type === "charge.refunded" && object.refunded === true) {
      booking.paymentState = type === "charge.refunded" ? "refunded" : "canceled";
      await this.resolvePendingClub(record, adapter);
      const release = await this.releaseResource(record, adapter);
      record.inventoryBlocked = release !== "released";
      Object.assign(booking, {
        status: booking.status === "failed" ? "failed" : release === "released" ? "cancelled" : "cancellation_pending",
        paymentAction: null,
        retryable: booking.status === "failed" && release === "released",
      });
    }
  }
}
