import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { phaseAsUser } from "../../src/db/postgres-phase-transaction.js";
import { PostgresAuthStore } from "../../src/db/postgres-store.js";
import type { PublicCourt, PublicCourtRun } from "../../src/db/public-court-store.js";
import { createPostgresApiServer } from "../../src/postgres-server.js";

const { TEST_AUTH_DATABASE_URL, TEST_APP_DATABASE_URL, TEST_SERVICE_DATABASE_URL, TEST_COMPETE_SETUP_DATABASE_URL } = process.env;
const configured = Boolean(TEST_AUTH_DATABASE_URL && TEST_APP_DATABASE_URL && TEST_SERVICE_DATABASE_URL);
const migrated = configured && await (async () => {
  const probe = new Pool({ connectionString: TEST_APP_DATABASE_URL });
  try {
    const { rows: [row] } = await probe.query<{ ready: boolean }>(
      "SELECT to_regclass('app.public_court_runs_discovery') IS NOT NULL AS ready");
    return row.ready;
  } finally {
    await probe.end();
  }
})();
const preferences = "/public-courts/me/matchmaking-preferences";
const defaults = { optedIn: false, interestedCourtIds: [], sharePlaystyle: false, shareRating: "none" };

describe.skipIf(!migrated)("Public Courts on PostgreSQL (migration 0006 and Chicago directory seed)", () => {
  let instance: ReturnType<typeof createPostgresApiServer>;
  let base: string;
  let auth: PostgresAuthStore;
  let court: PublicCourt;
  let path: string;
  const cleanups: Array<() => Promise<unknown>> = [];

  function request(target: string, actor?: { token: string }, method = "GET", body?: unknown, key = randomUUID()) {
    return fetch(base + target, {
      method, headers: { "content-type": "application/json", "idempotency-key": key,
        ...(actor && { authorization: `Bearer ${actor.token}` }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function json(response: Response, status: number) {
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(status);
    return body;
  }

  async function player(isMinor = false) {
    const { id } = await auth.register({
      name: "Public Courts Test", email: `${randomUUID()}@example.test`, passwordHash: "test", role: "player", isMinor,
    });
    const token = randomBytes(32).toString("base64url");
    await auth.createSession({ sessionToken: token, userId: id, expires: new Date(Date.now() + 300_000) });
    return { id, token };
  }

  async function block(blocker: string, blocked: string) {
    return phaseAsUser(instance.pools[1], blocker, (client) => client.query(
      "INSERT INTO app.blocks (blocker_id, blocked_id) VALUES ($1, $2)", [blocker, blocked]));
  }

  beforeAll(async () => {
    instance = createPostgresApiServer({
      authUrl: "https://api.example.test", authSecret: randomBytes(32).toString("base64url"),
      authDatabaseUrl: TEST_AUTH_DATABASE_URL!, appDatabaseUrl: TEST_APP_DATABASE_URL!,
      serviceDatabaseUrl: TEST_SERVICE_DATABASE_URL!,
    });
    const [authPool, app, service] = instance.pools;
    auth = new PostgresAuthStore(authPool, app, service);
    instance.server.listen(0, "127.0.0.1");
    await once(instance.server, "listening");
    const address = instance.server.address();
    if (!address || typeof address === "string") throw new Error("No test server port");
    base = `http://127.0.0.1:${address.port}/api/v1`;
    const directory = await json(await request("/public-courts?city=chicago"), 200);
    expect(directory.items.length).toBeGreaterThan(0);
    court = directory.items[0];
    path = `/public-courts/${court.id}`;
  });

  afterAll(async () => {
    try {
      for (const cleanup of cleanups.reverse()) await cleanup();
    } finally {
      await instance?.close();
    }
  });

  it("reads verified Chicago parks, no seeded check-ins, and only publishes anonymous aggregates", async () => {
    const [, app, service] = instance.pools;
    const existing = await service.query("SELECT 1 FROM app.public_court_checkins LIMIT 1");
    expect(existing.rowCount).toBe(0);
    expect(await json(await request("/public-courts/cities"), 200)).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ citySlug: "chicago", cityStatus: "active" })]),
    });
    expect(await json(await request(path), 200)).toMatchObject({ sourceUrl: expect.stringMatching(/^https:/), liveStatus: null });
    const params = new URLSearchParams({
      city: "chicago", lat: court.lat.toFixed(2), lng: court.lng.toFixed(2), radiusKm: "2",
      ...(court.neighborhood && { neighborhood: court.neighborhood }),
      ...(court.surface && { surface: court.surface }), ...(court.venueType && { venueType: court.venueType }),
      ...(court.lit !== null && { lit: String(court.lit) }),
    });
    expect((await json(await request(`/public-courts?${params}`), 200)).items).toContainEqual(expect.objectContaining({ id: court.id }));
    const [first, second] = await Promise.all([player(), player()]);
    const observation = { openCourts: 1, waitMinutes: 12, surfaceCondition: "dry", courtIssues: ["cracked"], crowdedness: "light" };
    const note = "Private moderation note";
    const proximity = { lat: Number(court.lat.toFixed(2)), lng: Number(court.lng.toFixed(2)) };
    const checkInPath = `${path}/check-ins`;
    const key = randomUUID();
    const input = { ...observation, note, proximityConsent: true, proximity };
    const submissions = await Promise.all([0, 1].map(() => request(checkInPath, first, "POST", input, key)));
    const posted = await json(submissions.find(({ status }) => status === 201)!, 201);
    cleanups.push(() => phaseAsUser(app, first.id, (client) =>
      client.query("DELETE FROM app.public_court_checkins WHERE id = $1", [posted.checkIn.id])));
    for (const response of submissions.filter((response) => !response.bodyUsed)) {
      if (response.status === 201) expect(await json(response, 201)).toEqual(posted);
      else expect(await json(response, 409)).toMatchObject({ error: { code: "IDEMPOTENCY_IN_PROGRESS" } });
    }
    expect(await json(await request(checkInPath, first, "POST", input, key), 201)).toEqual(posted);
    expect(posted.checkIn).toEqual({ ...observation, id: expect.any(String), courtId: court.id, note, createdAt: expect.any(String) });
    expect(posted.liveStatus).toMatchObject({ ...observation, checkInCountLast60m: 1 });
    const directory = await json(await request(path), 200);
    expect(directory.liveStatus).toEqual({
      ...observation, checkInCountLast60m: 1, isStale: false, lastCheckInAt: expect.any(String),
    });
    expect(Date.parse(directory.liveStatus.lastCheckInAt) % 900_000).toBe(0);
    expect((await json(await request("/public-courts?hasOpenCourts=true"), 200)).items).toEqual([directory]);
    expect((await json(await request("/public-courts?hasOpenCourts=false"), 200)).items).toEqual([]);
    const readNote = (id: string) => phaseAsUser(app, id, (client) => client.query(
      "SELECT notes FROM app.public_court_checkins WHERE id = $1", [posted.checkIn.id]));
    expect((await readNote(first.id)).rows).toEqual([{ notes: note }]);
    expect((await readNote(second.id)).rows).toEqual([]);
    await expect(phaseAsUser(app, second.id, (client) => client.query(
      `INSERT INTO app.public_court_checkins (park_id, player_id, open_courts_estimate, wait_minutes, crowdedness)
       VALUES ($1, $2, 1, 0, 'empty')`, [court.id, first.id]))).rejects.toMatchObject({ code: "42501" });
    const tables = ["public_court_checkins", "public_court_participants", "public_court_matchmaking_opt_ins"];
    const forced = await app.query(
      `SELECT relname FROM pg_class WHERE relnamespace = 'app'::regnamespace AND relname = ANY($1::text[])
       AND relrowsecurity AND relforcerowsecurity`, [tables]);
    expect(forced.rows.map(({ relname }) => relname).sort()).toEqual(tables.sort());
  });

  it.skipIf(!TEST_COMPETE_SETUP_DATABASE_URL)("rolls back actor-scoped creator writes when their receipt cannot commit", async () => {
    const setup = new Pool({ connectionString: TEST_COMPETE_SETUP_DATABASE_URL });
    const actor = await player();
    const key = randomUUID();
    const startsAt = new Date(Date.now() + 3_600_000).toISOString();
    const endsAt = new Date(Date.now() + 7_200_000).toISOString();
    const runInput = { startsAt, endsAt, format: "singles", maxPlayers: 2 };
    const checkInInput = { openCourts: 0, waitMinutes: 10, surfaceCondition: "dry", courtIssues: [], crowdedness: "full",
      proximityConsent: true, proximity: { lat: Number(court.lat.toFixed(2)), lng: Number(court.lng.toFixed(2)) } };
    try {
      await setup.query(`
        CREATE FUNCTION app.test_park_creator_role() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NOT pg_has_role(current_user, 'courtside_app', 'USAGE')
            OR current_setting('app.current_user_id', true) IS DISTINCT FROM '${actor.id}' THEN
            RAISE EXCEPTION 'wrong public court creator role';
          END IF;
          RETURN NEW;
        END;
        $$;
        CREATE TRIGGER test_park_creator_role BEFORE INSERT ON app.public_court_sessions
          FOR EACH ROW WHEN (NEW.host_id = '${actor.id}') EXECUTE FUNCTION app.test_park_creator_role();
        CREATE TRIGGER test_park_creator_role BEFORE INSERT ON app.public_court_checkins
          FOR EACH ROW WHEN (NEW.player_id = '${actor.id}') EXECUTE FUNCTION app.test_park_creator_role();
        CREATE FUNCTION app.test_reject_park_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NOT pg_has_role(current_user, 'courtside_app', 'USAGE')
            OR current_setting('app.current_user_id', true) IS DISTINCT FROM NEW.user_id::text THEN
            RAISE EXCEPTION 'wrong public court receipt role';
          END IF;
          RAISE EXCEPTION 'test public court receipt commit failure';
        END;
        $$;
        CREATE CONSTRAINT TRIGGER test_reject_park_receipt AFTER UPDATE ON app.idempotency_keys
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.user_id = '${actor.id}')
        EXECUTE FUNCTION app.test_reject_park_receipt()`);
      expect((await request(`${path}/runs`, actor, "POST", runInput, key)).status).toBe(500);
      expect((await request(`${path}/check-ins`, actor, "POST", checkInInput, key)).status).toBe(500);
      expect((await setup.query("SELECT 1 FROM app.idempotency_keys WHERE user_id = $1", [actor.id])).rowCount).toBe(0);
      expect((await setup.query("SELECT 1 FROM app.public_court_sessions WHERE host_id = $1", [actor.id])).rowCount).toBe(0);
      expect((await setup.query("SELECT 1 FROM app.public_court_checkins WHERE player_id = $1", [actor.id])).rowCount).toBe(0);
    } finally {
      try {
        await setup.query(`DROP TRIGGER IF EXISTS test_reject_park_receipt ON app.idempotency_keys;
          DROP FUNCTION IF EXISTS app.test_reject_park_receipt();
          DROP TRIGGER IF EXISTS test_park_creator_role ON app.public_court_sessions;
          DROP TRIGGER IF EXISTS test_park_creator_role ON app.public_court_checkins;
          DROP FUNCTION IF EXISTS app.test_park_creator_role();
          DELETE FROM app.public_court_sessions WHERE host_id = '${actor.id}';
          DELETE FROM app.public_court_checkins WHERE player_id = '${actor.id}'`);
      } finally {
        await setup.end();
      }
    }
  });

  it("rejects a run more than six hours long by a fraction of a millisecond", async () => {
    const host = await player();
    const start = Math.ceil(Date.now() / 1000) * 1000 + 3_600_000;
    const startsAt = new Date(start).toISOString();
    const endsAt = new Date(start + 6 * 3_600_000).toISOString().replace(".000Z", ".000100Z");
    expect(await json(await request(`${path}/runs`, host, "POST", { startsAt, endsAt, format: "singles", maxPlayers: 2 }), 400))
      .toMatchObject({ error: { code: "VALIDATION_ERROR" } });
  });

  it("atomically caps concurrent joins, promotes in queue order, and hides blocked runs even on replay", async () => {
    const [, app, service] = instance.pools;
    const [host, ...others] = await Promise.all(Array.from({ length: 5 }, () => player()));
    const hour = 3_600_000;
    const firstHour = Math.floor(Date.now() / hour + 2) * hour;
    const startsAt = new Date(firstHour + 13 * 60_000).toISOString();
    const endsAt = new Date(firstHour + 43 * 60_000).toISOString();
    const runInput = { startsAt, endsAt, format: "singles", maxPlayers: 2 };
    const createKey = randomUUID();
    const creations = await Promise.all([0, 1].map(() => request(`${path}/runs`, host, "POST", runInput, createKey)));
    const created = await json(creations.find(({ status }) => status === 201)!, 201);
    expect(created).toMatchObject({ status: "open", joinedCount: 1, myStatus: "joined" });
    const runId = created.id as string;
    cleanups.push(() => phaseAsUser(app, host.id, (client) =>
      client.query("DELETE FROM app.public_court_sessions WHERE id = $1", [runId])));
    for (const response of creations.filter((response) => !response.bodyUsed)) {
      if (response.status === 201) expect(await json(response, 201)).toEqual(created);
      else expect(await json(response, 409)).toMatchObject({ error: { code: "IDEMPOTENCY_IN_PROGRESS" } });
    }
    expect(await json(await request(`${path}/runs`, host, "POST", runInput, createKey), 201)).toEqual(created);
    const target = `${path}/runs/${runId}/join`;
    const { rows: [discovery] } = await phaseAsUser(app, others[3].id, (client) => client.query<{ ends_at: Date }>(
      "SELECT ends_at FROM app.public_court_runs_discovery WHERE session_id = $1", [runId]));
    const discoveredTimes = { startsAt: new Date(firstHour).toISOString(), endsAt: discovery.ends_at.toISOString() };
    expect(await json(await request(`${path}/runs`, others[3]), 200)).toEqual({
      items: [{ id: runId, courtId: court.id, format: "singles", status: "open", maxPlayers: 2, joinedCount: 1,
        waitlistCount: 0, myStatus: "not_joined", ...discoveredTimes }],
      nextCursor: null,
    });
    expect(await json(await request(`${path}/runs`, host), 200)).toMatchObject({ items: [{ startsAt, endsAt }] });
    const entrants = await Promise.all(others.slice(0, 3).map(async (actor) => {
      const key = randomUUID();
      const result: PublicCourtRun = await json(await request(target, actor, "POST", undefined, key), 200);
      return { actor, key, result };
    }));
    const [joined] = entrants.filter(({ result }) => result.myStatus === "joined");
    const waiters = entrants.filter(({ result }) => result.myStatus === "waitlisted")
      .sort((a, b) => a.result.waitlistPosition! - b.result.waitlistPosition!);
    expect(entrants.filter(({ result }) => result.myStatus === "joined")).toHaveLength(1);
    expect(waiters.map(({ result }) => result.joinedCount)).toEqual([2, 2]);
    expect(waiters.every(({ result }) => result.status === "full")).toBe(true);
    expect(joined.result).toMatchObject({ startsAt, endsAt });
    expect(waiters[0].result).toMatchObject(discoveredTimes);
    expect(await json(await request(`${path}/runs`, waiters[0].actor), 200)).toMatchObject({
      items: [{ ...discoveredTimes, waitlistCount: 2, myStatus: "waitlisted", waitlistPosition: waiters[0].result.waitlistPosition }],
    });
    expect(waiters[1].result.waitlistPosition).toBeGreaterThan(waiters[0].result.waitlistPosition!);
    expect((await request(target, joined.actor, "DELETE")).status).toBe(204);
    expect(await json(await request(target, joined.actor, "POST", undefined, joined.key), 200))
      .toEqual(joined.result);
    expect(await json(await request(`${path}/runs`, waiters[0].actor), 200)).toMatchObject({
      items: [expect.objectContaining({ id: runId, startsAt, endsAt, status: "full", myStatus: "joined", joinedCount: 2, waitlistCount: 1 })],
    });
    await block(host.id, waiters[0].actor.id);
    await block(others[3].id, host.id);
    for (const viewer of [waiters[0].actor, others[3], host]) {
      expect(await json(await request(`${path}/runs`, viewer), 200)).toEqual({ items: [], nextCursor: null });
    }
    for (const { actor, key } of [waiters[0], { actor: others[3], key: randomUUID() }]) {
      expect(await json(await request(target, actor, "POST", undefined, key), 404))
        .toMatchObject({ error: { code: "PUBLIC_COURT_RUN_NOT_FOUND" } });
    }
    const appClientsHeld: number[] = [];
    const serviceAcquire = () => appClientsHeld.push(app.totalCount - app.idleCount);
    service.on("acquire", serviceAcquire);
    try {
      expect((await request(target, waiters[0].actor, "DELETE")).status).toBe(204);
    } finally {
      service.off("acquire", serviceAcquire);
    }
    expect(appClientsHeld.length).toBeGreaterThan(0);
    expect(appClientsHeld.every((held) => held === 0)).toBe(true);
    await phaseAsUser(app, host.id, (client) =>
      client.query("UPDATE app.public_court_sessions SET status = 'cancelled' WHERE id = $1", [runId]));
    expect(await json(await request(target, joined.actor, "POST"), 409)).toMatchObject({ error: { code: "PUBLIC_COURT_RUN_CLOSED" } });
  });

  it("persists only own matchmaking preferences and returns opted-in unblocked adults with shared fields only", async () => {
    const [, app] = instance.pools;
    const [viewer, candidate, minor] = await Promise.all([player(), player(), player(true)]);
    await phaseAsUser(app, candidate.id, (client) => client.query(
      "INSERT INTO app.player_profiles (user_id, display_name) VALUES ($1, 'Candidate')", [candidate.id]));
    const interested = { ...defaults, optedIn: true, interestedCourtIds: [court.id], preferredFormats: ["singles"] };
    expect(await json(await request(preferences, candidate), 200)).toEqual(defaults);
    expect(await json(await request(preferences, minor, "PUT", interested), 403)).toMatchObject({ error: { code: "AGE_INELIGIBLE" } });
    expect(await json(await request(preferences, candidate, "PUT", { ...interested, interestedCourtIds: [randomUUID()] }), 400))
      .toMatchObject({ error: { code: "VALIDATION_ERROR" } });
    expect(await json(await request(preferences, candidate, "PUT", interested), 200)).toEqual(interested);
    cleanups.push(() => phaseAsUser(app, candidate.id, (client) =>
      client.query("DELETE FROM app.public_court_matchmaking_opt_ins WHERE player_id = $1", [candidate.id])));
    expect(await json(await request(preferences, candidate), 200)).toEqual(interested);
    expect((await phaseAsUser(app, viewer.id, (client) => client.query(
      "SELECT 1 FROM app.public_court_matchmaking_opt_ins WHERE player_id = $1", [candidate.id]))).rows).toEqual([]);
    expect(await json(await request(preferences, viewer), 200)).toEqual(defaults);
    const target = `${path}/matchmaking`;
    expect(await json(await request(target, viewer), 200)).toEqual({
      items: [{ playerId: candidate.id, displayName: "Candidate" }], nextCursor: null,
    });
    const optedOut = { ...interested, optedIn: false };
    expect(await json(await request(preferences, candidate, "PUT", optedOut), 200)).toEqual(optedOut);
    expect(await json(await request(target, viewer), 200)).toEqual({ items: [], nextCursor: null });
    await json(await request(preferences, candidate, "PUT", interested), 200);
    await block(candidate.id, viewer.id);
    expect(await json(await request(target, viewer), 200)).toEqual({ items: [], nextCursor: null });
  });

  it.skipIf(!TEST_COMPETE_SETUP_DATABASE_URL)("ranks by the requester's analysed playstyle when no run asks for one", async () => {
    const [, app] = instance.pools;
    const setup = new Pool({ connectionString: TEST_COMPETE_SETUP_DATABASE_URL, max: 1 });
    cleanups.push(() => setup.end());
    await setup.query("SET session_replication_role = replica");
    const analysed = async (playstyle: string, actor: Awaited<ReturnType<typeof player>>) => {
      const [consent, clip, job] = [randomUUID(), randomUUID(), randomUUID()];
      await setup.query("INSERT INTO app.player_profiles (user_id, display_name) VALUES ($1, 'Analysed')", [actor.id]);
      await setup.query(`INSERT INTO app.consent_records (id, user_id, purpose, policy_version)
        VALUES ($1, $2, 'video_analysis', '1')`, [consent, actor.id]);
      await setup.query(`INSERT INTO app.clips (id, user_id, consent_id, storage_key, content_type, size_bytes, status)
        VALUES ($1::uuid, $2, $3, $1::uuid::text, 'video/mp4', 1024, 'ready')`, [clip, actor.id, consent]);
      await setup.query(`INSERT INTO app.ai_coach_jobs (id, user_id, clip_id, kind, idempotency_key, deadline_at, status)
        VALUES ($1::uuid, $2, $3, 'clip_analysis', $1::uuid::text, now() + interval '1 hour', 'succeeded')`, [job, actor.id, clip]);
      await setup.query(`INSERT INTO app.clip_analyses (job_id, clip_id, user_id, playstyle, summary, hud)
        VALUES ($1, $2, $3, $4, 'Synthetic fixture', '{}')`, [job, clip, actor.id, playstyle]);
      return actor;
    };
    const park = (await json(await request("/public-courts?city=chicago"), 200)).items
      .filter(({ id }: PublicCourt) => id !== court.id)[2] as PublicCourt;
    const requester = await analysed("counterpuncher", await player());
    const candidates = [await player(), await player(), await player()].sort((a, b) => a.id.localeCompare(b.id));
    for (const [index, candidate] of candidates.entries()) {
      await analysed(index === 2 ? "counterpuncher" : "big_server", candidate);
    }
    for (const candidate of candidates) {
      cleanups.push(() => phaseAsUser(app, candidate.id, (client) =>
        client.query("DELETE FROM app.public_court_matchmaking_opt_ins WHERE player_id = $1", [candidate.id])));
      await json(await request(preferences, candidate, "PUT",
        { ...defaults, optedIn: true, interestedCourtIds: [park.id], sharePlaystyle: true }), 200);
    }
    const ranked = async () => (await json(await request(`/public-courts/${park.id}/matchmaking`, requester), 200)).items
      .map((item: { playerId: string }) => item.playerId);
    const ids = candidates.map(({ id }) => id);
    await expect(ranked()).resolves.toEqual([ids[2], ids[0], ids[1]]);

    await setup.query("UPDATE app.consent_records SET revoked_at = now() WHERE user_id = $1", [requester.id]);
    await expect(ranked()).resolves.toEqual(ids);
  });

  it("keeps later matchmaking candidates reachable when earlier candidates opt out", async () => {
    const [, app] = instance.pools;
    const viewer = await player();
    const candidates = await Promise.all([player(), player(), player()]);
    const directory = await json(await request("/public-courts?city=chicago"), 200);
    const otherCourt = (directory.items as PublicCourt[]).find(({ id }) => id !== court.id)!;
    const interested = { ...defaults, optedIn: true, interestedCourtIds: [otherCourt.id] };
    for (const candidate of candidates) {
      await phaseAsUser(app, candidate.id, (client) => client.query(
        "INSERT INTO app.player_profiles (user_id, display_name) VALUES ($1, 'Candidate')", [candidate.id]));
      cleanups.push(() => phaseAsUser(app, candidate.id, (client) =>
        client.query("DELETE FROM app.public_court_matchmaking_opt_ins WHERE player_id = $1", [candidate.id])));
      await json(await request(preferences, candidate, "PUT", interested), 200);
    }
    const target = `/public-courts/${otherCourt.id}/matchmaking`;
    const first = await json(await request(`${target}?limit=2`, viewer), 200);
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).toEqual(expect.any(String));
    const shown = new Set(first.items.map((item: { playerId: string }) => item.playerId));
    for (const candidate of candidates.filter(({ id }) => shown.has(id))) {
      await json(await request(preferences, candidate, "PUT", { ...interested, optedIn: false }), 200);
    }
    const remaining = candidates.find(({ id }) => !shown.has(id))!;
    expect(await json(await request(`${target}?cursor=${first.nextCursor}&limit=2`, viewer), 200)).toEqual({
      items: [{ playerId: remaining.id, displayName: "Candidate" }], nextCursor: null,
    });
  });

  it("ranks matching playstyle first, then shared rating proximity, then player ID across pages", async () => {
    const [, app, service] = instance.pools;
    const requester = await player();
    const directory = await json(await request("/public-courts?city=chicago"), 200);
    const rankedCourt = (directory.items as PublicCourt[])[2];
    const target = `/public-courts/${rankedCourt.id}`;
    const interested = { ...defaults, optedIn: true, interestedCourtIds: [rankedCourt.id], sharePlaystyle: true };
    const profile = (actorId: string, utr: number, elo: number) => service.query(
      "INSERT INTO app.player_profiles (user_id, display_name, self_reported_utr, courtside_rating) VALUES ($1, 'Player', $2, $3)",
      [actorId, utr, elo]);
    await profile(requester.id, 8, 1500);
    const candidates = await Promise.all([
      ["counterpuncher", "courtside_elo", 10, 1540],
      ["counterpuncher", "self_reported_utr", 8.01, 1900],
      ["counterpuncher", "self_reported_utr", 8.01, 1800],
      ["counterpuncher", "none", 8, 1500],
      ["all_court", "both", 8, 1500],
      [null, "both", 8, 1500],
    ].map(async ([playstyle, shareRating, utr, elo]) => {
      const candidate = await player();
      await profile(candidate.id, Number(utr), Number(elo));
      await json(await request(preferences, candidate, "PUT", { ...interested, shareRating }), 200);
      cleanups.push(() => phaseAsUser(app, candidate.id, (client) =>
        client.query("DELETE FROM app.public_court_matchmaking_opt_ins WHERE player_id = $1", [candidate.id])));
      await phaseAsUser(app, candidate.id, (client) => client.query(
        "UPDATE app.public_court_matchmaking_opt_ins SET playstyle = $2 WHERE player_id = $1", [candidate.id, playstyle]));
      return candidate;
    }));
    const startsAt = new Date(Date.now() + 3_600_000).toISOString();
    const endsAt = new Date(Date.now() + 7_200_000).toISOString();
    const run = await json(await request(`${target}/runs`, requester, "POST", {
      startsAt, endsAt, format: "singles", maxPlayers: 2, matchmakingCriteria: { playstyle: "counterpuncher" },
    }), 201);
    cleanups.push(() => phaseAsUser(app, requester.id, (client) =>
      client.query("DELETE FROM app.public_court_sessions WHERE id = $1", [run.id])));
    const endpoint = `${target}/matchmaking?runId=${run.id}`;
    const first = await json(await request(`${endpoint}&limit=2`, requester), 200);
    expect(first.items.map(({ playerId }: { playerId: string }) => playerId)).toEqual([candidates[1].id, candidates[2].id].sort());
    expect(first.nextCursor).toEqual(expect.any(String));
    const earlier = candidates.find(({ id }) => id === first.items[0].playerId)!;
    await json(await request(preferences, earlier, "PUT", { ...interested, optedIn: false }), 200);
    const rest = await json(await request(`${endpoint}&cursor=${first.nextCursor}`, requester), 200);
    expect(rest.items.map(({ playerId }: { playerId: string }) => playerId))
      .toEqual([candidates[0].id, candidates[3].id, candidates[4].id, candidates[5].id]);
    expect(rest.items[1]).not.toHaveProperty("courtsideRating");
    expect(rest.items[1]).not.toHaveProperty("selfReportedUtr");
    expect(rest.items[3]).not.toHaveProperty("playstyle");
    expect(rest.nextCursor).toBeNull();
  });

  it("preserves fractional Elo differences before using player ID to break ties", async () => {
    const [, app, service] = instance.pools;
    const viewer = await player();
    const [farther, closer] = (await Promise.all([player(), player()]))
      .sort((a, b) => a.id.localeCompare(b.id));
    const interested = { ...defaults, optedIn: true, interestedCourtIds: [court.id], shareRating: "courtside_elo" };
    for (const [actor, elo] of [[viewer, 1500], [farther, 1500.004], [closer, 1500.001]] as const) {
      await service.query("INSERT INTO app.player_profiles (user_id, display_name, courtside_rating) VALUES ($1, 'Player', $2)",
        [actor.id, elo]);
    }
    for (const candidate of [farther, closer]) {
      await json(await request(preferences, candidate, "PUT", interested), 200);
      cleanups.push(() => phaseAsUser(app, candidate.id, (client) =>
        client.query("DELETE FROM app.public_court_matchmaking_opt_ins WHERE player_id = $1", [candidate.id])));
    }
    const first = await json(await request(`${path}/matchmaking?limit=1`, viewer), 200);
    expect(first.items).toMatchObject([{ playerId: closer.id }]);
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = await json(await request(`${path}/matchmaking?limit=1&cursor=${first.nextCursor}`, viewer), 200);
    expect(second.items).toMatchObject([{ playerId: farther.id }]);
  });

  it("breaks equal UTR gaps by player ID across pages", async () => {
    const [, app, service] = instance.pools;
    const viewer = await player();
    const directory = await json(await request("/public-courts?city=chicago"), 200);
    const otherCourt = (directory.items as PublicCourt[]).find(({ id }) => id !== court.id)!;
    const target = `/public-courts/${otherCourt.id}/matchmaking`;
    const [lowerId, higherId] = (await Promise.all([player(), player()]))
      .sort((a, b) => a.id.localeCompare(b.id));
    for (const [actor, utr] of [[viewer, 6.3], [lowerId, 6.4], [higherId, 6.2]] as const) {
      await service.query("INSERT INTO app.player_profiles (user_id, display_name, self_reported_utr) VALUES ($1, 'Player', $2)",
        [actor.id, utr]);
    }
    const interested = { ...defaults, optedIn: true, interestedCourtIds: [otherCourt.id], shareRating: "self_reported_utr" };
    for (const candidate of [lowerId, higherId]) {
      await json(await request(preferences, candidate, "PUT", interested), 200);
      cleanups.push(() => phaseAsUser(app, candidate.id, (client) =>
        client.query("DELETE FROM app.public_court_matchmaking_opt_ins WHERE player_id = $1", [candidate.id])));
    }
    const first = await json(await request(`${target}?limit=1`, viewer), 200);
    expect(first.items).toMatchObject([{ playerId: lowerId.id }]);
    const second = await json(await request(`${target}?limit=1&cursor=${first.nextCursor}`, viewer), 200);
    expect(second.items).toMatchObject([{ playerId: higherId.id }]);
  });
});
