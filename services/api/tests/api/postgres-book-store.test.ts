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
  const service = createPool(TEST_SERVICE_DATABASE_URL);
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

  async function serve<T>(run: (base: string) => Promise<T>) {
    const server = createApiServer({
      store, origin: "http://127.0.0.1", authSecret: sessionSecret,
      booking: {
        store: new PostgresBookStore(app, service, true), stripe: createDelayedBookingFixture(), webhookSecret,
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
      const response = await create(base, item);
      const created = await response.json() as Booking;
      expect(response.status, JSON.stringify(created)).toBe(201);
      expect(created).toMatchObject({ status: "pending", paymentState: "requires_action" });
      expect(created.paymentAction?.clientSecret).toMatch(/^pi_/);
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
      expect(await replay.json()).toEqual({ ...booking, paymentAction: null });
      const conflict = await create(base, { ...item, slotRef: randomUUID() });
      expect(conflict.status).toBe(409);
      expect(await conflict.json()).toMatchObject({ error: { code: "IDEMPOTENCY_CONFLICT" } });
      expect((await request(base, `/bookings/${booking.id}`, stranger.authorization)).status).toBe(404);
      expect((await webhook(base, "0".repeat(64))).status).toBe(400);
      const accepted = await webhook(base);
      expect(accepted.status, await accepted.text()).toBe(204);
      const listed = await request(base, "/bookings", player.authorization);
      expect(listed.status).toBe(200);
      expect(await listed.json()).toMatchObject({ items: [{ id: booking.id, status: "confirmed", paymentState: "succeeded" }] });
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
      expect(await lesson.json()).toMatchObject({ status: "confirmed", paymentState: "not_required" });
    });
    const events = () => service.query(
      "SELECT payment_id, event_type, processed_at FROM app.payment_events WHERE stripe_event_id = $1", [eventId],
    );
    const beforeReplay = (await events()).rows;
    expect(beforeReplay).toEqual([{
      payment_id: booking.id, event_type: "payment_intent.succeeded", processed_at: expect.any(Date),
    }]);
    await serve(async (base) => {
      expect((await webhook(base)).status).toBe(204);
    });
    expect((await events()).rows).toEqual(beforeReplay);
    const outbox = await service.query(
      "SELECT channel, status FROM app.booking_confirmation_outbox WHERE booking_id = $1 ORDER BY channel", [booking.id],
    );
    expect(outbox.rows).toEqual([{ channel: "email", status: "pending" }, { channel: "push", status: "pending" }]);
  } finally {
    await Promise.all([auth.end(), app.end(), service.end()]);
  }
}, 15_000);
