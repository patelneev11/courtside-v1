import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { applyElo } from "@courtside/competition";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiServer } from "../../src/app.js";
import { blockId, type EnrollmentPayment } from "../../src/compete/domain.js";
import { PostgresCompeteStore } from "../../src/compete/postgres-store.js";
import { phaseAsUser } from "../../src/db/postgres-phase-transaction.js";
import { PostgresAuthStore } from "../../src/db/postgres-store.js";

const {
  TEST_COMPETE_SETUP_DATABASE_URL,
  TEST_AUTH_DATABASE_URL, TEST_APP_DATABASE_URL, TEST_SERVICE_DATABASE_URL,
} = process.env;
const sets = [{ playerAGames: 6, playerBGames: 4 }, { playerAGames: 6, playerBGames: 3 }];

const configured = TEST_COMPETE_SETUP_DATABASE_URL
  && TEST_AUTH_DATABASE_URL && TEST_APP_DATABASE_URL && TEST_SERVICE_DATABASE_URL;
describe.skipIf(!configured)("Postgres Phase 3 with migrations 0001–0005", () => {
  const setup = new Pool({ connectionString: TEST_COMPETE_SETUP_DATABASE_URL, connectionTimeoutMillis: 2000 });
  const app = new Pool({ connectionString: TEST_APP_DATABASE_URL, connectionTimeoutMillis: 2000 });
  const auth = new Pool({ connectionString: TEST_AUTH_DATABASE_URL, connectionTimeoutMillis: 2000 });
  const service = new Pool({ connectionString: TEST_SERVICE_DATABASE_URL, connectionTimeoutMillis: 2000 });
  const store = new PostgresAuthStore(auth, app, service);
  const players: string[] = [];
  const sessions = new Map<string, string>();
  const league = randomUUID();
  const paidLeague = randomUUID();
  const division = randomUUID();
  const paidDivision = randomUUID();
  const match = randomUUID();
  const feedPost = randomUUID();
  const feedComment = randomUUID();
  const paid = new Map<string, EnrollmentPayment>();
  const sandbox = {
    async start(id: string) {
      const paymentIntentId = `pi_${id}`;
      const state: EnrollmentPayment = {
        paymentState: "requires_action", paymentAction: { clientSecret: "sandbox-fixture" }, failureReason: null, retryable: false,
      };
      paid.set(paymentIntentId, state);
      return { ...state, paymentIntentId };
    },
    async state(id: string) { return paid.get(id)!; },
  };
  const server = createApiServer({
    store, compete: new PostgresCompeteStore(app, service, sandbox), origin: "https://courtside.test", authSecret: randomUUID(),
  });
  let base: string;

  beforeAll(async () => {
    for (const index of [0, 1, 2]) {
      const email = `${randomUUID()}@example.test`;
      const playerId = randomUUID();
      players.push(playerId);
      const sessionToken = randomBytes(32).toString("base64url");
      sessions.set(playerId, sessionToken);
      await setup.query("INSERT INTO app.users (id,email,age_screened_at) VALUES ($1,$2,now())", [playerId, email]);
      await setup.query("INSERT INTO app.user_roles (user_id,role) VALUES ($1,'player')", [playerId]);
      await store.createSession({ userId: playerId, sessionToken, expires: new Date(Date.now() + 120_000) });
      await setup.query("INSERT INTO app.player_profiles (user_id,display_name,courtside_rating) VALUES ($1,$2,$3)",
        [playerId, `Player ${index}`, [1300, 1600, 1500][index]]);
      await setup.query("INSERT INTO app.partner_preferences (player_id,city,state,is_active) VALUES ($1,'Austin','TX',true)", [playerId]);
    }
    for (const [leagueId, divisionId, fee] of [[league, division, 0], [paidLeague, paidDivision, 1000]] as const) {
      const season = randomUUID();
      await setup.query("INSERT INTO app.leagues (id,name,city,state,is_public) VALUES ($1,$2,'Austin','TX',true)", [leagueId, leagueId]);
      await setup.query(`INSERT INTO app.seasons (id,league_id,name,starts_on,ends_on,status,fee_cents)
        VALUES ($1,$2,'Spring',current_date,current_date+42,'enrolling',$3)`, [season, leagueId, fee]);
      await setup.query(`INSERT INTO app.divisions (id,season_id,name,format,level_min,level_max,capacity)
        VALUES ($1,$2,'Singles','singles',2.5,5.5,2)`, [divisionId, season]);
    }
    await setup.query(`INSERT INTO app.matches (id,source,division_id,player_a_id,player_b_id)
      VALUES ($1,'league',$2,$3,$4)`, [match, division, ...players.slice(0, 2)]);
    await setup.query("INSERT INTO app.feed_posts (id,author_id,kind,body,visibility) VALUES ($1,$2,'text','Fixture','public')", [feedPost, players[1]]);
    await setup.query("INSERT INTO app.feed_comments (id,post_id,author_id,body) VALUES ($1,$2,$3,'Fixture')", [feedComment, feedPost, players[1]]);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No local address");
    base = `http://127.0.0.1:${address.port}/api/v1`;
  });

  afterAll(async () => {
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (players.length) await setup.query("DELETE FROM app.users WHERE id=ANY($1::uuid[])", [players]);
    await setup.query("DELETE FROM app.leagues WHERE id=ANY($1::uuid[])", [[league, paidLeague]]);
    await Promise.all([setup.end(), app.end(), auth.end(), service.end()]);
  });

  async function request(path: string, player: string, status: number, method = "GET", body?: unknown, key = randomUUID()) {
    const response = await fetch(base + path, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: {
        authorization: `Bearer ${sessions.get(player)}`, "Idempotency-Key": key,
        ...(body !== undefined && { "content-type": "application/json" }),
      },
    });
    const value = response.status === 204 ? null : await response.json();
    expect(response.status, JSON.stringify(value)).toBe(status);
    return value;
  }

  it("uses separate app and service logins for enrollment, schedule, score, Elo and standings", async () => {
    const [a, b, c] = players;
    expect((await service.query("SELECT id FROM app.matches WHERE id=$1", [match])).rowCount).toBe(1);
    await expect(app.query("SELECT id FROM app.matches")).resolves.toMatchObject({ rowCount: 0 });
    expect(await request("/leagues", a, 200)).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ id: league })]) });
    expect(await request(`/leagues/${league}/divisions`, a, 200)).toMatchObject({ items: [{ id: division, name: "Singles" }] });
    const enrollmentKey = randomUUID();
    const enrollment = await request(`/leagues/${league}/enrollments`, a, 201, "POST", undefined, enrollmentKey);
    const receiptQuery = "SELECT key FROM app.idempotency_keys WHERE user_id = $1 AND key = $2";
    expect((await setup.query(receiptQuery, [a, enrollmentKey])).rows).toEqual([{ key: enrollmentKey }]);
    await phaseAsUser(app, a, (db) => db.query(receiptQuery, [a, enrollmentKey])).then(
      ({ rows }) => expect(rows).toEqual([]),
      (error: unknown) => expect(error).toMatchObject({ code: "42501" }),
    );
    expect(await request(`/leagues/${league}/enrollments/${enrollment.id}`, b, 404)).toMatchObject({ error: { code: "LEAGUE_ENROLLMENT_NOT_FOUND" } });
    await request(`/leagues/${league}/enrollments`, b, 201, "POST");
    expect(await request(`/leagues/${league}/enrollments`, c, 409, "POST")).toMatchObject({ error: { code: "LEAGUE_ENROLLMENT_UNAVAILABLE" } });
    const schedule = `/matches/${match}/schedule`;
    const input = { startsAt: "2099-01-01T12:00:00Z", endsAt: "2099-01-01T13:00:00Z" };
    const first = (await request(schedule, a, 200, "POST", input)).scheduleProposal;
    const second = (await request(schedule, b, 200, "POST", input)).scheduleProposal;
    await request(`${schedule}/accept`, a, 409, "POST", { proposalId: first.id });
    await request(`${schedule}/accept`, a, 200, "POST", { proposalId: second.id });
    await setup.query("UPDATE app.matches SET scheduled_starts_at=now()-interval '2 hours', scheduled_ends_at=now()-interval '1 hour' WHERE id=$1", [match]);
    const score = `/matches/${match}/score-reports`;
    const key = randomUUID();
    await setup.query(`CREATE FUNCTION app_private.reject_pending_score_fixture() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.id = TG_ARGV[0]::uuid THEN
          RAISE EXCEPTION 'fixture: abort score transaction';
        END IF;
        RETURN NEW;
      END; $$`);
    await setup.query(`CREATE CONSTRAINT TRIGGER reject_pending_score
      AFTER UPDATE ON app.matches DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
      WHEN (NEW.status = 'awaiting_confirmation') EXECUTE FUNCTION app_private.reject_pending_score_fixture('${match}')`);
    try {
      await request(score, a, 500, "POST", { sets }, key);
      expect(await request(`/matches/${match}`, a, 200)).toMatchObject({ status: "scheduled", scoreReports: [] });
    } finally {
      await setup.query("DROP TRIGGER reject_pending_score ON app.matches");
      await setup.query("DROP FUNCTION app_private.reject_pending_score_fixture()");
    }
    const outcomes = await Promise.all([request(score, a, 200, "POST", { sets }, key), request(score, b, 200, "POST", { sets })]);
    expect(outcomes.map((row) => row.status)).toEqual(expect.arrayContaining(["confirmed", "awaiting_confirmation"]));
    expect(outcomes.find((row) => row.status === "confirmed")).toMatchObject({
      scoreReports: expect.arrayContaining([{ reportedByUserId: a, reportedAt: expect.any(String), sets },
        { reportedByUserId: b, reportedAt: expect.any(String), sets }]),
      result: { resolution: "dual_confirmation", winnerUserId: a, sets },
    });
    expect(await request("/profiles/player/me/rating-history", a, 200)).toMatchObject({
      courtsideRating: applyElo(1300, 1600, true)[0], items: [{ matchId: match, ratedMatches: 1 }],
    });
    expect((await setup.query("SELECT count(*)::int n FROM app.rating_history WHERE match_id=$1", [match])).rows[0].n).toBe(2);
    const { rows: [migration] } = await service.query<{ present: boolean }>(
      "SELECT to_regclass('app.leaderboard_point_ledger') IS NOT NULL AS present",
    );
    if (migration.present) {
      const { rows } = await service.query(`SELECT player_id, source_type, points FROM app.leaderboard_point_ledger
        WHERE source_id=$1 AND occurred_at=(SELECT confirmed_at FROM app.matches WHERE id=$1)`, [match]);
      expect(rows).toHaveLength(3);
      expect(rows).toEqual(expect.arrayContaining([
        { player_id: a, source_type: "match_played", points: 15 },
        { player_id: b, source_type: "match_played", points: 15 },
        { player_id: a, source_type: "match_win", points: 25 },
      ]));
    }
    expect(await request(`/leagues/${league}/divisions/${division}/standings`, a, 200)).toMatchObject({
      items: [{ rank: 1, displayName: "Player 0", wins: 1 }, { rank: 2, displayName: "Player", wins: 0 }],
    });
  });

  it("maintains a paid reservation through provider state without persisting the client secret in idempotency", async () => {
    const [a] = players;
    const endpoint = `/leagues/${paidLeague}/enrollments`;
    const key = randomUUID();
    const item = await request(endpoint, a, 201, "POST", undefined, key);
    expect(item).toMatchObject({ status: "pending", paymentState: "requires_action", paymentAction: { clientSecret: "sandbox-fixture" } });
    expect(await request(endpoint, a, 201, "POST", undefined, key)).toEqual(item);
    const info = (await setup.query("SELECT response_body FROM app.idempotency_keys WHERE key=$1", [key])).rows[0].response_body;
    expect(info).toEqual({ body: { id: item.id }, status: 201, location: `/api/v1${endpoint}/${item.id}`,
      paymentIntentId: `pi_${item.id}` });
    paid.set(`pi_${item.id}`, { paymentState: "succeeded", paymentAction: null, failureReason: null, retryable: false });
    expect(await request(`${endpoint}/${item.id}`, a, 200)).toMatchObject({ status: "confirmed", paymentState: "succeeded" });
    await setup.query("UPDATE app.idempotency_keys SET response_body=response_body - 'paymentIntentId' WHERE key=$1", [key]);
    paid.delete(`pi_${item.id}`);
    const legacy = { id: item.id, status: "confirmed", paymentState: "succeeded", paymentAction: null, retryable: false };
    expect(await request(`${endpoint}/${item.id}`, a, 200)).toMatchObject(legacy);
    expect(await request(endpoint, a, 201, "POST", undefined, key)).toMatchObject(legacy);
  });

  it("reads persisted history for only the actor on the app pool without the mutation lock", async () => {
    const [a, b, c] = players;
    const history = "/profiles/player/me/rating-history";
    const actor = await store.getAccount(a);
    const { rows: [entry] } = await setup.query('SELECT rating_before::float8 "ratingBefore" FROM app.rating_history WHERE player_id=$1', [a]);
    await setup.query(`INSERT INTO app.rating_history
      (player_id,match_id,algorithm_version,rating_before,rating_after,rated_matches,confidence)
      VALUES ($1,$2,'elo-v1',1400,1416,1,'provisional')`, [a, match]);
    await setup.query("UPDATE app.rating_history SET algorithm_version='elo-v1' WHERE player_id=$1 AND match_id=$2", [b, match]);
    const serviceUnavailable = new Pool({ connectionString: TEST_SERVICE_DATABASE_URL });
    await serviceUnavailable.end();
    const locker = await setup.connect();
    try {
      await locker.query("BEGIN");
      await locker.query("SELECT pg_advisory_xact_lock(hashtextextended('courtside-phase3-mutations', 0))");
      const onlyApp = new PostgresCompeteStore(app, serviceUnavailable);
      expect((await onlyApp.execute(actor!, {
        name: "history", ids: [], input: undefined, page: { offset: 0, limit: 1, cursor: String },
      })).body)
        .toMatchObject({ items: [{ matchId: match, ratingBefore: entry.ratingBefore }], nextCursor: null });
      expect((await request(history, b, 200)).items).toMatchObject([{ ratingBefore: 1600, algorithmVersion: "elo-v1" }]);
      expect((await request(history, c, 200)).items).toEqual([]);
    } finally {
      await locker.query("ROLLBACK");
      locker.release();
    }
  });

  it("includes playoff singles in the existing league match representation", async () => {
    const [a, b, c] = players;
    const { rows: [row] } = await setup.query(`INSERT INTO app.matches (source,division_id,player_a_id,player_b_id)
      VALUES ('playoff',$1,$2,$3) RETURNING id`, [division, a, b]);
    expect((await request("/matches", a, 200)).items).toEqual(expect.arrayContaining([expect.objectContaining({ id: row.id, source: "league" })]));
    expect(await request(`/matches/${row.id}`, b, 200)).toMatchObject({ id: row.id, source: "league" });
    await request(`/matches/${row.id}`, c, 404);
    await setup.query("UPDATE app.matches SET winner_id=$2 WHERE id=$1", [match, b]);
    expect(await request(`/matches/${match}`, a, 200)).toMatchObject({
      result: { winnerUserId: b, resolution: "authorized_review" },
    });
    await request(`/matches/${row.id}/score-reports`, a, 200, "POST", { sets });
    await request(`/matches/${row.id}/score-reports`, b, 200, "POST", { sets });
    const [afterCorrectionA, afterCorrectionB] = applyElo(1300, 1600, false);
    const [current] = applyElo(afterCorrectionA, afterCorrectionB, true);
    expect(await request("/profiles/player/me/rating-history", a, 200)).toMatchObject({
      courtsideRating: current,
      items: [{ matchId: row.id, ratedMatches: 2 }, { matchId: match, ratingBefore: 1300, ratingAfter: afterCorrectionA, ratedMatches: 1 }],
    });
  });

  it("accepts published screened coach profiles but not hidden profiles or reverse blocks", async () => {
    const [a, , coach] = players;
    await setup.query("INSERT INTO app.user_roles (user_id,role) VALUES ($1,'coach')", [coach]);
    await setup.query("INSERT INTO app.coach_profiles (user_id,display_name) VALUES ($1,'Coach')", [coach]);
    const target = { kind: "profile", id: coach };
    await request("/safety/blocks", a, 404, "POST", target);
    await setup.query("UPDATE app.coach_profiles SET is_public=true WHERE user_id=$1", [coach]);
    await request("/safety/reports", a, 201, "POST", { target, reason: "other" });
    const block = await request("/safety/blocks", a, 200, "POST", target);
    await request("/safety/reports", a, 201, "POST", { target, reason: "other" });
    await request(`/safety/blocks/${block.id}`, a, 204, "DELETE");
    await setup.query("INSERT INTO app.blocks (blocker_id,blocked_id) VALUES ($1,$2)", [coach, a]);
    await request("/safety/reports", a, 404, "POST", { target, reason: "other" });
    await setup.query("DELETE FROM app.blocks WHERE blocker_id=$1 AND blocked_id=$2", [coach, a]);
  });

  it("blocks duplicate league enrollments but allows renewal after completed or cancelled seasons", async () => {
    const [, b] = players;
    const oldSeason = randomUUID();
    const oldDivision = randomUUID();
    await setup.query(`INSERT INTO app.seasons (id,league_id,name,starts_on,ends_on,status)
      VALUES ($1,$2,'Previous season',current_date-42,current_date,'completed')`, [oldSeason, paidLeague]);
    await setup.query(`INSERT INTO app.divisions (id,season_id,name,format,level_min,level_max,capacity)
      VALUES ($1,$2,'Singles','singles',2.5,5.5,2)`, [oldDivision, oldSeason]);
    const { rows: [oldEnrollment] } = await setup.query(`INSERT INTO app.enrollments (division_id,player_id,status)
      VALUES ($1,$2,'confirmed') RETURNING id`, [oldDivision, b]);
    const endpoint = `/leagues/${paidLeague}/enrollments`;
    for (const status of ["active", "playoffs"]) {
      await setup.query("UPDATE app.seasons SET status=$2 WHERE id=$1", [oldSeason, status]);
      expect(await request(endpoint, b, 409, "POST")).toMatchObject({ error: { code: "LEAGUE_ENROLLMENT_CONFLICT" } });
    }
    await setup.query("UPDATE app.seasons SET status='completed' WHERE id=$1", [oldSeason]);
    await setup.query(`WITH season AS (
      INSERT INTO app.seasons (league_id,name,starts_on,ends_on,status)
      VALUES ($1,'Cancelled season',current_date-42,current_date,'cancelled') RETURNING id
    ), division AS (
      INSERT INTO app.divisions (season_id,name,format,level_min,level_max,capacity)
      SELECT id,'Singles','singles',2.5,5.5,2 FROM season RETURNING id
    )
    INSERT INTO app.enrollments (division_id,player_id,status)
    SELECT id,$2,'pending' FROM division`, [paidLeague, b]);
    const enrollment = await request(endpoint, b, 201, "POST");
    paid.set(`pi_${enrollment.id}`, { paymentState: "succeeded", paymentAction: null, failureReason: null, retryable: false });
    expect(await request(`${endpoint}/${enrollment.id}`, b, 200)).toMatchObject({
      divisionId: paidDivision, status: "confirmed", paymentState: "succeeded", pricing: { currency: "USD" },
    });
    expect(await request(endpoint, b, 409, "POST")).toMatchObject({ error: { code: "LEAGUE_ENROLLMENT_CONFLICT" } });
    expect(await request(`${endpoint}/${oldEnrollment.id}`, b, 200)).toMatchObject({ divisionId: oldDivision, status: "confirmed" });
  });

  it("keeps a failed paid enrollment when the player retries in the same division", async () => {
    const [, b] = players;
    const endpoint = `/leagues/${paidLeague}/enrollments`;
    const { rows: [confirmed] } = await setup.query("SELECT id FROM app.enrollments WHERE division_id=$1 AND player_id=$2", [paidDivision, b]);
    await setup.query("UPDATE app.enrollments SET status='cancelled' WHERE id=$1", [confirmed.id]);
    const first = await request(endpoint, b, 201, "POST");
    paid.set(`pi_${first.id}`, { paymentState: "failed", paymentAction: null, failureReason: "provider_rejected", retryable: false });
    expect(await request(`${endpoint}/${first.id}`, b, 200)).toMatchObject({ status: "failed", paymentState: "failed" });
    const next = await request(endpoint, b, 201, "POST");
    expect(next).toMatchObject({ divisionId: paidDivision, status: "pending" });
    expect(next.id).not.toBe(first.id);
    expect((await setup.query("SELECT status FROM app.enrollments WHERE id=$1", [first.id])).rows).toEqual([{ status: "failed" }]);
  });

  it("includes a settled paid player in weekly pairings without a status request", async () => {
    const [a, b] = players;
    const { rows: [pending] } = await setup.query("SELECT id FROM app.enrollments WHERE division_id=$1 AND player_id=$2 AND status='pending'",
      [paidDivision, b]);
    await setup.query("UPDATE app.seasons SET status='active' WHERE league_id=$1 AND status='enrolling'", [paidLeague]);
    await expect(PostgresCompeteStore.generateWeeklyPairings(service, paidDivision, 1)).rejects
      .toMatchObject({ code: "BOOKING_PROVIDER_UNAVAILABLE" });
    await expect(PostgresCompeteStore.generateWeeklyPairings(service, paidDivision, 1, {
      async state() { throw new Error("provider unavailable"); },
    })).rejects.toMatchObject({ code: "BOOKING_PROVIDER_UNAVAILABLE" });
    expect(await PostgresCompeteStore.generateWeeklyPairings(service, paidDivision, 1, sandbox)).toBe(0);
    paid.set(`pi_${pending.id}`, { paymentState: "succeeded", paymentAction: null, failureReason: null, retryable: false });
    expect(await PostgresCompeteStore.generateWeeklyPairings(service, paidDivision, 1, sandbox)).toBe(1);
    const { rows: [pairing] } = await setup.query(
      "SELECT player_a_id,player_b_id FROM app.weekly_pairings WHERE division_id=$1 AND week_number=1", [paidDivision]);
    expect([pairing.player_a_id, pairing.player_b_id].sort()).toEqual([a, b].sort());
    expect((await setup.query("SELECT status FROM app.enrollments WHERE id=$1", [pending.id])).rows).toEqual([{ status: "confirmed" }]);
  });

  it("records stable block context across keys and allows confidential reports without opening hidden reads", async () => {
    const [a, b, c] = players;
    const type = { kind: "feed_post", id: feedPost };
    const receipt = await request("/safety/blocks", a, 200, "POST", type);
    expect(await request("/safety/blocks", a, 200, "POST", type)).toEqual(receipt);
    expect(await request("/safety/blocks", a, 200)).toMatchObject({ items: [receipt] });
    expect(await request(`/matches/${match}`, b, 404)).toMatchObject({ error: { code: "MATCH_NOT_FOUND" } });
    await request("/safety/reports", a, 201, "POST", { target: { kind: "feed_comment", id: feedComment }, reason: "other" });
    await request("/safety/reports", a, 201, "POST", { target: { kind: "profile", id: b }, reason: "other" });
    await request("/safety/reports", a, 201, "POST", { target: { kind: "match", id: match }, reason: "other" });
    await request("/safety/reports", b, 404, "POST", { target: { kind: "profile", id: a }, reason: "other" });
    await request("/safety/reports", b, 201, "POST", { target: { kind: "match", id: match }, reason: "other" });
    await request("/safety/reports", c, 404, "POST", { target: { kind: "match", id: match }, reason: "other" });
    await request(`/safety/blocks/${receipt.id}`, a, 204, "DELETE");
    expect(await request("/safety/blocks", a, 200, "POST", type)).toEqual(receipt);
    expect(await request("/safety/blocks", a, 200, "POST", type)).toEqual(receipt);
    await request(`/safety/blocks/${receipt.id}`, a, 204, "DELETE");
  });

  it("allows a player profile report after blocking that profile, but not from the blocked player", async () => {
    const [a, b] = players;
    const target = { kind: "profile", id: b };
    const receipt = await request("/safety/blocks", a, 200, "POST", target);
    await request("/safety/reports", a, 201, "POST", { target, reason: "other" });
    expect(await request("/safety/reports", b, 404, "POST", { target: { kind: "profile", id: a }, reason: "other" }))
      .toMatchObject({ error: { code: "SAFETY_TARGET_NOT_FOUND" } });
    expect(await request("/safety/blocks", b, 404, "POST", { kind: "profile", id: a }))
      .toMatchObject({ error: { code: "SAFETY_TARGET_NOT_FOUND" } });
    await request(`/safety/blocks/${receipt.id}`, a, 204, "DELETE");
  });

  it("rolls back the safety report if the receipt cannot commit", async () => {
    const [actor, target] = players;
    const key = randomUUID();
    const body = { target: { kind: "profile", id: target }, reason: "other", details: key };
    const failReceipt = `
      CREATE FUNCTION app.test_reject_report_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'test receipt commit failure';
      END;
      $$;
      CREATE CONSTRAINT TRIGGER test_reject_report_receipt AFTER UPDATE ON app.idempotency_keys
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
      WHEN (NEW.key = '${key}') EXECUTE FUNCTION app.test_reject_report_receipt()`;
    await setup.query(failReceipt);
    try {
      await request("/safety/reports", actor, 500, "POST", body, key);
      expect((await setup.query("SELECT id FROM app.reports WHERE reporter_id=$1 AND details=$2", [actor, key])).rowCount).toBe(0);
      expect((await setup.query("SELECT key FROM app.idempotency_keys WHERE user_id=$1 AND key=$2", [actor, key])).rowCount).toBe(0);
    } finally {
      await setup.query("DROP TRIGGER test_reject_report_receipt ON app.idempotency_keys; DROP FUNCTION app.test_reject_report_receipt()");
    }
    const report = await request("/safety/reports", actor, 201, "POST", body, key);
    expect(await request("/safety/reports", actor, 201, "POST", body, key)).toEqual(report);
    expect((await setup.query("SELECT id FROM app.reports WHERE reporter_id=$1 AND details=$2", [actor, key])).rows).toEqual([report]);
  });

  it("materializes a league week once and enforces its pairing window", async () => {
    const [a, b] = players;
    await setup.query("UPDATE app.seasons SET status='active' WHERE league_id=$1", [league]);
    expect(await PostgresCompeteStore.generateWeeklyPairings(service, division, 2)).toBe(1);
    expect(await PostgresCompeteStore.generateWeeklyPairings(service, division, 2)).toBe(0);
    const row = (await setup.query("SELECT m.id FROM app.matches m JOIN app.weekly_pairings p ON p.id=m.pairing_id WHERE p.division_id=$1", [division])).rows[0];
    await request(`/matches/${row.id}`, a, 200);
    await request(`/matches/${row.id}/score-reports`, a, 409, "POST", { sets });
    await request(`/matches/${row.id}/schedule`, b, 409, "POST", {
      startsAt: "2099-01-01T12:00:00Z", endsAt: "2099-01-01T13:00:00Z",
    });
    await request("/safety/blocks", a, 200, "POST", { kind: "profile", id: b });
    expect(await PostgresCompeteStore.generateWeeklyPairings(service, division, 3)).toBe(0);
  });

  it("excludes blocked candidates in Postgres Gauntlet assignments", async () => {
    const [a, b, c] = players;
    const endpoint = "/gauntlet/runs";
    await setup.query("UPDATE app.player_profiles SET home_city='Austin',home_state='TX' WHERE user_id=ANY($1::uuid[])", [players]);
    await setup.query("DELETE FROM app.partner_preferences WHERE player_id=ANY($1::uuid[])", [players]);
    const key = randomUUID();
    const otherKey = randomUUID();
    const first = await request(endpoint, a, 201, "POST", undefined, key);
    expect(first).toMatchObject({ status: "matching" });
    const second = await request(endpoint, b, 201, "POST", undefined, otherKey);
    expect(second).toMatchObject({ status: "matching" });
    const assigned = await request(endpoint, c, 201, "POST");
    expect(assigned).toMatchObject({ status: "in_progress", currentMatchId: expect.any(String) });
    const block = await request("/safety/blocks", c, 200, "POST", { kind: "match", id: assigned.currentMatchId });
    expect(await request(endpoint, a, 201, "POST", undefined, key)).toEqual(first);
    expect(await request(endpoint, b, 201, "POST", undefined, otherKey)).toEqual(second);
    await request(`/safety/blocks/${block.id}`, c, 204, "DELETE");
  });

  it("uses a division with capacity when the first equally suitable division is full", async () => {
    const [a, b, c] = players;
    const spare = "ffffffff-ffff-4fff-bfff-ffffffffffff";
    await setup.query(`UPDATE app.seasons SET status='enrolling'
      WHERE id=(SELECT season_id FROM app.divisions WHERE id=$1)`, [division]);
    await setup.query(`INSERT INTO app.divisions (id,season_id,name,format,level_min,level_max,capacity)
      SELECT $1,season_id,'Additional singles',format,level_min,level_max,capacity FROM app.divisions WHERE id=$2`, [spare, division]);
    expect(await request(`/leagues/${league}/enrollments`, c, 201, "POST")).toMatchObject({ divisionId: spare });
    const { rows } = await setup.query("SELECT player_id FROM app.enrollments WHERE division_id=$1", [division]);
    expect(rows.map((row) => row.player_id).sort()).toEqual([a, b].sort());
  });

  it("paginates blocks newest first even when block IDs sort in the opposite order", async () => {
    const [a, b, c] = players;
    const [older, newer] = [a, b].sort((x, y) => blockId(c, x).localeCompare(blockId(c, y)));
    await setup.query(`INSERT INTO app.blocks (blocker_id,blocked_id,created_at)
      VALUES ($1,$2,now()-interval '1 day'),($1,$3,now())`, [c, older, newer]);
    const endpoint = "/safety/blocks?limit=1";
    const first = await request(endpoint, c, 200);
    expect(first).toMatchObject({ items: [{ id: blockId(c, newer) }], nextCursor: expect.any(String) });
    expect(await request(`${endpoint}&cursor=${encodeURIComponent(first.nextCursor)}`, c, 200))
      .toMatchObject({ items: [{ id: blockId(c, older) }], nextCursor: null });
  });
});
