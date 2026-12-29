import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { Pool } from "pg";
import { expect, it } from "vitest";
import { createApiServer } from "../../src/app.js";
import { MemoryCompeteStore } from "../../src/compete/memory-store.js";
import { MemoryActivityStore } from "../../src/db/activity-store.js";
import { MemoryBookStore } from "../../src/db/book-store.js";
import { MemoryAuthStore } from "../../src/db/memory-store.js";
import { phaseAsUser } from "../../src/db/postgres-phase-transaction.js";
import { PostgresAuthStore } from "../../src/db/postgres-store.js";
import type { AuthStore } from "../../src/db/types.js";
import { createBookingClubFixture, createInstantBookingFixture } from "../../src/integrations/booking-fixture.js";
import { createPostgresApiServer } from "../../src/postgres-server.js";

const hour = 3_600_000;
const closed = { startsAt: "2020-01-01T00:00:00Z", endsAt: "2020-02-01T00:00:00Z" };
const log = { startsAt: "2020-01-02T00:00:00Z", endsAt: "2020-01-02T01:30:00Z" };
const input = { title: "On court", metric: "skill_score", target: 60, cadence: "weekly",
  startsAt: "2019-12-31T00:00:00Z", endsAt: "2099-01-01T00:00:00Z" };
type Actor = { id: string; token: string };
type Request = ReturnType<typeof client>;

async function actor(store: AuthStore, name: string, screening: "adult" | "minor" | "unknown" = "adult"): Promise<Actor> {
  const { id } = await store.register({ name, email: `${randomUUID()}@example.test`, passwordHash: "", role: "player",
    isMinor: screening === "minor", ageScreenedAt: screening === "unknown" ? null : new Date() });
  const token = randomBytes(32).toString("base64url");
  await store.createSession({ userId: id, sessionToken: token, expires: new Date(Date.now() + hour) });
  return { id, token };
}

function client(base: string) {
  return async (who: Actor, path: string, status = 200, method = "GET", body?: unknown, key = randomUUID().toString()) => {
    const res = await fetch(base + path, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { authorization: `Bearer ${who.token}`, "content-type": "application/json", "idempotency-key": key },
    });
    if (res.status !== status) throw new Error(`${method} ${path}: expected ${status}, got ${res.status}: ${await res.text()}`);
    return status === 204 ? undefined : await res.json();
  };
}

