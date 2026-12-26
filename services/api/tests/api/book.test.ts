import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { createDeepLinkClubAdapter, createStripeTestStub, type ClubAdapter, type StripeAdapter } from "@courtside/integrations";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApiServer } from "../../src/app.js";
import { sessionCookieName } from "../../src/auth/session.js";
import { BookingService } from "../../src/booking.js";
import { MemoryAuthStore } from "../../src/db/memory-store.js";
import { MemoryBookStore } from "../../src/db/book-store.js";
import { createBookingClubFixture, createDelayedBookingFixture } from "../../src/integrations/booking-fixture.js";
import { coachProfileInput, playerProfileInput } from "../../src/schemas/profile.js";

const origin = "https://api.example.test";
const webhookSecret = "whsec_book_fixture";
const clubId = randomUUID();
const externalId = randomUUID();
const classId = randomUUID();
const hiddenId = randomUUID();
const startsAt = "2031-01-01T10:00:00Z";
const endsAt = "2031-01-01T11:00:00Z";
const nextEndsAt = "2031-01-01T12:00:00Z";
const window = `?startsAt=${startsAt}&endsAt=${endsAt}`;
const court = { kind: "court", clubId, slotRef: "c1" } as const;
const classInput = { kind: "class", classId } as const;
let server: Server;
let base: string;
let auth: MemoryAuthStore;
let bookings: MemoryBookStore;
let club: ClubAdapter;
let stripe: StripeAdapter;
let coachId: string;

beforeEach(async () => {
  auth = new MemoryAuthStore();
  coachId = (await fixture({ role: "coach" })).id;
  const clubInfo = { name: "Pilot Club", city: "Austin", state: "TX", timezone: "America/Chicago" };
  club = createBookingClubFixture({ clubId, slots: [0, 1, 2, 3, 4].map((index) => ({
    slotRef: `c${index + 1}`, startAt: index === 4 ? "2031-01-01T09:30:00Z" : startsAt,
    endAt: endsAt, clubTimeZone: clubInfo.timezone,
    quote: { currency: "USD", amountMinor: 5000 },
  })) });
  stripe = createStripeTestStub("sk_test_courtside_fixture");
  const authorize = stripe.createBookingPaymentIntent;
  stripe.createBookingPaymentIntent = (input, key) => authorize({ ...input, paymentMethodId: "pm_fixture" }, key);
  const classInfo = {
    coachUserId: coachId, name: "Clinic", startsAt, endsAt, timezone: clubInfo.timezone, currency: "USD",
    priceCents: 2000, capacity: 1, allowsMinors: false,
  };
  bookings = new MemoryBookStore({
    clubs: [
      { ...clubInfo, id: clubId, approved: true, adapter: club,
        courtNames: { c1: "Court 1", c5: "Court 1" }, courtIds: { c1: "court-1", c5: "court-1" },
        prioritySlotRefs: ["c4"] },
      { ...clubInfo, id: externalId, approved: true, externalBookingUrl: "https://club.example.test/book",
        adapter: createDeepLinkClubAdapter({ clubId: externalId, deepLinkUrl: "https://club.example.test/book" }) },
      { ...clubInfo, name: "Unapproved", id: randomUUID(), approved: false, adapter: club },
    ],
    classes: [
      { ...classInfo, id: classId, discoverable: true, code: "PUBLIC", allowsMinors: true },
      { ...classInfo, id: hiddenId, discoverable: false, code: "INVITE", startsAt: endsAt, endsAt: nextEndsAt },
    ],
  });
  server = createApiServer({
    store: auth, origin, authSecret: randomBytes(32).toString("base64url"),
    booking: { store: bookings, stripe, webhookSecret, joinRateLimit: { perIp: 10, perEmail: 4, windowMs: 60_000 } },
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server port");
  base = `http://127.0.0.1:${address.port}/api/v1`;
});

afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));

