import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiServer } from "../../src/app.js";
import { blockId, type EnrollmentPayment } from "../../src/compete/domain.js";
import { applyElo } from "../../src/compete/elo.js";
import { PostgresCompeteStore } from "../../src/compete/postgres-store.js";
import { PostgresAuthStore } from "../../src/db/postgres-store.js";

const {
  TEST_COMPETE_DATABASE_URL, TEST_COMPETE_SETUP_DATABASE_URL,
  TEST_AUTH_DATABASE_URL, TEST_APP_DATABASE_URL, TEST_SERVICE_DATABASE_URL,
} = process.env;
const sets = [{ playerAGames: 6, playerBGames: 4 }, { playerAGames: 6, playerBGames: 3 }];

const configured = TEST_COMPETE_DATABASE_URL && TEST_COMPETE_SETUP_DATABASE_URL
  && TEST_AUTH_DATABASE_URL && TEST_APP_DATABASE_URL && TEST_SERVICE_DATABASE_URL;
describe.skipIf(!configured)("Postgres Phase 3 with migrations 0001–0003", () => {
  const setup = new Pool({ connectionString: TEST_COMPETE_SETUP_DATABASE_URL, connectionTimeoutMillis: 2000 });
  const pool = new Pool({ connectionString: TEST_COMPETE_DATABASE_URL, connectionTimeoutMillis: 2000 });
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
      const state: EnrollmentPayment = { paymentState: "requires_action", paymentAction: { clientSecret: "sandbox-fixture" }, failureReason: null, retryable: false };
      paid.set(id, state);
      return state;
    },
    async state(id: string) { return paid.get(id)!; },
  };
  const server = createApiServer({
    store, compete: new PostgresCompeteStore(pool, sandbox), origin: "https://courtside.test", authSecret: randomUUID(),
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
    await Promise.all([setup.end(), pool.end(), app.end(), auth.end(), service.end()]);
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

  it("uses transaction-local roles for projections and atomic enrollment, schedule, score, Elo and standings", async () => {
    const [a, b, c] = players;
    await expect(pool.query("SELECT id FROM app.matches")).rejects.toMatchObject({ code: "42501" });
    await expect(app.query("SELECT id FROM app.matches")).resolves.toMatchObject({ rowCount: 0 });
    expect(await request("/leagues", a, 200)).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ id: league })]) });
    expect(await request(`/leagues/${league}/divisions`, a, 200)).toMatchObject({ items: [{ id: division, name: "Singles" }] });
    const enrollment = await request(`/leagues/${league}/enrollments`, a, 201, "POST");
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
    const outcomes = await Promise.all([request(score, a, 200, "POST", { sets }), request(score, b, 200, "POST", { sets })]);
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
    expect(info.body).toEqual({ id: item.id });
    paid.set(item.id, { paymentState: "succeeded", paymentAction: null, failureReason: null, retryable: false });
    expect(await request(`${endpoint}/${item.id}`, a, 200)).toMatchObject({ status: "confirmed", paymentState: "succeeded" });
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
    expect(await request(endpoint, b, 201, "POST")).toMatchObject({ divisionId: paidDivision });
    expect(await request(endpoint, b, 409, "POST")).toMatchObject({ error: { code: "LEAGUE_ENROLLMENT_CONFLICT" } });
    expect(await request(`${endpoint}/${oldEnrollment.id}`, b, 200)).toMatchObject({ divisionId: oldDivision, status: "confirmed" });
  });

  it("records stable block context across keys and allows confidential reports without opening hidden reads", async () => {
    const [a, b, c] = players;
    const type = { kind: "feed_post", id: feedPost };
    const receipt = await request("/safety/blocks", a, 200, "POST", type);
    expect(await request("/safety/blocks", a, 200, "POST", type)).toEqual(receipt);
    expect(await request("/safety/blocks", a, 200)).toMatchObject({ items: [receipt] });
    expect(await request(`/matches/${match}`, b, 404)).toMatchObject({ error: { code: "MATCH_NOT_FOUND" } });
    await request("/safety/reports", a, 201, "POST", { target: { kind: "feed_comment", id: feedComment }, reason: "other" });
    await request("/safety/reports", b, 201, "POST", { target: { kind: "match", id: match }, reason: "other" });
    await request("/safety/reports", c, 404, "POST", { target: { kind: "match", id: match }, reason: "other" });
    await request(`/safety/blocks/${receipt.id}`, a, 204, "DELETE");
    expect(await request("/safety/blocks", a, 200, "POST", type)).toEqual(receipt);
    expect(await request("/safety/blocks", a, 200, "POST", type)).toEqual(receipt);
  });

  it("materializes a league week once and enforces its pairing window", async () => {
    const [a, b] = players;
    const receipts = await request("/safety/blocks", a, 200);
    await request(`/safety/blocks/${receipts.items[0].id}`, a, 204, "DELETE");
    await setup.query("UPDATE app.seasons SET status='active' WHERE league_id=$1", [league]);
    const pairing = new PostgresCompeteStore(pool);
    expect(await pairing.generateWeeklyPairings(division, 2)).toBe(1);
    expect(await pairing.generateWeeklyPairings(division, 2)).toBe(0);
    const row = (await setup.query("SELECT m.id FROM app.matches m JOIN app.weekly_pairings p ON p.id=m.pairing_id WHERE p.division_id=$1", [division])).rows[0];
    await request(`/matches/${row.id}`, a, 200);
    await request(`/matches/${row.id}/schedule`, b, 409, "POST", {
      startsAt: "2099-01-01T12:00:00Z", endsAt: "2099-01-01T13:00:00Z",
    });
    await request("/safety/blocks", a, 200, "POST", { kind: "profile", id: b });
    expect(await pairing.generateWeeklyPairings(division, 3)).toBe(0);
  });

  it("excludes blocked candidates in Postgres Gauntlet assignments", async () => {
    const [a, b, c] = players;
    const endpoint = "/gauntlet/runs";
    const first = await request(endpoint, a, 201, "POST");
    expect(first).toMatchObject({ status: "matching" });
    expect(await request(endpoint, b, 201, "POST")).toMatchObject({ status: "matching" });
    expect(await request(endpoint, c, 201, "POST")).toMatchObject({ status: "in_progress", currentMatchId: expect.any(String) });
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
