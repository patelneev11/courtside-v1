import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { Pool } from "pg";
import { expect, it } from "vitest";
import { createApiServer } from "../../src/app.js";
import type { Booking } from "../../src/client/generated.js";
import { PostgresBookStore } from "../../src/db/postgres-book-store.js";
import { PostgresAuthStore } from "../../src/db/postgres-store.js";
import { createDelayedBookingFixture } from "../../src/integrations/booking-fixture.js";

const { TEST_AUTH_DATABASE_URL, TEST_APP_DATABASE_URL, TEST_SERVICE_DATABASE_URL } = process.env;
const webhookSecret = "whsec_postgres_booking_fixture";
const createPool = (connectionString: string | undefined) => new Pool({ connectionString, connectionTimeoutMillis: 2000 });
const phase2 = await (async () => {
  if (!TEST_AUTH_DATABASE_URL || !TEST_APP_DATABASE_URL || !TEST_SERVICE_DATABASE_URL) return false;
  const app = createPool(TEST_APP_DATABASE_URL);
  const service = createPool(TEST_SERVICE_DATABASE_URL);
  try {
    return await new PostgresBookStore(app, service).ready();
  } finally {
    await Promise.all([app.end(), service.end()]);
  }
})();

it.skipIf(!phase2)("persists Postgres bookings, sanitized replays, Stripe deduplication and confirmation outbox", async () => {
  const auth = createPool(TEST_AUTH_DATABASE_URL);
  const app = createPool(TEST_APP_DATABASE_URL);
  const service = new Pool({ connectionString: TEST_SERVICE_DATABASE_URL, connectionTimeoutMillis: 2000, max: 1 });
  const store = new PostgresAuthStore(auth, app, service);
  const club = randomUUID();
  const hiddenClub = randomUUID();
  const court = randomUUID();
  const slot = randomUUID();
  const classId = randomUUID();
  const opening = randomUUID();
  const city = `Fixture-${club}`;
  const future = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
  const starts = future(24);
  const ends = future(25);
  const sessionSecret = randomBytes(32).toString("base64url");

  async function caller(role: "player" | "coach") {
    const { id } = await store.register({
      email: `${randomUUID()}@example.test`, role, name: null, isMinor: false, passwordHash: "",
    });
    const token = randomBytes(32).toString("base64url");
    await store.createSession({ userId: id, sessionToken: token, expires: new Date(future(1)) });
    return { id, authorization: `Bearer ${token}` };
  }

  async function serve<T>(run: (base: string) => Promise<T>, paymentsEnabled = true, webhookAccount?: string) {
    const server = createApiServer({
      store, origin: "http://127.0.0.1", authSecret: sessionSecret,
      booking: {
        store: new PostgresBookStore(app, service, true), stripe: createDelayedBookingFixture(), webhookSecret, paymentsEnabled, webhookAccount,
      },
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No test server port");
      return await run(`http://127.0.0.1:${address.port}/api/v1`);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  function request(base: string, path: string, authorization: string, method = "GET", body?: unknown, key?: string) {
    return fetch(base + path, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { authorization, "content-type": "application/json", ...(key && { "idempotency-key": key }) },
    });
  }

  try {
    const [player, stranger, coach] = await Promise.all([caller("player"), caller("player"), caller("coach")]);
    await service.query(
      `INSERT INTO app.clubs (id, name, address, city, state, zip, timezone, is_public)
       VALUES ($1, 'Fixture Club', '1 Fixture Way', $3, 'TX', '78701', 'UTC', true),
              ($2, 'Private Club', '1 Fixture Way', $3, 'TX', '78701', 'UTC', false)`, [club, hiddenClub, city],
    );
    await service.query("INSERT INTO app.courts (id, club_id, name, surface) VALUES ($1, $2, 'Court 1', 'hard')", [court, club]);
    await service.query(
      "INSERT INTO app.court_availability (id, court_id, club_id, starts_at, ends_at, price_cents) VALUES ($1, $2, $3, $4, $5, 5000)",
      [slot, court, club, starts, ends],
    );
    const item = { kind: "court", clubId: club, slotRef: slot };
    const create = (base: string, body: unknown) => request(base, "/bookings", player.authorization, "POST", body, "same-key");
    const booking = await serve(async (base) => {
      const put = await request(base, "/profiles/coach/me", coach.authorization, "PUT", { isPublic: true });
      expect(put.status, await put.text()).toBe(201);
      await service.query(
        `INSERT INTO app.coach_classes (id, coach_id, club_id, title, starts_at, ends_at, max_players, status, is_public)
         VALUES ($1, $2, $3, 'Fixture Class', $4, $5, 1, 'published', true)`, [classId, coach.id, club, starts, ends],
      );
      await service.query(
        `INSERT INTO app.coach_openings (id, coach_id, club_id, starts_at, ends_at, rate_cents)
         VALUES ($1, $2, $3, $4, $5, 0)`, [opening, coach.id, club, future(26), future(27)],
      );
      const classes = await request(base, "/classes", player.authorization);
      expect(classes.status).toBe(200);
      expect(await classes.json()).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ id: classId })]) });
      const clubs = await request(base, `/clubs?city=${city}`, player.authorization);
      expect(clubs.status).toBe(200);
      expect(await clubs.json()).toMatchObject({ items: [{ id: club }] });
      const empty = await request(base, "/bookings", player.authorization);
      expect(empty.status).toBe(200);
      expect(await empty.json()).toEqual({ items: [], nextCursor: null });
      const availability = await request(base, `/clubs/${club}/availability?startsAt=${starts}&endsAt=${ends}`, player.authorization);
      expect(availability.status).toBe(200);
      expect(await availability.json()).toMatchObject({ items: [{ slotRef: slot, courtName: "Court 1" }] });
      await service.query("UPDATE app.court_availability SET price_cents = 6000 WHERE id = $1", [slot]);
      const refreshed = await request(base, `/clubs/${club}/availability?startsAt=${starts}&endsAt=${ends}`, player.authorization);
      expect(await refreshed.json()).toMatchObject({ items: [{ slotRef: slot, priceCents: 6000 }] });
      const response = await create(base, item);
      const created = await response.json() as Booking;
      expect(response.status, JSON.stringify(created)).toBe(201);
      expect(created).toMatchObject({ status: "pending", paymentState: "requires_action", pricing: { subtotalCents: 6000 } });
      expect(created.paymentAction?.clientSecret).toMatch(/^pi_/);
      const addedSlot = randomUUID(), addedStart = future(31), addedEnd = future(32);
      await service.query(
        "INSERT INTO app.court_availability (id, court_id, club_id, starts_at, ends_at, price_cents) VALUES ($1,$2,$3,$4,$5,0)",
        [addedSlot, court, club, addedStart, addedEnd],
      );
      const added = await request(base, `/clubs/${club}/availability?startsAt=${addedStart}&endsAt=${addedEnd}`, player.authorization);
      expect(await added.json()).toMatchObject({ items: [{ slotRef: addedSlot, priceCents: 0 }] });
      const free = await request(base, "/bookings", player.authorization, "POST", { ...item, slotRef: addedSlot }, "free-court");
      expect(free.status).toBe(201);
      const freeBooking = await free.json() as Booking;
      expect(freeBooking).toMatchObject({ status: "confirmed", paymentState: "not_required" });
      await service.query("UPDATE app.court_availability SET price_cents = 2000 WHERE id = $1", [slot]);
      const cancelled = await request(base, `/bookings/${freeBooking.id}/cancel`, player.authorization, "POST", undefined, "cancel-free");
      expect(cancelled.status).toBe(200);
      expect(await cancelled.json()).toMatchObject({ status: "cancelled" });
      return created;
    });

    const { rows: [stored] } = await service.query(
      "SELECT response_status, response_body FROM app.idempotency_keys WHERE user_id = $1 AND operation = 'create' AND key = 'same-key'",
      [player.id],
    );
    expect(stored).toMatchObject({ response_status: 201, response_body: { response: { body: { id: booking.id, paymentAction: null } } } });
    expect(JSON.stringify(stored)).not.toContain("clientSecret");
    expect(JSON.stringify(stored)).not.toContain(booking.paymentAction!.clientSecret);
    const eventId = `evt_${randomUUID()}`;
    const intent = booking.paymentAction!.clientSecret.split("_secret_")[0];
    const timestamp = Math.floor(Date.now() / 1000);
    const payload = JSON.stringify({
      id: eventId, type: "payment_intent.succeeded", livemode: false,
      data: { object: { id: intent, amount: booking.pricing.totalCents, currency: "usd" } },
    });
    const signature = createHmac("sha256", webhookSecret).update(`${timestamp}.${payload}`).digest("hex");
    const webhook = (base: string, digest = signature) => fetch(base + "/webhooks/stripe", {
      method: "POST", body: payload, headers: { "stripe-signature": `t=${timestamp},v1=${digest}` },
    });

    await serve(async (base) => {
      const replay = await create(base, item);
      expect(replay.status).toBe(201);
      expect(await replay.json()).toEqual(booking);
      const conflict = await create(base, { ...item, slotRef: randomUUID() });
      expect(conflict.status).toBe(409);
      expect(await conflict.json()).toMatchObject({ error: { code: "IDEMPOTENCY_CONFLICT" } });
      expect((await request(base, `/bookings/${booking.id}`, stranger.authorization)).status).toBe(404);
      expect((await webhook(base, "0".repeat(64))).status).toBe(400);
      const accepted = await webhook(base);
      expect(accepted.status, await accepted.text()).toBe(204);
      const listed = await request(base, "/bookings", player.authorization);
      expect(listed.status).toBe(200);
      expect(await listed.json()).toMatchObject({
        items: expect.arrayContaining([expect.objectContaining({ id: booking.id, status: "confirmed", paymentState: "succeeded" })]),
      });
      const classItem = { kind: "class", classId };
      const seat = await request(base, "/bookings", player.authorization, "POST", classItem, "class-seat");
      expect(seat.status).toBe(201);
      expect(await seat.json()).toMatchObject({ status: "confirmed", paymentState: "not_required" });
      const full = await request(base, "/bookings", stranger.authorization, "POST", classItem, "class-seat");
      expect(full.status).toBe(409);
      expect(await full.json()).toMatchObject({ error: { code: "BOOKING_UNAVAILABLE" } });
      const openings = await request(base, `/coaches/${coach.id}/availability?startsAt=${ends}&endsAt=${future(28)}`, player.authorization);
      expect(openings.status).toBe(200);
      const { items: [{ startsAt, endsAt }] } = await openings.json();
      const lesson = await request(base, "/bookings", player.authorization, "POST", {
        kind: "lesson", coachUserId: coach.id, slotRef: opening, startsAt, endsAt,
      }, "lesson");
      expect(lesson.status).toBe(201);
      const confirmedLesson = await lesson.json() as Booking;
      expect(confirmedLesson).toMatchObject({ status: "confirmed", paymentState: "not_required" });
      const confirmedClass = await service.query<{ id: string }>(
        "SELECT id FROM app.class_rosters WHERE class_id = $1 AND player_id = $2", [classId, player.id],
      );
      for (const id of [confirmedLesson.id, confirmedClass.rows[0].id]) {
        const outbox = await service.query("SELECT channel FROM app.booking_confirmation_outbox WHERE booking_id = $1 ORDER BY channel", [id]);
        expect(outbox.rows).toEqual([{ channel: "email" }, { channel: "push" }]);
      }

      const paidStart = future(29), paidEnd = future(30);
      const { rows: [paid] } = await service.query<{ id: string }>(
        "INSERT INTO app.coach_openings (coach_id, starts_at, ends_at, rate_cents) VALUES ($1,$2,$3,5000) RETURNING id",
        [coach.id, paidStart, paidEnd],
      );
      const paidItem = { kind: "lesson", coachUserId: coach.id, slotRef: paid.id, startsAt: paidStart, endsAt: paidEnd };
      await serve(async (disabledBase) => {
        const disabled = await request(disabledBase, "/bookings", player.authorization, "POST", paidItem, "disabled");
        expect(disabled.status).toBe(503);
        expect(await disabled.json()).toMatchObject({ error: { code: "BOOKING_PROVIDER_UNAVAILABLE" } });
      }, false);
      const pendingResponse = await request(base, "/bookings", player.authorization, "POST", paidItem, "paid-lesson");
      expect(pendingResponse.status).toBe(201);
      const pending = await pendingResponse.json() as Booking;
      expect(pending).toMatchObject({ status: "pending", paymentState: "requires_action" });
      const duplicate = await request(base, "/bookings", player.authorization, "POST", paidItem, "duplicate-paid-lesson");
      expect(duplicate.status).toBe(409);
      expect(await duplicate.json()).toMatchObject({ error: { code: "BOOKING_CONFLICT" } });
      const lessonAvailability = () => request(base, `/coaches/${coach.id}/availability?startsAt=${paidStart}&endsAt=${paidEnd}`, stranger.authorization);
      expect(await (await lessonAvailability()).json()).toMatchObject({ items: [] });
      const decline = async (target: Booking, code: string) => {
        const failed = JSON.stringify({
          id: randomUUID(), type: "payment_intent.payment_failed", livemode: false, data: { object: {
            id: target.paymentAction!.clientSecret.split("_secret_")[0], status: "requires_payment_method",
            last_payment_error: { code },
          } },
        });
        const failedDigest = createHmac("sha256", webhookSecret).update(`${timestamp}.${failed}`).digest("hex");
        expect((await fetch(base + "/webhooks/stripe", {
          method: "POST", body: failed, headers: { "stripe-signature": `t=${timestamp},v1=${failedDigest}` },
        })).status).toBe(204);
      };
      await decline(pending, "card_declined");
      const lessonPath = `/bookings/${pending.id}`;
      expect(await (await request(base, lessonPath, player.authorization)).json())
        .toMatchObject({ status: "pending", failureReason: "payment_declined" });
      const cancelled = await request(base, lessonPath + "/cancel", player.authorization, "POST", undefined, "cancel-paid");
      expect(cancelled.status).toBe(200);
      for (const response of [cancelled, await request(base, lessonPath, player.authorization)]) {
        expect(await response.json()).toMatchObject({ status: "cancelled", failureReason: null });
      }
      expect(await (await lessonAvailability()).json()).toMatchObject({ items: [{ slotRef: paid.id }] });
      const rebooked = await request(base, "/bookings", player.authorization, "POST", paidItem, "rebook-lesson");
      expect(rebooked.status).toBe(201);
      const rebookedLesson = await rebooked.json() as Booking;
      await decline(rebookedLesson, "expired_card");
      expect(await (await request(base, `/bookings/${rebookedLesson.id}`, player.authorization)).json())
        .toMatchObject({ status: "failed", failureReason: "card_expired", retryable: true });
    });
    const events = (account: string | null = null) => service.query(
      "SELECT payment_id, event_type, processed_at FROM app.payment_events WHERE stripe_event_id = $1",
      [JSON.stringify([false, account, eventId])],
    );
    const beforeReplay = (await events()).rows;
    expect(beforeReplay).toEqual([{
      payment_id: booking.id, event_type: "payment_intent.succeeded", processed_at: expect.any(Date),
    }]);
    await serve(async (base) => {
      expect((await webhook(base)).status).toBe(204);
    });
    expect((await events()).rows).toEqual(beforeReplay);
    const account = "acct_fixture";
    const scoped = JSON.stringify({ ...JSON.parse(payload), account });
    const scopedDigest = createHmac("sha256", webhookSecret).update(`${timestamp}.${scoped}`).digest("hex");
    await serve(async (base) => {
      expect((await webhook(base)).status).toBe(400);
      expect((await fetch(base + "/webhooks/stripe", {
        method: "POST", body: scoped, headers: { "stripe-signature": `t=${timestamp},v1=${scopedDigest}` },
      })).status).toBe(204);
    }, true, account);
    expect((await events(account)).rows).toEqual([{
      payment_id: booking.id, event_type: "payment_intent.succeeded", processed_at: expect.any(Date),
    }]);
    expect((await events()).rows).toEqual(beforeReplay);
    const outbox = await service.query(
      "SELECT channel, status FROM app.booking_confirmation_outbox WHERE booking_id = $1 ORDER BY channel", [booking.id],
    );
    expect(outbox.rows).toEqual([{ channel: "email", status: "pending" }, { channel: "push", status: "pending" }]);
  } finally {
    await Promise.all([auth.end(), app.end(), service.end()]);
  }
}, 15_000);