async function fixture({ role = "player", isMinor = false, screened = true }: {
  role?: "player" | "coach"; isMinor?: boolean; screened?: boolean;
} = {}) {
  const account = await auth.register({
    role, isMinor, name: null, email: `${randomUUID()}@example.test`, passwordHash: "fixture",
    ...(!screened ? { ageScreenedAt: null } : {}),
  });
  const token = randomBytes(32).toString("base64url");
  await auth.createSession({ userId: account.id, sessionToken: token, expires: new Date(Date.now() + 60_000) });
  return { id: account.id, authorization: `Bearer ${token}`, cookie: `${sessionCookieName}=${token}` };
}

function request(path: string, caller?: { authorization: string }, body?: unknown, key = randomUUID().toString()) {
  return fetch(base + path, {
    headers: { "content-type": "application/json", "idempotency-key": key, ...(caller && { authorization: caller.authorization }) },
    method: body === undefined ? "GET" : "POST",
    body: body === null ? undefined : JSON.stringify(body),
  });
}

function create(caller: { authorization: string }, item: unknown = court, key?: string) {
  return request("/bookings", caller, item, key);
}

const availability = (caller: { authorization: string }, id = clubId) =>
  request(`/clubs/${id}/availability${window}`, caller);

async function error(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ error: { code } });
}

async function webhook(type: string, paymentId: string, id = randomUUID(), valid = true) {
  const object = type === "charge.refunded" ? { payment_intent: paymentId, refunded: true } : { id: paymentId };
  const payload = JSON.stringify({ id, type, livemode: false, data: { object } }, null, 2);
  const now = Math.floor(Date.now() / 1000);
  const digest = createHmac("sha256", valid ? webhookSecret : "whsec_invalid").update(`${now}.`).update(payload).digest("hex");
  return fetch(base + "/webhooks/stripe", {
    method: "POST", headers: { "content-type": "application/json", "stripe-signature": `t=${now},v1=${digest}` }, body: payload,
  });
}

it("discovers approved clubs and live slots, but never treats a deep-link or outage as a reservation", async () => {
  const player = await fixture();
  await error(await request("/clubs"), 401, "UNAUTHENTICATED");
  const page = await (await request("/clubs?city=Austin&state=TX&limit=1", player)).json();
  expect(page.items).toHaveLength(1);
  const next = await (await request(`/clubs?city=Austin&state=TX&cursor=${page.nextCursor}`, player)).json();
  expect([...page.items, ...next.items]).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: clubId, bookingMode: "integrated", externalBookingUrl: null }),
    expect.objectContaining({ id: externalId, bookingMode: "external_link", externalBookingUrl: "https://club.example.test/book" }),
  ]));
  expect(next.nextCursor).toBeNull();
  const slots = await availability(player);
  expect(slots.status).toBe(200);
  expect(await slots.json()).toMatchObject({ items: [expect.objectContaining({ slotRef: "c1", courtName: "Court 1", priceCents: 5000 }),
    ...Array(3).fill(expect.any(Object))], nextCursor: null });
  await error(await availability(player, externalId), 409, "EXTERNAL_BOOKING_REQUIRED");
  await error(await availability(player, randomUUID()), 404, "CLUB_NOT_FOUND");
  const unavailable = vi.spyOn(club, "getAvailability").mockRejectedValue(new Error("fixture outage"));
  await error(await availability(player), 503, "BOOKING_PROVIDER_UNAVAILABLE");
  expect(unavailable.mock.calls.length).toBeGreaterThan(1);
});

it("lists slots whose starts are in the requested window even when their ends are outside it", async () => {
  const player = await fixture();
  const path = `/clubs/${clubId}/availability`;
  const result = await request(`${path}?startsAt=${startsAt}&endsAt=2031-01-01T10:30:00Z`, player);
  expect(result.status).toBe(200);
  expect((await result.json()).items.map((slot: { slotRef: string }) => slot.slotRef)).toEqual(["c1", "c2", "c3", "c4"]);
  const before = await request(`${path}?startsAt=2031-01-01T09:45:00Z&endsAt=${startsAt}`, player);
  expect(await before.json()).toEqual({ items: [], nextCursor: null });
});

