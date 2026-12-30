import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { Pool } from "pg";
import { expect, it } from "vitest";
import { createApiServer } from "../../src/app.js";
import { MemoryChallengeStore, type Challenge } from "../../src/db/challenge-store.js";
import { MemoryAuthStore } from "../../src/db/memory-store.js";
import { phaseAsUser } from "../../src/db/postgres-phase-transaction.js";
import { PostgresAuthStore } from "../../src/db/postgres-store.js";
import type { AuthStore } from "../../src/db/types.js";
import { createPostgresApiServer } from "../../src/postgres-server.js";

const hour = 3_600_000;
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
  return async (who: Actor, path: string, status = 200, method = "GET", body?: unknown, key: string | null = randomUUID(), origin?: string) => {
    const res = await fetch(base + path, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { authorization: `Bearer ${who.token}`, "content-type": "application/json", ...(key === null ? {} : { "idempotency-key": key }), ...(origin ? { origin } : {}) },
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

const boardEmpty = { ...empty, myEntry: null };
const active = () => ({
  startsAt: new Date(Date.now() - 86_400_000).toISOString(), endsAt: new Date(Date.now() + 86_400_000).toISOString(),
});

it("exposes only contracted challenge definitions and repeatable enrollments", async () => {
  const auth = new MemoryAuthStore();
  const [alice, minor, unknown] = await Promise.all([
    actor(auth, "Alice"), actor(auth, "Minor", "minor"), actor(auth, "Unknown", "unknown"),
  ]);
  const base: Challenge = { id: randomUUID(), name: "Court time", scope: "city", city: "Austin", state: "TX",
    type: "court_time_minutes", window: "custom", ...active() };
  const ended = { ...base, id: randomUUID(), startsAt: "2020-01-01T00:00:00Z", endsAt: "2020-02-01T00:00:00Z" };
  const upcoming = { ...base, id: randomUUID(), startsAt: "2098-01-01T00:00:00Z", endsAt: "2098-02-01T00:00:00Z" };
  const server = createApiServer({ store: auth, challenges: new MemoryChallengeStore([base, ended, upcoming]),
    origin: "https://challenges.example.test", authSecret: randomUUID() });
  await serve(server, async (request) => {
    const path = `/challenges/${base.id}`;
    const enrollment = path + "/enrollments";
    const summary = { ...base, unit: "minutes", status: "active" };
    expect(await request(alice, "/challenges?scope=city&type=court_time_minutes&window=custom&status=active"))
      .toEqual({ items: [summary], nextCursor: null });
    expect(await request(alice, "/challenges?scope=court")).toEqual(empty);
    expect(await request(alice, "/challenges?metric=court_hours", 400)).toMatchObject(error("VALIDATION_ERROR"));
    expect(await request(alice, path)).toEqual({ ...summary, scoringRule: expect.stringContaining("divided by 60"),
      tieBreakRule: ["score_desc", "achievedAt_asc", "verifiedActivityCount_desc", "playerId_asc"] });
    const first = await request(alice, "/challenges?limit=1");
    expect(first.items[0].id).toBe(upcoming.id);
    expect((await request(alice, `/challenges?limit=1&cursor=${first.nextCursor}`)).items).toEqual([summary]);
    await request(alice, "/challenges", 404, "POST", {});
    await request(alice, path + "/join", 404, "POST");
    await request(alice, "/leaderboards/scoring", 404);
    await request(alice, "/leaderboards?city=Austin&state=TX&metric=court_hours", 400);
    await request(alice, "/leaderboards?city=Austin&state=TX&window=week", 400);
    expect(await request(alice, enrollment, 400, "POST", undefined, null)).toMatchObject(error("VALIDATION_ERROR"));
    expect(await request(alice, enrollment, 403, "POST", undefined, randomUUID(), "https://foreign.example.test"))
      .toMatchObject(error("FORBIDDEN"));
    expect(await request(minor, enrollment, 403, "POST")).toMatchObject(error("MINOR_LEADERBOARD_RESTRICTED"));
    expect(await request(unknown, enrollment, 403, "POST")).toMatchObject(error("AGE_INELIGIBLE"));
    expect(await request(alice, `/challenges/${ended.id}/enrollments`, 409, "POST")).toMatchObject(error("CHALLENGE_ENROLLMENT_CLOSED"));
    await request(alice, `/challenges/${upcoming.id}/enrollments`, 200, "POST");
    expect(await request(alice, `/challenges/${upcoming.id}/leaderboard`)).toEqual(boardEmpty);
    expect(await request(alice, `/challenges/${randomUUID()}/enrollments/me`, 404, "DELETE", undefined, null))
      .toMatchObject(error("CHALLENGE_NOT_FOUND"));
    await request(alice, enrollment + "/me", 204, "DELETE", undefined, null);
    const joined = await request(alice, enrollment, 200, "POST", undefined, "join");
    expect(joined).toEqual({ challengeId: base.id, joinedAt: expect.any(String) });
    expect(await request(alice, enrollment, 200, "POST", undefined, "join")).toEqual(joined);
    expect(await request(alice, enrollment, 200, "POST")).toEqual(joined);
    await request(alice, enrollment + "/me", 204, "DELETE", undefined, null);
    await request(alice, enrollment + "/me", 204, "DELETE", undefined, null);
    const rejoined = await request(alice, enrollment, 200, "POST", undefined, "join");
    expect(Date.parse(rejoined.joinedAt)).toBeGreaterThan(Date.parse(joined.joinedAt));
    expect(await request(alice, enrollment, 200, "POST")).toEqual(rejoined);
  });
});

it("rate-limits fresh enrollment keys and keyless withdrawals without charging for replays", async () => {
  const auth = new MemoryAuthStore();
  const [alice, bob] = await Promise.all([actor(auth, "Alice"), actor(auth, "Bob")]);
  const challenge: Challenge = { id: randomUUID(), name: "Sessions", scope: "public", type: "sessions_count",
    window: "custom", ...active() };
  const server = createApiServer({ store: auth, challenges: new MemoryChallengeStore([challenge]),
    origin: "https://challenges.example.test", authSecret: randomUUID(), activityRateLimit: { perActor: 1, windowMs: 60_000 } });
  await serve(server, async (request) => {
    const path = `/challenges/${challenge.id}/enrollments`;
    const joined = await request(alice, path, 200, "POST", undefined, "join");
    expect(await request(alice, path, 200, "POST", undefined, "join")).toEqual(joined);
    expect(await request(alice, path, 429, "POST")).toMatchObject(error("RATE_LIMITED"));
    await request(bob, path + "/me", 204, "DELETE", undefined, null);
    expect(await request(bob, path + "/me", 429, "DELETE", undefined, null)).toMatchObject(error("RATE_LIMITED"));
  });
});

it("bounds session writes, rejects overlaps and rate-limits sessions and visibility", async () => {
  const auth = new MemoryAuthStore();
  const player = await actor(auth, "Player");
  const server = createApiServer({ store: auth, origin: "https://challenges.example.test", authSecret: randomUUID(),
    activityRateLimit: { perActor: 4, windowMs: 60_000 } });
  await serve(server, async (request) => {
    const log = { startsAt: "2020-01-01T01:00:00Z", endsAt: "2020-01-01T02:00:00Z" };
    for (const invalid of [{ startsAt: "2099-01-01T01:00:00Z", endsAt: "2099-01-01T02:00:00Z" },
      { ...log, endsAt: "2020-01-01T13:00:01Z" }]) {
      expect(await request(player, "/sessions", 400, "POST", invalid)).toMatchObject(error("VALIDATION_ERROR"));
    }
    const key = "log";
    const saved = await request(player, "/sessions", 201, "POST", log, key);
    expect(await request(player, "/sessions", 201, "POST", log, key)).toEqual(saved);
    expect(await request(player, "/sessions", 409, "POST", log)).toMatchObject(error("SESSION_CONFLICT"));
    await request(player, "/leaderboards/me/visibility", 200, "PUT", { visible: true });
    await request(player, "/leaderboards/me/visibility", 200, "PUT", { visible: false });
    await request(player, "/leaderboards/me/visibility", 429, "PUT", { visible: true });
    await request(player, "/sessions", 429, "POST", { startsAt: log.endsAt, endsAt: "2020-01-01T03:00:00Z" });
  });
});

const { TEST_AUTH_DATABASE_URL, TEST_APP_DATABASE_URL, TEST_SERVICE_DATABASE_URL, TEST_COMPETE_SETUP_DATABASE_URL } = process.env;
const postgres = !!(TEST_AUTH_DATABASE_URL && TEST_APP_DATABASE_URL && TEST_SERVICE_DATABASE_URL && TEST_COMPETE_SETUP_DATABASE_URL);

it.skipIf(!postgres)("persists enrollment and ranks only eligible verified activity in PostgreSQL", async () => {
  const auth = new Pool({ connectionString: TEST_AUTH_DATABASE_URL });
  const app = new Pool({ connectionString: TEST_APP_DATABASE_URL });
  const service = new Pool({ connectionString: TEST_SERVICE_DATABASE_URL });
  const setup = new Pool({ connectionString: TEST_COMPETE_SETUP_DATABASE_URL });
  const store = new PostgresAuthStore(auth, app, service);
  const clubId = randomUUID(), courtId = randomUUID(), slotId = randomUUID(), bookingId = randomUUID();
  const challengeId = randomUUID(), winsId = randomUUID(), matchId = randomUUID();
  const users: string[] = [];
  const config = { authUrl: "https://challenges.example.test", authSecret: randomUUID(),
    authDatabaseUrl: TEST_AUTH_DATABASE_URL!, appDatabaseUrl: TEST_APP_DATABASE_URL!, serviceDatabaseUrl: TEST_SERVICE_DATABASE_URL! };
  async function boot(run: (request: Request) => Promise<void>) {
    const api = createPostgresApiServer(config);
    try { await serve(api.server, run); } finally { await api.close(); }
  }
  try {
    const [alice, bob, minor, unknown] = await Promise.all([
      actor(store, "Alice"), actor(store, "Bob"), actor(store, "Minor", "minor"), actor(store, "Unknown", "unknown"),
    ]);
    users.push(alice.id, bob.id, minor.id, unknown.id);
    const { rows: [schema] } = await setup.query<{ ledger: boolean; canonical: boolean }>(
      `SELECT to_regclass('app.leaderboard_point_ledger') IS NOT NULL AS ledger,
        EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'app.challenges'::regclass AND conname = 'challenges_metric_check'
          AND pg_get_constraintdef(oid) LIKE '%verified_wins%') AS canonical`);
    const bounds = { startsAt: "2020-01-01T00:00:00.000Z", endsAt: "2099-01-01T00:00:00.000Z" };
    const log = { startsAt: "2020-01-02T00:00:00Z", endsAt: "2020-01-02T01:30:00Z" };
    const qualified = "2020-01-03T00:00:00.000Z";
    await setup.query(`INSERT INTO app.clubs (id, name, address, city, state, zip, timezone, is_public)
      VALUES ($1,'Ranking Club','1 Test Way',$2,'TX','00000','UTC',true)`, [clubId, clubId]);
    await setup.query("INSERT INTO app.courts (id,club_id,name,surface) VALUES ($1,$2,'Center Court','hard')", [courtId, clubId]);
    await setup.query(`INSERT INTO app.court_availability (id,club_id,court_id,starts_at,ends_at,price_cents)
      VALUES ($1,$2,$3,$4,$5,0)`, [slotId, clubId, courtId, log.startsAt, log.endsAt]);
    await setup.query(`INSERT INTO app.court_bookings (id,club_id,court_id,availability_id,player_id,starts_at,ends_at,status)
      VALUES ($1,$2,$3,$4,$5,$6,$7,'confirmed')`, [bookingId, clubId, courtId, slotId, alice.id, log.startsAt, log.endsAt]);
    await setup.query(`INSERT INTO app.challenges (id,title,metric,target,cadence,club_id,starts_at,ends_at,is_published)
      VALUES ($1,$2,$3,1,'weekly',$4,$5,$6,true)`, [challengeId, "On court", schema.canonical ? "club_hours" : "court_hours", clubId, bounds.startsAt, bounds.endsAt]);
    if (schema.ledger) await setup.query(`INSERT INTO app.challenges (id,title,metric,target,cadence,club_id,starts_at,ends_at,is_published)
      VALUES ($1,'Wins',$2,1,'weekly',$3,$4,$5,true)`, [winsId, schema.canonical ? "verified_wins" : "matches_won", clubId, bounds.startsAt, bounds.endsAt]);
    const path = `/challenges/${challengeId}`, enrollment = path + "/enrollments";
    let joined: { challengeId: string; joinedAt: string };
    let bookedSessionId: string;
    await boot(async (request) => {
      expect(await request(alice, path)).toEqual({ id: challengeId, name: "On court", scope: "club", clubId, type: "club_hours",
        unit: "hours", window: "custom", status: "active", ...bounds, scoringRule: expect.any(String), tieBreakRule: expect.any(Array) });
      expect(await request(alice, path + "/leaderboard")).toEqual(boardEmpty);
      joined = await request(alice, enrollment, 200, "POST", undefined, "join");
      expect(await request(alice, enrollment, 200, "POST")).toEqual(joined);
      const session = { ...log, bookingId };
      const manual = await request(alice, "/sessions", 201, "POST", log);
      if (schema.ledger) {
        const constraint = `reject_session_${alice.id.replaceAll("-", "")}`;
        await setup.query(`ALTER TABLE app.leaderboard_point_ledger ADD CONSTRAINT ${constraint}
          CHECK (player_id <> '${alice.id}' OR source_type <> 'session_logged') NOT VALID`);
        try {
          expect(await request(alice, "/sessions", 500, "POST", session, "booked")).toMatchObject(error("INTERNAL_ERROR"));
          expect(await request(alice, "/sessions")).toEqual({ items: [manual], nextCursor: null });
        } finally {
          await setup.query(`ALTER TABLE app.leaderboard_point_ledger DROP CONSTRAINT ${constraint}`);
        }
      }
      const saved = await request(alice, "/sessions", 201, "POST", session, "booked");
      bookedSessionId = saved.id;
      expect(await request(alice, "/sessions", 201, "POST", session, "booked")).toEqual(saved);
      expect((await request(alice, "/sessions")).items).toHaveLength(2);
      expect(await request(alice, "/sessions", 409, "POST", { ...session, startsAt: "2020-01-02T01:00:00Z" }))
        .toMatchObject(error("SESSION_CONFLICT"));
      await request(alice, "/sessions", 201, "POST", { startsAt: log.endsAt, endsAt: "2020-01-02T02:30:00Z" });
      for (const who of [alice, bob]) await request(who, "/leaderboards/me/visibility", 200, "PUT", { visible: true });
      expect(await request(alice, path + "/leaderboard")).toEqual(boardEmpty);
    });
    if (schema.ledger) expect((await service.query(
      "SELECT points, club_id, source_id, occurred_at FROM app.leaderboard_point_ledger WHERE player_id=$1 AND source_type='session_logged'", [alice.id],
    )).rows).toEqual([{ points: 5, club_id: clubId, source_id: bookedSessionId!, occurred_at: new Date(log.endsAt) }]);
    await setup.query("UPDATE app.session_logs SET created_at=$2 WHERE player_id=$1 AND booking_id=$3", [alice.id, qualified, bookingId]);
    await setup.query("UPDATE app.challenge_participants SET created_at=$2 WHERE challenge_id=$1", [challengeId, bounds.startsAt]);
    if (schema.ledger) {
      await setup.query(`INSERT INTO app.matches (id,source,player_a_id,player_b_id,partner_a_id,status,confirmed_at,winner_id,court_booking_id)
        VALUES ($1,'casual',$2,$3,$4,'confirmed',$5,$2,$6)`, [matchId, alice.id, unknown.id, bob.id, qualified, bookingId]);
      await setup.query(`INSERT INTO app.challenge_participants (challenge_id,player_id,created_at)
        SELECT $1, id, $3 FROM unnest($2::uuid[]) id`, [winsId, users, bounds.startsAt]);
      await setup.query("INSERT INTO app.leaderboard_settings (player_id,is_visible) VALUES ($1,true),($2,true)", [minor.id, unknown.id]);
    }
    await setup.query("UPDATE app.users SET age_screened_at=NULL WHERE id=$1", [unknown.id]);
    await boot(async (request) => {
      expect(await request(alice, enrollment, 200, "POST", undefined, "join"))
        .toEqual({ challengeId: joined.challengeId, joinedAt: bounds.startsAt });
      expect(await request(alice, path + "/leaderboard")).toEqual({
        items: [{ rank: 1, playerId: alice.id, displayName: "Alice", score: 1.5, unit: "hours", achievedAt: qualified, verifiedActivityCount: 0 }],
        nextCursor: null, myEntry: { rank: 1, playerId: alice.id, displayName: "Alice", score: 1.5, unit: "hours", achievedAt: qualified, verifiedActivityCount: 0 },
      });
      if (schema.ledger) {
        const winBoard = `/challenges/${winsId}/leaderboard`;
        const first = await request(alice, winBoard + "?limit=1");
        expect(first.items[0]).toMatchObject({ score: 1, unit: "wins", achievedAt: qualified, verifiedActivityCount: 1 });
        const second = await request(alice, winBoard + `?limit=1&cursor=${first.nextCursor}`);
        expect(new Set([first.items[0].playerId, second.items[0].playerId])).toEqual(new Set([alice.id, bob.id]));
        expect(first.myEntry).toMatchObject({ playerId: alice.id });
        expect(second.myEntry).toEqual(first.myEntry);
        await phaseAsUser(app, bob.id, (db) => db.query("INSERT INTO app.blocks (blocker_id,blocked_id) VALUES ($1,$2)", [bob.id, alice.id]));
        expect((await request(alice, winBoard)).items).toMatchObject([{ playerId: alice.id, rank: 1 }]);
      }
      await request(alice, enrollment + "/me", 204, "DELETE", undefined, null);
      await request(alice, enrollment + "/me", 204, "DELETE", undefined, null);
      expect(await request(alice, path + "/leaderboard")).toEqual(boardEmpty);
      const rejoined = await request(alice, enrollment, 200, "POST", undefined, "join");
      expect(Date.parse(rejoined.joinedAt)).toBeGreaterThan(Date.parse(bounds.startsAt));
      expect(await request(alice, enrollment, 200, "POST")).toEqual(rejoined);
    });
  } finally {
    await setup.query("DELETE FROM app.challenges WHERE id=ANY($1::uuid[])", [[challengeId, winsId]]);
    await setup.query("DELETE FROM app.matches WHERE id=$1", [matchId]);
    await setup.query("DELETE FROM app.users WHERE id=ANY($1::uuid[])", [users]);
    await setup.query("DELETE FROM app.court_availability WHERE id=$1", [slotId]);
    await setup.query("DELETE FROM app.courts WHERE id=$1", [courtId]);
    await setup.query("DELETE FROM app.clubs WHERE id=$1", [clubId]);
    await Promise.all([auth.end(), app.end(), service.end(), setup.end()]);
  }
});