async function serve(server: Server, run: (request: Request) => Promise<void>) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No local test server address");
  try {
    await run(client(`http://127.0.0.1:${address.port}/api/v1`));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const empty = { items: [], nextCursor: null };
const error = (code: string) => ({ error: { code } });

it("creates, filters, joins and leaves published challenges with validation and idempotency", async () => {
  const auth = new MemoryAuthStore();
  const [alice, bob, minor, unknown] = await Promise.all([
    actor(auth, "Alice"), actor(auth, "Bob"), actor(auth, "Minor", "minor"), actor(auth, "Unknown", "unknown"),
  ]);
  const server = createApiServer({ store: auth, origin: "https://challenges.example.test", authSecret: randomUUID() });
  await serve(server, async (request) => {
    expect(await request(alice, "/challenges")).toEqual(empty);
    expect(await request(alice, "/challenges?city=Austin", 400)).toMatchObject(error("VALIDATION_ERROR"));
    expect(await request(minor, "/challenges", 403, "POST", input)).toMatchObject(error("MINOR_CHALLENGE_RESTRICTED"));
    expect(await request(unknown, "/challenges", 403, "POST", input)).toMatchObject(error("MINOR_CHALLENGE_RESTRICTED"));
    expect(await request(alice, "/challenges", 400, "POST", { ...input, target: 0.001 })).toMatchObject(error("VALIDATION_ERROR"));
    const payload = { ...input, city: "Austin", state: "TX" };
    const created = await request(alice, "/challenges", 201, "POST", payload, "create");
    expect(created).toMatchObject({ isPublished: true, participantCount: 0, viewerJoined: false, viewerProgress: 0, viewerCompletedAt: null });
    expect(await request(alice, "/challenges", 201, "POST", payload, "create")).toEqual(created);
    expect(await request(alice, "/challenges", 409, "POST", { ...payload, target: 200 }, "create")).toMatchObject(error("IDEMPOTENCY_CONFLICT"));
    const path = `/challenges/${created.id}`;
    const draft = await request(alice, "/challenges", 201, "POST", { ...payload, isPublished: false });
    expect(await request(alice, `/challenges/${draft.id}`, 404)).toMatchObject(error("CHALLENGE_NOT_FOUND"));
    expect(await request(alice, `/challenges/${draft.id}/join`, 404, "POST")).toMatchObject(error("CHALLENGE_NOT_FOUND"));
    const ended = await request(alice, "/challenges", 201, "POST", { ...input, ...closed });
    expect(await request(alice, `/challenges/${ended.id}/join`, 409, "POST")).toMatchObject(error("CHALLENGE_ENDED"));
    const upcoming = await request(alice, "/challenges", 201, "POST", { ...input, startsAt: "2098-01-01T00:00:00Z" });
    await request(bob, `/challenges/${upcoming.id}/join`, 204, "POST");
    expect(await request(bob, `/challenges/${upcoming.id}/leaderboard`)).toEqual(empty);
    const first = await request(alice, "/challenges?limit=1");
    expect(first.items).toMatchObject([{ id: upcoming.id }]);
    expect((await request(alice, `/challenges?limit=1&cursor=${first.nextCursor}`)).items).toMatchObject([{ id: ended.id }]);
    expect(await request(alice, path)).toEqual(created);
    expect(await request(bob, path + "/join", 409, "DELETE")).toMatchObject(error("CHALLENGE_NOT_JOINED"));
    for (const who of [minor, unknown]) {
      expect(await request(who, path + "/join", 403, "POST")).toMatchObject(error("MINOR_CHALLENGE_RESTRICTED"));
    }
    await request(bob, path + "/join", 204, "POST", undefined, "join");
    await request(bob, path + "/join", 204, "POST", undefined, "join");
    expect(await request(bob, path + "/join", 409, "POST")).toMatchObject(error("CHALLENGE_ALREADY_JOINED"));
    expect(await request(bob, "/challenges?status=active&city=Austin&state=TX&cadence=weekly&metric=skill_score&joined=true"))
      .toMatchObject({ items: [{ id: created.id, participantCount: 1, viewerJoined: true, viewerProgress: 0 }] });
    expect(await request(alice, path)).toMatchObject({ participantCount: 1, viewerJoined: false });
    await request(bob, path + "/join", 204, "DELETE", undefined, "leave");
    await request(bob, path + "/join", 204, "DELETE", undefined, "leave");
    expect(await request(bob, path)).toMatchObject({ participantCount: 0, viewerJoined: false, viewerProgress: 0 });
  });
});

const { TEST_AUTH_DATABASE_URL, TEST_APP_DATABASE_URL, TEST_SERVICE_DATABASE_URL, TEST_COMPETE_SETUP_DATABASE_URL } = process.env;
const postgres = !!(TEST_AUTH_DATABASE_URL && TEST_APP_DATABASE_URL && TEST_SERVICE_DATABASE_URL && TEST_COMPETE_SETUP_DATABASE_URL);

it.skipIf(!postgres)("scores actual PostgreSQL sessions and doubles wins, with durable membership and idempotency across restarts", async () => {
  const auth = new Pool({ connectionString: TEST_AUTH_DATABASE_URL });
  const app = new Pool({ connectionString: TEST_APP_DATABASE_URL });
  const service = new Pool({ connectionString: TEST_SERVICE_DATABASE_URL });
  const setup = new Pool({ connectionString: TEST_COMPETE_SETUP_DATABASE_URL });
  const store = new PostgresAuthStore(auth, app, service);
  const clubId = randomUUID(), courtId = randomUUID(), slotId = randomUUID(), bookingId = randomUUID();
  const matchId = randomUUID(), users: string[] = [];
  const challengeIds: string[] = [];
  let challengeId: string | undefined, pointsId: string | undefined;
  const authSecret = randomUUID();
  async function boot(run: (request: Request) => Promise<void>) {
    const api = createPostgresApiServer({ authUrl: "https://challenges.example.test", authSecret,
      authDatabaseUrl: TEST_AUTH_DATABASE_URL!, appDatabaseUrl: TEST_APP_DATABASE_URL!, serviceDatabaseUrl: TEST_SERVICE_DATABASE_URL! });
    try {
      await serve(api.server, run);
    } finally {
      await api.close();
    }
  }
  try {
    const [alice, bob, partner, minor, unknown] = await Promise.all([
      actor(store, "Alice"), actor(store, "Bob"), actor(store, "Partner"), actor(store, "Minor", "minor"), actor(store, "Unknown", "unknown"),
    ]);
    users.push(alice.id, bob.id, partner.id, minor.id, unknown.id);
    const ledger = (await setup.query<{ present: boolean }>(
      "SELECT to_regclass('app.leaderboard_point_ledger') IS NOT NULL AS present",
    )).rows[0].present;
    await setup.query("UPDATE app.users SET age_screened_at = NULL WHERE id = $1", [unknown.id]);
    await setup.query(`INSERT INTO app.clubs (id, name, address, city, state, zip, timezone, is_public)
      VALUES ($1,'Ranking Club','1 Test Way',$2,'TX','00000','UTC',true)`, [clubId, clubId]);
    await setup.query("INSERT INTO app.courts (id,club_id,name,surface) VALUES ($1,$2,'Center Court','hard')", [courtId, clubId]);
    await setup.query(`INSERT INTO app.court_availability (id,club_id,court_id,starts_at,ends_at,price_cents)
      VALUES ($1,$2,$3,$4,$5,0)`, [slotId, clubId, courtId, log.startsAt, log.endsAt]);
    await setup.query(`INSERT INTO app.court_bookings (id,club_id,court_id,availability_id,player_id,starts_at,ends_at,status)
      VALUES ($1,$2,$3,$4,$5,$6,$7,'confirmed')`, [bookingId, clubId, courtId, slotId, alice.id, log.startsAt, log.endsAt]);
    const confirmed = "2020-01-02T02:00:00.000Z";
    const payload = { ...input, clubId };
    const board = `/leaderboards?clubId=${clubId}&courtName=Center%20Court&metric=activity_score`;
    await boot(async (request) => {
      expect(await request(alice, board)).toEqual(empty);
      const created = await request(alice, "/challenges", 201, "POST", payload, "create");
      challengeId = created.id;
      challengeIds.push(created.id);
      const extended = { ...payload, metric: "points", target: 50, description: "Earn 50 points", badgeLabel: "50 Points" };
      if (ledger) {
        const points = await request(alice, "/challenges", 201, "POST", extended);
        pointsId = points.id;
        challengeIds.push(points.id);
        expect(points).toMatchObject({ metric: "points", description: extended.description, badgeLabel: extended.badgeLabel });
        await request(alice, `/challenges/${pointsId}/join`, 204, "POST");
      } else {
        expect(await request(alice, "/challenges", 503, "POST", extended)).toMatchObject(error("CHALLENGE_SCHEMA_UNAVAILABLE"));
      }
      await request(alice, `/challenges/${challengeId}/join`, 204, "POST", undefined, "join");
      await request(partner, `/challenges/${challengeId}/join`, 204, "POST");
      const session = { ...log, bookingId };
      const key = "booked-session";
      if (ledger) {
        const constraint = `reject_session_${alice.id.replaceAll("-", "")}`;
        await setup.query(`ALTER TABLE app.leaderboard_point_ledger ADD CONSTRAINT ${constraint}
          CHECK (player_id <> '${alice.id}' OR source_type <> 'session_logged') NOT VALID`);
        try {
          expect(await request(alice, "/sessions", 500, "POST", session, key)).toMatchObject(error("INTERNAL_ERROR"));
          expect(await request(alice, "/sessions")).toEqual(empty);
        } finally {
          await setup.query(`ALTER TABLE app.leaderboard_point_ledger DROP CONSTRAINT ${constraint}`);
        }
      }
      const saved = await request(alice, "/sessions", 201, "POST", session, key);
      expect(await request(alice, "/sessions", 201, "POST", session, key)).toEqual(saved);
      expect((await request(alice, "/sessions")).items).toHaveLength(1);
      await request(alice, "/sessions", 201, "POST", log);
      for (const who of [alice, bob, partner]) await request(who, "/leaderboards/me/visibility", 200, "PUT", { visible: true });
    });
    await setup.query(`INSERT INTO app.matches (id,source,player_a_id,player_b_id,partner_a_id,status,confirmed_at,winner_id,court_booking_id)
      VALUES ($1,'casual',$2,$3,$4,'confirmed',$5,$2,$6)`, [matchId, alice.id, bob.id, partner.id, confirmed, bookingId]);
    if (ledger) {
      expect((await service.query("SELECT points, club_id FROM app.leaderboard_point_ledger WHERE player_id=$1 AND source_type='session_logged' ORDER BY club_id NULLS LAST",
        [alice.id])).rows).toEqual([{ points: 5, club_id: clubId }, { points: 5, club_id: null }]);
      await service.query(`INSERT INTO app.leaderboard_point_ledger (player_id,source_type,source_id,points,club_id,occurred_at)
        VALUES ($1,'match_win',$2,30,$3,$4), ($1,'challenge_completed',$5,5,$3,$4)`, [alice.id, matchId, clubId, confirmed, randomUUID()]);
    }
    await setup.query(`INSERT INTO app.session_logs (player_id,session_type,starts_at,ends_at,booking_id,is_flagged)
      VALUES ($1,'practice',$2,$3,$4,true), ($5,'practice',$2,$3,$4,false), ($6,'practice',$2,$3,$4,false)`,
    [alice.id, log.startsAt, log.endsAt, bookingId, minor.id, unknown.id]);
    await setup.query("INSERT INTO app.leaderboard_settings (player_id,is_visible) VALUES ($1,true),($2,true)", [minor.id, unknown.id]);
    await setup.query("INSERT INTO app.challenge_participants (challenge_id,player_id) VALUES ($1,$2),($1,$3)",
      [challengeId, minor.id, unknown.id]);
    await boot(async (request) => {
      const path = `/challenges/${challengeId}`;
      expect(await request(alice, "/challenges", 201, "POST", payload, "create")).toMatchObject({ id: challengeId });
      await request(alice, path + "/join", 204, "POST", undefined, "join");
      expect(await request(alice, path + "/join", 409, "POST")).toMatchObject(error("CHALLENGE_ALREADY_JOINED"));
      expect(await request(alice, "/challenges?joined=true&status=active&metric=skill_score&clubId=" + clubId))
        .toMatchObject({ items: [{ id: challengeId, participantCount: 4, viewerJoined: true, viewerProgress: 60, viewerCompletedAt: confirmed }] });
      expect((await request(alice, board)).items).toMatchObject([
        { displayName: "Alice", rank: 1, score: 60, sessionsCount: 1, confirmedWins: 1 },
        { displayName: "Partner", rank: 2, score: 40, confirmedWins: 1 },
        { displayName: "Bob", rank: 3, score: 15, confirmedWins: 0 },
      ]);
      expect((await request(alice, path + "/leaderboard")).items).toMatchObject([
        { displayName: "Alice", score: 60, completedAt: confirmed }, { displayName: "Partner", score: 40, completedAt: null },
      ]);
      if (pointsId) {
        const pointPath = `/challenges/${pointsId}`;
        expect(await request(alice, pointPath)).toMatchObject({
          description: "Earn 50 points", badgeLabel: "50 Points", viewerProgress: 55, viewerCompletedAt: confirmed,
        });
        expect((await request(alice, pointPath + "/leaderboard")).items).toMatchObject([{ displayName: "Alice", score: 55 }]);
        const rally = await request(alice, "/challenges", 201, "POST", { ...payload, metric: "rally_streak" });
        challengeIds.push(rally.id);
        await request(alice, `/challenges/${rally.id}/join`, 204, "POST");
        expect(await request(alice, `/challenges/${rally.id}`)).toMatchObject({ viewerProgress: 0, viewerCompletedAt: null });
        expect(await request(alice, `/challenges/${rally.id}/leaderboard`)).toEqual(empty);
        const wins = await request(alice, "/challenges", 201, "POST", { ...payload, metric: "matches_won", target: 1 });
        challengeIds.push(wins.id);
        await request(alice, `/challenges/${wins.id}/join`, 204, "POST");
        expect(await request(alice, `/challenges/${wins.id}`)).toMatchObject({ viewerProgress: 1, viewerCompletedAt: confirmed });
      }
      await phaseAsUser(app, partner.id, (db) => db.query("INSERT INTO app.blocks (blocker_id,blocked_id) VALUES ($1,$2)", [partner.id, alice.id]));
      expect((await request(alice, path + "/leaderboard")).items).toMatchObject([{ displayName: "Alice", rank: 1 }]);
      expect(await request(bob, path + "/join", 409, "DELETE")).toMatchObject(error("CHALLENGE_NOT_JOINED"));
      await request(alice, path + "/join", 204, "DELETE", undefined, "leave");
      await request(alice, path + "/join", 204, "DELETE", undefined, "leave");
      expect(await request(alice, path)).toMatchObject({ viewerJoined: false, participantCount: 3, viewerProgress: 0 });
    });
  } finally {
    await setup.query("DELETE FROM app.challenges WHERE id=ANY($1::uuid[])", [challengeIds]);
    await setup.query("DELETE FROM app.matches WHERE id=$1", [matchId]);
    await setup.query("DELETE FROM app.users WHERE id=ANY($1::uuid[])", [users]);
    await setup.query("DELETE FROM app.court_availability WHERE id=$1", [slotId]);
    await setup.query("DELETE FROM app.courts WHERE id=$1", [courtId]);
    await setup.query("DELETE FROM app.clubs WHERE id=$1", [clubId]);
    await Promise.all([auth.end(), app.end(), service.end(), setup.end()]);
  }
});

it("ranks actual logs and confirmed matches, then applies visibility, age, blocks and cursor binding", async () => {
  const auth = new MemoryAuthStore(), activity = new MemoryActivityStore();
  const [alice, bob, minor, unknown] = await Promise.all([
    actor(auth, "Alice"), actor(auth, "Bob"), actor(auth, "Minor", "minor"), actor(auth, "Unknown", "unknown"),
  ]);
  const confirmedAt = new Date("2020-01-02T02:00:00Z");
  const match = { id: randomUUID(), source: "gauntlet", divisionId: null, playerAId: alice.id, playerBId: bob.id,
    status: "confirmed", scheduledStartsAt: null, scheduledEndsAt: null, courtBookingId: null,
    winnerId: alice.id, confirmedAt, windowStartsAt: null, windowEndsAt: null } as const;
  const compete = new MemoryCompeteStore({ matches: [match, { ...match, id: randomUUID(), status: "forfeited" }] });
  const clubId = randomUUID(), slotRef = "court-slot", bookingId = randomUUID();
  const book = new MemoryBookStore({ clubs: [{
    id: clubId, name: "Court Club", city: "Austin", state: "TX", timezone: "UTC", approved: true,
    courtNames: { [slotRef]: "Center Court" }, courtIds: { [slotRef]: randomUUID() },
    adapter: createBookingClubFixture({ clubId, slots: [] }),
  }] });
  book.save({ ownerId: alice.id, inventoryBlocked: true, resourceConfirmed: true, booking: {
    id: bookingId, item: { kind: "court", clubId, slotRef }, status: "confirmed", ...log, timezone: "UTC",
    pricing: { currency: "USD", totalCents: 0, subtotalCents: 0, feeCents: 0 }, paymentState: "not_required",
    retryable: false, failureReason: null, paymentAction: null, createdAt: log.startsAt, updatedAt: log.startsAt,
  } });
  const server = createApiServer({ store: auth, activity, compete, booking: { store: book, stripe: createInstantBookingFixture() },
    origin: "https://challenges.example.test", authSecret: randomUUID() });
  await serve(server, async (request) => {
    expect(await request(alice, "/leaderboards/scoring")).toMatchObject({
      version: "v1", weights: { courtHours: 10, sessionsCount: 5, confirmedMatches: 15, confirmedWins: 25 },
    });
    const board = `/leaderboards?clubId=${clubId}&courtName=Center%20Court&metric=activity_score`;
    expect(await request(alice, board)).toEqual(empty);
    expect(await request(bob, "/sessions", 404, "POST", { ...log, bookingId })).toMatchObject(error("BOOKING_NOT_FOUND"));
    await request(alice, "/sessions", 201, "POST", { ...log, bookingId });
    await request(alice, "/sessions", 201, "POST", log);
    expect(await request(alice, board)).toEqual(empty);
    await request(alice, "/leaderboards/me/visibility", 200, "PUT", { visible: true });
    await request(bob, "/leaderboards/me/visibility", 200, "PUT", { visible: true });
    expect(await request(alice, board)).toEqual({ items: [{
      displayName: "Alice", rank: 1, score: 20, courtHours: 1.5, sessionsCount: 1, confirmedMatches: 0, confirmedWins: 0,
    }], nextCursor: null });
    expect(await request(alice, board + "&window=week")).toEqual(empty);
    expect(await request(alice, board + "&window=month")).toEqual(empty);
    expect(await request(alice, board + "&window=decade", 400)).toMatchObject(error("VALIDATION_ERROR"));
    expect(await request(alice, "/leaderboards?city=Austin&state=TX&metric=sessions")).toMatchObject({ items: [{ score: 1 }] });

    const { id } = await request(alice, "/challenges", 201, "POST", input);
    const path = `/challenges/${id}`;
    const ranking = path + "/leaderboard";
    for (const who of [alice, bob]) await request(who, path + "/join", 204, "POST");
    await request(bob, "/sessions", 201, "POST", { startsAt: "2018-01-01T00:00:00Z", endsAt: "2018-01-01T03:00:00Z" });
    expect(await request(alice, path)).toMatchObject({ viewerProgress: 80, viewerCompletedAt: confirmedAt.toISOString() });
    const first = await request(alice, ranking + "?limit=1");
    expect(first.items).toEqual([{
      displayName: "Alice", rank: 1, score: 80, progress: 80, completedAt: confirmedAt.toISOString(),
      courtHours: 3, sessionsCount: 2, confirmedMatches: 1, confirmedWins: 1,
    }]);
    expect((await request(alice, ranking + `?limit=1&cursor=${first.nextCursor}`)).items)
      .toMatchObject([{ displayName: "Bob", rank: 2, score: 15, completedAt: null }]);
    expect(await request(bob, ranking + `?cursor=${first.nextCursor}`, 400)).toMatchObject(error("VALIDATION_ERROR"));
    for (const [from, to] of [[alice, bob], [bob, alice]]) {
      activity.setBlock(from.id, to.id, true);
      expect((await request(bob, ranking)).items).toMatchObject([{ displayName: "Bob", rank: 1 }]);
      expect((await request(bob, board)).items).toHaveLength(0);
      activity.setBlock(from.id, to.id, false);
    }
    await request(alice, "/leaderboards/me/visibility", 200, "PUT", { visible: false });
    expect((await request(bob, ranking)).items).toMatchObject([{ displayName: "Bob", rank: 1 }]);
    expect(await request(alice, path)).toMatchObject({ viewerProgress: 80 });
    for (const who of [minor, unknown]) {
      await request(who, "/sessions", 201, "POST", log);
      activity.setVisible(who.id, true);
    }
    expect((await request(bob, ranking)).items).toHaveLength(1);
  });
});