it("reconciles a signed refund webhook sent with the fixture public payment intent ID", async () => {
  Object.assign(stripe, createDelayedBookingFixture());
  const player = await fixture();
  await availability(player);
  const { id, paymentAction } = await (await create(player)).json();
  const paymentId = paymentAction.clientSecret.split("_secret_")[0];
  expect((await webhook("payment_intent.succeeded", paymentId)).status).toBe(204);
  expect((await webhook("charge.refunded", paymentId)).status).toBe(204);
  expect(await (await request(`/bookings/${id}`, player)).json()).toMatchObject({
    status: "cancelled", paymentState: "refunded",
  });
});

it("hides expired court slots and rejects booking a previously advertised slot without payment", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(Date.parse(startsAt) - 1_000);
    const player = await fixture();
    expect(await (await availability(player)).json()).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ slotRef: court.slotRef })]),
    });

    vi.setSystemTime(endsAt);
    const activePlayer = await fixture();
    const payment = vi.spyOn(stripe, "createBookingPaymentIntent");
    const slots = await availability(activePlayer);
    expect(slots.status).toBe(200);
    expect.soft(await slots.json()).toEqual({ items: [], nextCursor: null });
    const response = await create(activePlayer);
    expect.soft(response.status).toBe(409);
    expect.soft(await response.json()).toMatchObject({ error: { code: "BOOKING_UNAVAILABLE" } });
    expect(payment).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("does not convert an existing hold or capture payment if the slot expires during authorization", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(Date.parse(endsAt) - 1_000);
    const player = await fixture();
    await availability(player);
    const hold = vi.spyOn(club, "hold");
    const book = vi.spyOn(club, "book");
    const capture = vi.spyOn(stripe, "capturePaymentIntent");
    const authorize = stripe.createBookingPaymentIntent;
    vi.spyOn(stripe, "createBookingPaymentIntent").mockImplementation(async (...args) => {
      const intent = await authorize(...args);
      vi.setSystemTime(endsAt);
      return intent;
    });
    expect(await (await create(player)).json()).toMatchObject({
      status: "failed", paymentState: "canceled", failureReason: "provider_rejected",
    });
    expect(hold).toHaveBeenCalledTimes(1);
    expect(book).not.toHaveBeenCalled();
    expect(capture).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("holds, authorizes, books and captures in order; replays without duplicating a charge or outbox event", async () => {
  const player = await fixture();
  const other = await fixture();
  const hold = vi.spyOn(club, "hold");
  const payment = vi.spyOn(stripe, "createBookingPaymentIntent");
  const book = vi.spyOn(club, "book");
  const capture = vi.spyOn(stripe, "capturePaymentIntent");
  await availability(player);
  const created = await create(player, court, "same");
  expect(created.status).toBe(201);
  const result = await created.json();
  expect(result).toMatchObject({ status: "confirmed", paymentState: "succeeded",
    pricing: { subtotalCents: 5000, feeCents: 400, totalCents: 5400, currency: "USD" } });
  expect([hold, payment, book, capture].map((spy) => spy.mock.invocationCallOrder[0]))
    .toEqual([hold, payment, book, capture].map((spy) => spy.mock.invocationCallOrder[0]).sort((a, b) => a - b));
  expect(hold.mock.calls[0][0]).toBe("c1");
  const replay = await create(player, { slotRef: "c1", clubId, kind: "court" }, "same");
  expect(replay.status).toBe(201);
  expect(await replay.json()).toEqual(result);
  await error(await create(player, { ...court, slotRef: "c2" }, "same"), 409, "IDEMPOTENCY_CONFLICT");
  await error(await create(other), 409, "BOOKING_CONFLICT");
  await error(await request(`/bookings/${result.id}`, other), 404, "BOOKING_NOT_FOUND");
  expect(await (await request("/bookings", other)).json()).toEqual({ items: [], nextCursor: null });
  expect(await (await request("/bookings", player)).json()).toEqual({ items: [result], nextCursor: null });
  expect(bookings.getOutbox(result.id).map(({ channel }) => channel).sort()).toEqual(["email", "push"]);
  expect(capture).toHaveBeenCalledTimes(1);
});

it("returns in-progress for concurrent keys and reconciles ambiguous club writes before capture", async () => {
  const player = await fixture();
  await availability(player);
  let started!: () => void;
  const called = new Promise<void>((resolve) => { started = resolve; });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const realBook = club.book.bind(club);
  vi.spyOn(club, "book").mockImplementation(async (...args) => {
    await realBook(...args);
    started();
    await gate;
    return { status: "ambiguous", reconciliationRequired: true };
  });
  const reconcile = vi.spyOn(club, "reconcileOperation");
  const first = create(player, court, "in-flight");
  await called;
  try {
    await error(await create(player, court, "in-flight"), 409, "IDEMPOTENCY_IN_PROGRESS");
    await error(await create(player, court, "in-flight-new-key"), 409, "BOOKING_CONFLICT");
  } finally {
    release();
  }
  expect(await (await first).json()).toMatchObject({ status: "confirmed" });
  expect(reconcile).toHaveBeenCalledTimes(1);
});

it.each(["released", "unsupported"] as const)("handles the %s hold-release outcome after payment failure", async (status) => {
  const player = await fixture();
  await availability(player);
  const releaseHold = vi.fn(async (holdRef: string) => status === "released"
    ? { status, holdRef }
    : { status });
  Object.assign(club, { releaseHold });
  const held = vi.spyOn(club, "hold");
  const cancel = vi.spyOn(club, "cancel");
  vi.spyOn(stripe, "createBookingPaymentIntent")
    .mockRejectedValueOnce(Object.assign(new Error("fixture decline"), { code: "CARD_EXPIRED" }));
  const failure = await (await create(player)).json();
  const hold = await held.mock.results[0].value;
  if (hold.status !== "held") throw new Error("Expected a held court slot");
  expect.soft(releaseHold).toHaveBeenCalledWith(hold.holdRef, expect.any(String));
  const released = status === "released";
  expect(failure).toMatchObject({ status: "failed", failureReason: "card_expired", retryable: released });
  expect(bookings.getOwned(player.id, failure.id)).toMatchObject({
    inventoryBlocked: !released, holdRef: released ? undefined : hold.holdRef,
  });
  expect(cancel).not.toHaveBeenCalled();
});

it("cancels authorization after club rejection and preserves unresolved holds after payment failure", async () => {
  const player = await fixture();
  await availability(player);
  vi.spyOn(club, "releaseHold").mockResolvedValue({ status: "unsupported" });
  const cancelClub = vi.spyOn(club, "cancel");
  const cancelIntent = vi.spyOn(stripe, "cancelPaymentIntent");
  const realPayment = stripe.createBookingPaymentIntent.bind(stripe);
  vi.spyOn(stripe, "createBookingPaymentIntent")
    .mockRejectedValueOnce(Object.assign(new Error("fixture decline"), { code: "CARD_EXPIRED" }))
    .mockImplementation(realPayment);
  const failure = await (await create(player)).json();
  expect(failure).toMatchObject({ status: "failed", failureReason: "card_expired", retryable: false });
  expect(bookings.getOwned(player.id, failure.id)?.holdRef).toEqual(expect.any(String));
  await error(await create(player), 409, "BOOKING_CONFLICT");
  vi.spyOn(club, "book").mockResolvedValueOnce({ status: "unavailable" });
  const rejected = await (await create(player, { ...court, slotRef: "c2" })).json();
  expect(rejected).toMatchObject({ status: "failed", failureReason: "provider_rejected", paymentState: "canceled" });
  const [paymentId] = cancelIntent.mock.calls[0];
  expect((await webhook("payment_intent.canceled", paymentId)).status).toBe(204);
  expect(await (await request(`/bookings/${rejected.id}`, player)).json()).toMatchObject({
    status: "failed", failureReason: "provider_rejected", paymentState: "canceled", retryable: false,
  });
  expect(bookings.getOwned(player.id, rejected.id)?.holdRef).toEqual(expect.any(String));
  await error(await create(player, { ...court, slotRef: "c2" }), 409, "BOOKING_CONFLICT");
  expect(cancelIntent).toHaveBeenCalledTimes(1);
  expect(cancelClub).not.toHaveBeenCalled();
});

it("requires screened adults and an eligible published coach for lessons and blocks overlaps", async () => {
  const adult = await fixture();
  const kid = await fixture({ isMinor: true });
  const unscreened = await fixture({ screened: false });
  const minorCoach = await fixture({ role: "coach", isMinor: true });
  const lesson = { kind: "lesson", coachUserId: coachId, startsAt, endsAt, slotRef: "lesson-1" };
  await error(await create(unscreened, lesson), 403, "AGE_INELIGIBLE");
  await error(await create(kid, lesson), 403, "MINOR_BOOKING_RESTRICTED");
  await error(await create(adult, lesson), 404, "COACH_NOT_FOUND");
  const profile = coachProfileInput.parse({ isPublic: true });
  await auth.putCoachProfile(minorCoach.id, profile);
  await error(await create(adult, { ...lesson, coachUserId: minorCoach.id }), 404, "COACH_NOT_FOUND");
  await auth.putCoachProfile(coachId, profile);
  auth.setCoachAvailability(coachId, { timezone: "UTC", items: [
    { slotRef: "lesson-1", startsAt, endsAt, durationMinutes: 60, priceCents: 4000, currency: "USD", bookable: true },
  ] });
  expect(await (await create(adult, lesson)).json()).toMatchObject({ status: "confirmed", item: lesson });
  await error(await create(adult, lesson), 409, "BOOKING_CONFLICT");
});

it("rejects overlapping court reservations under different provider slot references", async () => {
  const player = await fixture();
  const other = await fixture();
  await request(`/clubs/${clubId}/availability?startsAt=2031-01-01T09:30:00Z&endsAt=${endsAt}`, player);
  expect((await create(player)).status).toBe(201);
  await error(await create(other, { ...court, slotRef: "c5" }), 409, "BOOKING_CONFLICT");
  expect((await create(other, { ...court, slotRef: "c2" })).status).toBe(201);
});

it.each(["lesson", "class"])("rejects a coach schedule overlap when a %s was booked first", async (first) => {
  const player = await fixture();
  const other = await fixture();
  await auth.putCoachProfile(coachId, coachProfileInput.parse({ isPublic: true }));
  const opening = { slotRef: "lesson-1", startsAt, endsAt: "2031-01-01T10:30:00Z" };
  auth.setCoachAvailability(coachId, { timezone: "UTC", items: [
    { ...opening, durationMinutes: 30, priceCents: 4000, currency: "USD", bookable: true },
  ] });
  const lesson = { kind: "lesson", coachUserId: coachId, ...opening };
  const [initial, overlapping] = first === "lesson" ? [lesson, classInput] : [classInput, lesson];
  expect((await create(player, initial)).status).toBe(201);
  await error(await create(other, overlapping), 409, "BOOKING_CONFLICT");
});

it("binds verified webhook events to the configured Stripe account and deduplicates within that account", async () => {
  const event = { id: "evt_shared", type: "payment_intent.succeeded", livemode: false as const, data: { object: {} } };
  const verify = vi.spyOn(stripe, "verifyAndParseWebhookEvent").mockResolvedValue({
    status: "accepted", event,
  });
  const finish = vi.spyOn(bookings, "finishEvent");
  const service = new BookingService(bookings, auth, stripe);
  const receive = (account?: string) => service.receive(Buffer.alloc(0), "verified", webhookSecret, account);
  await receive();
  await receive();
  expect(finish).toHaveBeenCalledTimes(1);
  const connectedEvent = { ...event, account: "acct_one" };
  verify.mockResolvedValue({ status: "accepted", event: connectedEvent });
  await expect(receive("acct_other")).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  await expect(receive()).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  await receive("acct_one");
  await receive("acct_one");
  expect(finish).toHaveBeenCalledTimes(2);
});

it("protects invite-only classes, shares capacity across class entry points, and rate-limits code guesses", async () => {
  const player = await fixture();
  const second = await fixture();
  const minor = await fixture({ isMinor: true });
  const unscreened = await fixture({ screened: false });
  const join = (caller: { authorization: string }, code = "INVITE", key?: string) =>
    request("/classes/join-by-code", caller, { code }, key);
  const listing = await (await request("/classes", player)).json();
  expect(listing).toMatchObject({ items: [{ id: classId }], nextCursor: null });
  expect(listing.items[0]).not.toHaveProperty("code");
  await error(await create(player, { ...classInput, classId: hiddenId }), 404, "BOOKABLE_ITEM_NOT_FOUND");
  await error(await join(unscreened), 403, "AGE_INELIGIBLE");
  await error(await join(minor), 403, "MINOR_BOOKING_RESTRICTED");
  const joined = await join(player, "INVITE", "same");
  expect(joined.status).toBe(201);
  const result = await joined.json();
  expect(result).toMatchObject({ status: "confirmed", item: { kind: "class", classId: hiddenId } });
  expect((await join(player, "INVITE", "same")).status).toBe(201);
  const existing = await join(player);
  expect(existing.status).toBe(200);
  expect(await existing.json()).toEqual(result);
  await error(await join(second), 409, "BOOKING_UNAVAILABLE");
  expect((await create(minor, classInput)).status).toBe(201);
  await error(await join(second, "PUBLIC"), 409, "BOOKING_UNAVAILABLE");
  await error(await join(player, "unknown"), 404, "CLASS_CODE_NOT_FOUND");
  await error(await join(player, "unknown"), 404, "CLASS_CODE_NOT_FOUND");
  const limited = await join(player, "unknown");
  expect(limited.headers.get("retry-after")).toMatch(/^\d+$/);
  await error(limited, 429, "RATE_LIMITED");
});

it("rate-limits class-code guesses across accounts from the same IP", async () => {
  for (let index = 0; index < 10; index++) {
    await error(await request("/classes/join-by-code", await fixture(), { code: "unknown" }), 404, "CLASS_CODE_NOT_FOUND");
  }
  const limited = await request("/classes/join-by-code", await fixture(), { code: "unknown" });
  expect(limited.headers.get("retry-after")).toMatch(/^\d+$/);
  await error(limited, 429, "RATE_LIMITED");
});

it("calculates server fees per tier, protects priority slots, validates keys and requires browser CSRF", async () => {
  const players = await Promise.all([fixture(), fixture(), fixture()]);
  await availability(players[0]);
  for (const [index, tier] of ["qualis", "masters", "grand_slam"].entries()) {
    const player = players[index];
    const { profile } = (await auth.putPlayerProfile(player.id, playerProfileInput.parse({})))!;
    profile.subscriptionTier = tier as typeof profile.subscriptionTier;
    const booked = await create(player, { ...court, slotRef: `c${index + 1}` });
    expect(booked.status).toBe(201);
    expect(await booked.json()).toMatchObject({ pricing: { feeCents: [400, 100, 0][index] } });
  }
  await error(await create(players[0], { ...court, slotRef: "c4" }), 403, "ENTITLEMENT_REQUIRED");
  auth.setEntitlementRecord(players[0].id, { grantedEntitlements: ["booking.priority"] });
  expect((await create(players[0], { ...court, slotRef: "c4" })).status).toBe(201);
  await error(await create(players[0], court, ""), 400, "VALIDATION_ERROR");
  await error(await fetch(base + "/bookings", {
    method: "POST", headers: { cookie: players[0].cookie, origin, "content-type": "application/json", "idempotency-key": "cookie" },
    body: JSON.stringify(court),
  }), 403, "CSRF_INVALID");
});

it("hides foreign cancellations and refunds a captured payment only once across distinct keys", async () => {
  const player = await fixture();
  const other = await fixture();
  await availability(player);
  const { id } = await (await create(player)).json();
  const path = `/bookings/${id}/cancel`;
  const refund = vi.spyOn(stripe, "refundPayment");
  const cancel = vi.spyOn(club, "cancel");
  await error(await request(path, other, null), 404, "BOOKING_NOT_FOUND");
  for (const key of ["cancel1", "cancel1", "cancel2"]) {
    const response = await request(path, player, null, key);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "cancelled", paymentState: "refunded" });
  }
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(refund).toHaveBeenCalledTimes(1);
});

it("retries cancellation with the same key after reconciliation releases the booking lock", async () => {
  const player = await fixture();
  await availability(player);
  const { id } = await (await create(player)).json();
  const path = `/bookings/${id}/cancel`;
  expect(bookings.lockBooking(id)).toBe(true);
  await error(await request(path, player, null, "retry-cancel"), 409, "IDEMPOTENCY_IN_PROGRESS");
  bookings.unlockBooking(id);
  const cancelled = await request(path, player, null, "retry-cancel");
  expect(cancelled.status).toBe(200);
  expect(await cancelled.json()).toMatchObject({ status: "cancelled", failureReason: null });
});

it("verifies raw Stripe events, deduplicates replay, and reconciles pending payments and outbox", async () => {
  const player = await fixture();
  await availability(player);
  const payment = stripe.createBookingPaymentIntent.bind(stripe);
  const intent = vi.spyOn(stripe, "createBookingPaymentIntent").mockImplementation(async (input, key) => ({
    ...await payment(input, key), status: "requires_action",
  }));
  const cancelIntent = vi.spyOn(stripe, "cancelPaymentIntent");
  const cancelClub = vi.spyOn(club, "cancel");
  const booking = await (await create(player)).json();
  expect(booking).toMatchObject({ status: "pending", paymentState: "requires_action", paymentAction: { clientSecret: expect.any(String) } });
  const { id } = await intent.mock.results[0].value;
  await error(await webhook("payment_intent.succeeded", id, randomUUID(), false), 400, "INVALID_WEBHOOK_SIGNATURE");
  const event = randomUUID();
  expect((await webhook("payment_intent.succeeded", id, event)).status).toBe(204);
  expect((await webhook("payment_intent.payment_failed", id, event)).status).toBe(204);
  expect((await webhook("payment_intent.payment_failed", id)).status).toBe(204);
  expect(await (await request(`/bookings/${booking.id}`, player)).json()).toMatchObject({
    status: "confirmed", paymentState: "succeeded", paymentAction: null,
  });
  expect(bookings.getOutbox(booking.id)).toHaveLength(2);
  const pending = await (await create(player, { ...court, slotRef: "c2" })).json();
  const second = await intent.mock.results[1].value;
  expect((await webhook("payment_intent.payment_failed", second.id)).status).toBe(204);
  expect(cancelIntent).toHaveBeenCalledWith(second.id, expect.any(String));
  expect(cancelClub).toHaveBeenCalledTimes(1);
  expect(await (await request(`/bookings/${pending.id}`, player)).json()).toMatchObject({
    status: "failed", paymentState: "failed", failureReason: "payment_declined",
  });
  const third = await (await create(player, { ...court, slotRef: "c3" })).json();
  const thirdIntent = await intent.mock.results[2].value;
  expect((await webhook("payment_intent.canceled", thirdIntent.id)).status).toBe(204);
  expect(await (await request(`/bookings/${third.id}`, player)).json()).toMatchObject({
    status: "cancelled", paymentState: "canceled",
  });
});

it("lets Stripe retry an event received before its payment intent is linked", async () => {
  const player = await fixture();
  await availability(player);
  let started!: (paymentId: string) => void;
  const unlinked = new Promise<string>((resolve) => { started = resolve; });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const payment = stripe.createBookingPaymentIntent.bind(stripe);
  vi.spyOn(stripe, "createBookingPaymentIntent").mockImplementation(async (...args) => {
    const intent = await payment(...args);
    started(intent.id);
    await gate;
    return { ...intent, status: "requires_action" };
  });
  const event = randomUUID();
  const creation = create(player);
  const id = await unlinked;
  try {
    await error(await webhook("payment_intent.succeeded", id, event), 503, "WEBHOOK_UNAVAILABLE");
  } finally {
    release();
  }
  const booking = await (await creation).json();
  expect((await webhook("payment_intent.succeeded", id, event)).status).toBe(204);
  expect(await (await request(`/bookings/${booking.id}`, player)).json()).toMatchObject({
    status: "confirmed", paymentState: "succeeded",
  });
  expect(bookings.getOutbox(booking.id)).toHaveLength(2);
  expect((await webhook("payment_intent.succeeded", randomUUID())).status).toBe(204);
});
