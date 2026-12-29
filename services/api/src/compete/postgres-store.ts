import { algorithmVersion, roundRobin, standingDelta } from "@courtside/competition";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { hasPointLedger } from "../db/leaderboard-point-ledger.js";
import type { AccountRecord } from "../db/types.js";
import { ApiError } from "../schemas/auth.js";
import { SCORING_ALGORITHM_DOC } from "../scoring.js";
import {
  authorizeReplay, dispatch, eligible, pendingEnrollmentStatus, type Block, type CompeteTransaction, type Division,
  type Enrollment, type League, type Match, type Player, type Proposal, type RatedMatch, type Run,
  type RatingEntry, type SandboxEnrollmentPayments, type Score, type Standing,
} from "./domain.js";
import type { Action, CompeteStore, Result } from "./routes.js";

const matchColumns = `m.id, m.source, m.status, m.division_id "divisionId", m.player_a_id "playerAId", m.player_b_id "playerBId",
  m.scheduled_starts_at "scheduledStartsAt", m.scheduled_ends_at "scheduledEndsAt", m.court_booking_id "courtBookingId",
  m.winner_id "winnerId", m.confirmed_at "confirmedAt"`;
const matchBase = `SELECT ${matchColumns}, p.window_starts_at "windowStartsAt", p.window_ends_at "windowEndsAt"
  FROM app.matches m LEFT JOIN app.weekly_pairings p ON p.id = m.pairing_id LEFT JOIN app.divisions d ON d.id=m.division_id
  WHERE m.source IN ('league','gauntlet','playoff') AND m.player_a_id IS NOT NULL AND m.player_b_id IS NOT NULL
    AND m.partner_a_id IS NULL AND m.partner_b_id IS NULL
    AND (m.division_id IS NULL OR (d.format='singles' AND NOT d.is_junior))`;
const runColumns = `id, player_id "playerId", status, current_match_id "currentMatchId",
  completed_matches "completedMatches", created_at "createdAt", updated_at "updatedAt"`;
const enrollColumns = `e.id, e.division_id "divisionId", e.status`;
const contextOperation = (kind: string, id: string) => `block-context:${kind}:${id}`;
const namespace = "phase3:";
const runLocality = "phase3:gauntlet-locality";
const mutationLock = "hashtextextended('courtside-phase3-mutations', 0)";
const pilotAlgorithmVersion = "elo-v1";

export class PostgresCompeteStore implements CompeteStore {
  constructor(private readonly appPool: Pool, private readonly servicePool: Pool, private readonly payments?: SandboxEnrollmentPayments) {}

  static async generateWeeklyPairings(servicePool: Pool, divisionId: string, week: number, payments?: Pick<SandboxEnrollmentPayments, "state">) {
    if (!Number.isInteger(week) || week < 1 || week > 8) throw new ApiError("VALIDATION_ERROR");
    const client = await servicePool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SELECT pg_advisory_xact_lock(${mutationLock})`);
      const { rows: [window] } = await client.query<{ starts: Date; ends: Date; leagueId: string }>(`
        SELECT s.league_id "leagueId", (s.starts_on+($2::int-1)*7)::timestamp AT TIME ZONE 'UTC' starts,
          least(s.ends_on,s.starts_on+$2::int*7)::timestamp AT TIME ZONE 'UTC' ends
        FROM app.divisions d JOIN app.seasons s ON s.id=d.season_id
        WHERE d.id=$1 AND d.format='singles' AND NOT d.is_junior AND s.status='active'
          AND s.starts_on+($2::int-1)*7<s.ends_on`, [divisionId, week]);
      if (!window) throw new ApiError("DIVISION_NOT_FOUND");
      const { rows: pending } = await client.query<{ id: string; intentId: string }>(`
        SELECT e.id, r.response_body->>'paymentIntentId' "intentId" FROM app.enrollments e
        JOIN app.idempotency_keys r ON r.user_id=e.player_id AND r.response_body->'body'->>'id'=e.id::text
        WHERE e.division_id=$1 AND e.status='pending' AND r.operation=$2
          AND r.response_body->>'paymentIntentId' IS NOT NULL`, [divisionId, `${namespace}enroll:${window.leagueId}`]);
      for (const { id, intentId } of pending) {
        if (!payments) throw new ApiError("BOOKING_PROVIDER_UNAVAILABLE");
        const payment = await payments.state(intentId).catch(() => { throw new ApiError("BOOKING_PROVIDER_UNAVAILABLE"); });
        const status = pendingEnrollmentStatus(payment);
        if (status !== "pending") await client.query("UPDATE app.enrollments SET status=$2 WHERE id=$1 AND status='pending'", [id, status]);
      }
      const { rows: eligible } = await client.query<{ playerId: string; paired: boolean }>(`
        SELECT e.player_id "playerId", EXISTS (SELECT FROM app.weekly_pairings p WHERE p.division_id=e.division_id
           AND p.week_number=$2 AND e.player_id IN (p.player_a_id,p.player_b_id)) paired
        FROM app.enrollments e JOIN app.users u ON u.id=e.player_id
        WHERE e.division_id=$1 AND e.status='confirmed' AND NOT u.is_minor AND u.age_screened_at IS NOT NULL
          AND EXISTS (SELECT FROM app.user_roles r WHERE r.user_id=e.player_id AND r.role='player')`,
      [divisionId, week]);
      const alreadyPaired = new Set(eligible.filter((row) => row.paired).map((row) => row.playerId));
      let created = 0;
      for (const [a, b] of roundRobin(eligible.map((row) => row.playerId), week)) {
        if (alreadyPaired.has(a) || alreadyPaired.has(b)) continue;
        const { rowCount } = await client.query(`
          WITH pairing AS (
            INSERT INTO app.weekly_pairings (division_id,week_number,player_a_id,player_b_id,window_starts_at,window_ends_at)
            SELECT $1,$2,$3,$4,$5,$6 WHERE NOT EXISTS (SELECT FROM app.blocks
              WHERE (blocker_id=$3 AND blocked_id=$4) OR (blocker_id=$4 AND blocked_id=$3))
            RETURNING id
          ) INSERT INTO app.matches (source,division_id,pairing_id,player_a_id,player_b_id)
          SELECT 'league',$1,id,$3,$4 FROM pairing`, [divisionId, week, a, b, window.starts, window.ends]);
        created += rowCount ?? 0;
      }
      await client.query("COMMIT");
      client.release();
      return created;
    } catch (error) {
      client.release(true);
      throw error;
    }
  }

  async execute(account: AccountRecord, action: Action): Promise<Result> {
    const client = await this.appPool.connect();
    let service: PoolClient | undefined;
    try {
      await client.query(action.name === "history" ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" : "BEGIN");
      await client.query("SELECT set_config('app.current_user_id', $1, true)", [account.id]);
      const privileged = async () => {
        if (!service) {
          service = await this.servicePool.connect();
          await service.query("BEGIN");
        }
        return service;
      };
      const tx = this.transaction(client, privileged, account.id);
      const idempotency = action.idempotency;
      if (idempotency) {
        const { rows: [lock] } = await client.query<{ acquired: boolean }>(
          "SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) acquired",
          [JSON.stringify([namespace, account.id, idempotency.scope, idempotency.key])],
        );
        if (!lock.acquired) throw new ApiError("IDEMPOTENCY_IN_PROGRESS");
      }
      const mutates = !!idempotency || action.name === "enrollment";
      if (mutates) {
        await client.query(`SELECT pg_advisory_lock(${mutationLock})`);
      } else if (action.name !== "history") {
        await client.query(`SELECT pg_advisory_xact_lock_shared(${mutationLock})`);
      }
      await eligible(account, action, tx);
      let outcome: Result;
      if (idempotency) {
        const ledger = await privileged();
        const scope = namespace + idempotency.scope;
        const { rows: [existing] } = await ledger.query<{ fingerprint: string; outcome: (Result & { paymentIntentId?: string }) | null }>(`
          SELECT request_fingerprint fingerprint, response_body outcome FROM app.idempotency_keys
          WHERE user_id=$1 AND operation=$2 AND key=$3`, [account.id, scope, idempotency.key]);
        if (existing) {
          if (!existing.outcome) throw new ApiError("IDEMPOTENCY_IN_PROGRESS");
          outcome = await authorizeReplay(tx, account.id, action, existing.outcome);
          if (existing.fingerprint !== idempotency.fingerprint) throw new ApiError("IDEMPOTENCY_CONFLICT");
          if (action.name === "enroll") {
            const id = (outcome.body as { id: string }).id;
            const enrollment = await dispatch(tx, account.id, { ...action, name: "enrollment", ids: [...action.ids, id] },
              this.payments, existing.outcome.paymentIntentId);
            outcome = { ...outcome, body: enrollment.body };
          }
        } else {
          await ledger.query(`INSERT INTO app.idempotency_keys (user_id,operation,key,request_fingerprint)
            VALUES ($1,$2,$3,$4)`, [account.id, scope, idempotency.key, idempotency.fingerprint]);
          const dispatched = await dispatch(tx, account.id, action, this.payments);
          outcome = dispatched;
          const stored = action.name === "enroll" ? { ...dispatched, body: { id: (outcome.body as { id: string }).id } } : outcome;
          await ledger.query(`UPDATE app.idempotency_keys SET response_body=$4,response_status=$5,completed_at=clock_timestamp()
            WHERE user_id=$1 AND operation=$2 AND key=$3`, [account.id, scope, idempotency.key, stored, outcome.status]);
        }
      } else {
        let paymentIntentId: string | undefined;
        if (action.name === "enrollment" && this.payments) {
          const { rows: [receipt] } = await (await privileged()).query<{ paymentIntentId: string }>(`
            SELECT response_body->>'paymentIntentId' "paymentIntentId" FROM app.idempotency_keys
            WHERE user_id=$1 AND operation=$2 AND response_body->'body'->>'id'=$3 LIMIT 1`,
          [account.id, `${namespace}enroll:${action.ids[0]}`, action.ids[1]]);
          paymentIntentId = receipt?.paymentIntentId;
        }
        outcome = await dispatch(tx, account.id, action, this.payments, paymentIntentId);
      }
      await client.query("COMMIT");
      await service?.query("COMMIT");
      if (mutates) await client.query(`SELECT pg_advisory_unlock(${mutationLock})`);
      client.release();
      service?.release();
      return outcome;
    } catch (error) {
      client.release(true);
      service?.release(true);
      throw error;
    }
  }

  private transaction(client: PoolClient, privileged: () => Promise<PoolClient>, actorId: string): CompeteTransaction {
    const queries = (connection: () => Promise<PoolClient>) => {
      const list = async <T extends QueryResultRow>(sql: string, ...params: unknown[]) =>
        (await (await connection()).query<T>(sql, params)).rows;
      const one = async <T extends QueryResultRow>(sql: string, ...params: unknown[]): Promise<T | undefined> =>
        (await list<T>(sql, ...params))[0];
      const write = async (sql: string, ...params: unknown[]) => { await (await connection()).query(sql, params); };
      return { list, one, write };
    };
    const app = queries(async () => client);
    const { list, one, write } = queries(privileged);
    const stagedProposals = new Map<string, Proposal | null>();
    const changedReports = new Set<string>();
    const playerCache = new Map<string, Player | undefined>();
    return {
      player: async (id) => {
        if (!id) return;
        if (!playerCache.has(id)) {
          const row = await one<Player>(`SELECT u.id, (NOT u.is_minor AND u.age_screened_at IS NOT NULL) adult,
            'Player' "displayName",
            p.city, p.state, COALESCE((SELECT h.rating_before FROM app.rating_history h
              WHERE h.player_id=u.id AND h.algorithm_version IN ($2,$3)
              ORDER BY h.rated_matches,(h.algorithm_version=$2) DESC,h.id LIMIT 1),
              CASE WHEN pp.courtside_rating IN (1300,1400,1500,1600) AND pp.rating_confidence='provisional'
                THEN pp.courtside_rating END, 1500)::float8 seed
            FROM app.users u JOIN app.player_profiles pp ON pp.user_id=u.id
            LEFT JOIN app.partner_preferences p ON p.player_id=u.id AND p.is_active
            WHERE u.id=$1
              AND EXISTS (SELECT FROM app.user_roles WHERE user_id=u.id AND role='player')`, id, algorithmVersion, pilotAlgorithmVersion);
          if (row && id === actorId) {
            const profile = await app.one<{ displayName: string | null; city: string | null; state: string | null }>(
              `SELECT display_name "displayName", home_city city, home_state state
                FROM app.player_profiles WHERE user_id=$1`, id);
            row.displayName = profile?.displayName || row.displayName;
            row.city = row.city ?? profile?.city ?? undefined;
            row.state = row.state ?? profile?.state ?? undefined;
          }
          playerCache.set(id, row);
        }
        return playerCache.get(id);
      },
      blocked: async (a, b) => !!await one(`SELECT 1 FROM app.blocks
        WHERE (blocker_id=$1 AND blocked_id=$2) OR (blocker_id=$2 AND blocked_id=$1)`, a, b),
      canAccessProfile: async (actor, target, reporting) => {
        const coach = await app.one("SELECT user_id FROM app.coach_directory WHERE user_id=$1", target);
        const sharedMatch = `${matchBase}
          AND $1 IN (m.player_a_id,m.player_b_id) AND $2 IN (m.player_a_id,m.player_b_id) LIMIT 1`;
        const visible = coach ?? await app.one(sharedMatch, actor, target);
        if (!visible) {
          if (!reporting || !await app.one("SELECT 1 FROM app.blocks WHERE blocker_id=$1 AND blocked_id=$2", actor, target)
            || !await one(sharedMatch, actor, target)) return false;
        }
        return !!await one(`SELECT 1 FROM app.users u
          WHERE u.id=$2 AND NOT u.is_minor AND u.age_screened_at IS NOT NULL
          AND NOT EXISTS (SELECT FROM app.blocks WHERE (blocker_id=$2 AND blocked_id=$1)
            OR (NOT $3 AND blocker_id=$1 AND blocked_id=$2))`, actor, target, reporting);
      },
      leagues: () => app.list<League>(`SELECT DISTINCT ON (l.id) l.id,l.name,l.city,l.state,
        s.starts_on::timestamp AT TIME ZONE 'UTC' "startsAt",s.ends_on::timestamp AT TIME ZONE 'UTC' "endsAt",
        s.fee_cents "feeCents",s.currency FROM app.leagues l JOIN app.seasons s ON s.league_id=l.id
        WHERE l.is_public AND s.status NOT IN ('draft','cancelled')
        ORDER BY l.id,(s.status='enrolling') DESC,s.starts_on DESC,s.id`),
      divisions: (leagueId) => app.list<Division>(`SELECT d.id,d.name,d.capacity,
        d.level_min::float8 "levelMin",d.level_max::float8 "levelMax",d.format,d.is_junior junior,
        (s.status='enrolling') enrolling,s.fee_cents "feeCents",s.currency FROM app.divisions d JOIN app.seasons s ON s.id=d.season_id
        JOIN app.leagues l ON l.id=s.league_id
        WHERE l.id=$1 AND l.is_public AND s.status NOT IN ('draft','cancelled')`, leagueId),
      enrollments: (leagueId, playerId) => app.list<Enrollment>(`SELECT ${enrollColumns},s.fee_cents "feeCents",s.currency,
        (s.status IN ('completed','cancelled')) "seasonInactive" FROM app.enrollments e
        JOIN app.divisions d ON d.id=e.division_id JOIN app.seasons s ON s.id=d.season_id
        WHERE s.league_id=$1 AND e.player_id=$2`, leagueId, playerId),
      enrollmentCount: async (divisionId) => (await one<{ count: number }>(`SELECT count(*)::int count FROM app.enrollments
        WHERE division_id=$1 AND status IN ('pending','confirmed')`, divisionId))?.count ?? 0,
      enroll: (divisionId, playerId, status, id) => one<Enrollment>(`
        INSERT INTO app.enrollments AS e (id,division_id,player_id,status) VALUES ($4,$1,$2,$3)
        ON CONFLICT DO NOTHING RETURNING ${enrollColumns}`, divisionId, playerId, status, id),
      updateEnrollment: (id, playerId, status) => write(`UPDATE app.enrollments SET status=$3
        WHERE id=$1 AND player_id=$2 AND status='pending'`, id, playerId, status),
      standings: (divisionId) => app.list<Standing>(`SELECT player_id "playerId",wins,losses,forfeits,points,
        sets_won "setsWon",sets_lost "setsLost",games_won "gamesWon",games_lost "gamesLost"
        FROM app.standings WHERE division_id=$1`, divisionId),
      addStanding: async (divisionId, playerId, sets, playerA, won) => {
        const { wins, losses, points, setsWon, setsLost, gamesWon, gamesLost } = standingDelta(sets, playerA, won);
        await write(`INSERT INTO app.standings AS s (division_id,player_id,wins,losses,points,sets_won,sets_lost,games_won,games_lost)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (division_id,player_id) DO UPDATE SET
          wins=s.wins+EXCLUDED.wins, losses=s.losses+EXCLUDED.losses, points=s.points+EXCLUDED.points,
          sets_won=s.sets_won+EXCLUDED.sets_won, sets_lost=s.sets_lost+EXCLUDED.sets_lost,
          games_won=s.games_won+EXCLUDED.games_won,games_lost=s.games_lost+EXCLUDED.games_lost`,
        divisionId, playerId, wins, losses, points, setsWon, setsLost, gamesWon, gamesLost);
      },
      matches: (playerId) => app.list<Match>(`${matchBase} AND $1 IN (m.player_a_id,m.player_b_id)`, playerId),
      match: (id, reporting) => (reporting ? one : app.one)<Match>(
        `${matchBase} AND m.id=$1 AND $2 IN (m.player_a_id,m.player_b_id)`, id, actorId),
      createMatch: (a, b) => one<Match>(`INSERT INTO app.matches AS m (source,player_a_id,player_b_id)
        SELECT 'gauntlet',$1,$2 WHERE NOT EXISTS (SELECT FROM app.blocks
          WHERE (blocker_id=$1 AND blocked_id=$2) OR (blocker_id=$2 AND blocked_id=$1))
        RETURNING ${matchColumns}, NULL "windowStartsAt", NULL "windowEndsAt"`, a, b),
      updateMatch: async (row) => {
        await write(`UPDATE app.matches SET status=$2,scheduled_starts_at=$3,scheduled_ends_at=$4,court_booking_id=$5,
          winner_id=$6,confirmed_at=$7 WHERE id=$1 AND $8 IN (player_a_id,player_b_id)`,
        row.id, row.status, row.scheduledStartsAt, row.scheduledEndsAt, row.courtBookingId, row.winnerId, row.confirmedAt, actorId);
        if (row.status !== "confirmed" || !await hasPointLedger(await privileged())) return;
        await write(`INSERT INTO app.leaderboard_point_ledger (player_id, source_type, source_id, points, club_id, city, state, occurred_at)
          SELECT p.player_id, award.kind, m.id, award.points, c.id, c.city, c.state, m.confirmed_at
          FROM app.matches m CROSS JOIN LATERAL (VALUES (m.player_a_id, m.player_a_id), (m.partner_a_id, m.player_a_id),
            (m.player_b_id, m.player_b_id), (m.partner_b_id, m.player_b_id)) p(player_id, captain)
          CROSS JOIN (VALUES ('match_played', $2::int), ('match_win', $3::int)) award(kind, points)
          LEFT JOIN app.court_bookings b ON b.id = m.court_booking_id AND b.status = 'confirmed'
          LEFT JOIN app.clubs c ON c.id = b.club_id
          WHERE m.id = $1 AND m.status = 'confirmed' AND p.player_id IS NOT NULL
            AND (award.kind = 'match_played' OR m.winner_id = p.captain)
          ON CONFLICT (player_id, source_type, source_id) DO NOTHING`, row.id,
        SCORING_ALGORITHM_DOC.pointLedger.match_played, SCORING_ALGORITHM_DOC.pointLedger.match_win);
      },
      proposal: async (matchId, forAcceptance) => {
        if (stagedProposals.has(matchId)) return stagedProposals.get(matchId)!;
        const row = await app.one<Omit<Proposal, "startsAt" | "endsAt"> & { startsAt: Date; endsAt: Date }>(`
          SELECT id,proposed_by "proposedByUserId",starts_at "startsAt",ends_at "endsAt"
          FROM app.match_schedule_proposals WHERE match_id=$1 AND status='pending' LIMIT 1`, matchId);
        if (!row) return null;
        const booking = forAcceptance ? await one<{ bookingId?: string }>(
          'SELECT booking_id "bookingId" FROM app.match_schedule_proposals WHERE id=$1 AND match_id=$2', row.id, matchId) : undefined;
        return { ...row, ...booking, startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString() };
      },
      propose: async (matchId, actor, { startsAt, endsAt, bookingId }) => {
        const result = await app.one<{ id: string }>(
          `INSERT INTO app.match_schedule_proposals (match_id,proposed_by,starts_at,ends_at,booking_id)
          VALUES ($1,$2,$3,$4,$5) RETURNING id`, matchId, actor, startsAt, endsAt, bookingId);
        stagedProposals.set(matchId, { id: result!.id, proposedByUserId: actor, startsAt, endsAt, bookingId });
      },
      acceptProposal: async (matchId, proposalId) => {
        await app.write(`UPDATE app.match_schedule_proposals SET status='accepted'
          WHERE match_id=$1 AND id=$2 AND status='pending' AND proposed_by<>$3`, matchId, proposalId, actorId);
        stagedProposals.set(matchId, null);
      },
      reports: async (matchId) => {
        const rows = await (changedReports.has(matchId) ? list : app.list)<Score & { responder: string | null; respondedAt: Date | null; status: string }>(`
          SELECT reported_by "reportedByUserId",created_at "reportedAt",sets,confirm_by "confirmBy",
            responded_by responder, responded_at "respondedAt", status
          FROM app.match_score_confirmations WHERE match_id=$1 AND status<>'superseded' AND reported_by IS NOT NULL
          ORDER BY created_at,id LIMIT 2`, matchId);
        if (rows.length === 1 && rows[0].status === "confirmed" && rows[0].responder && rows[0].respondedAt) {
          const { responder, respondedAt, sets, confirmBy } = rows[0];
          return [rows[0], { reportedByUserId: responder, reportedAt: respondedAt, sets, confirmBy }];
        }
        return rows;
      },
      reportScore: async (matchId, actor, winner, sets, status) => {
        await write("UPDATE app.match_schedule_proposals SET status='replaced',resolved_at=clock_timestamp() WHERE match_id=$1 AND status='pending'", matchId);
        stagedProposals.set(matchId, null);
        changedReports.add(matchId);
        if (status !== "pending") await write(`UPDATE app.match_score_confirmations
          SET status=$2,responded_by=$3,responded_at=clock_timestamp() WHERE match_id=$1 AND status='pending'`, matchId, status, actor);
        if (status === "pending") {
          const pending = await one(`INSERT INTO app.match_score_confirmations (match_id,reported_by,sets,winner_id)
            SELECT m.id,$2,$3,$4 FROM app.matches m
            WHERE m.id=$1 AND $2 IN (m.player_a_id,m.player_b_id) AND $4 IN (m.player_a_id,m.player_b_id)
              AND m.status IN ('unscheduled','scheduled','awaiting_confirmation')
              AND NOT EXISTS (SELECT FROM app.blocks
                WHERE (blocker_id=m.player_a_id AND blocked_id=m.player_b_id)
                   OR (blocker_id=m.player_b_id AND blocked_id=m.player_a_id))
            RETURNING id`, matchId, actor, JSON.stringify(sets), winner);
          if (!pending) throw new ApiError("MATCH_STATE_CONFLICT");
        } else if (status === "disputed") {
          await write(`INSERT INTO app.match_score_confirmations (match_id,reported_by,sets,winner_id,status)
            VALUES ($1,$2,$3,$4,$5)`, matchId, actor, JSON.stringify(sets), winner, status);
        }
      },
      bookingMatches: async (id, ownerId, starts, ends) => !!await one(`SELECT 1 FROM app.court_bookings
        WHERE id=$1 AND player_id=$2 AND status='confirmed' AND starts_at<=$3 AND ends_at>=$4 FOR SHARE`, id, ownerId, starts, ends),
      runs: (playerId) => {
        if (playerId === actorId) return app.list<Run>(`SELECT ${runColumns} FROM app.gauntlet_runs WHERE player_id=$1`, playerId);
        if (playerId) return list<Run>(`SELECT ${runColumns} FROM app.gauntlet_runs WHERE player_id=$1`, playerId);
        return list<Run>(`SELECT r.*, k.response_body->>'city' city, k.response_body->>'state' state FROM
          (SELECT ${runColumns} FROM app.gauntlet_runs WHERE status='matching') r
          LEFT JOIN app.idempotency_keys k ON k.user_id=r."playerId" AND k.operation=$1 AND k.key=r.id::text`, runLocality);
      },
      startRun: async (playerId, locality) => {
        const run = (await one<Run>(`INSERT INTO app.gauntlet_runs (player_id) VALUES ($1) RETURNING ${runColumns}`, playerId))!;
        if (locality?.city && locality.state) {
          await write(`INSERT INTO app.idempotency_keys (user_id,operation,key,request_fingerprint) VALUES ($1,$2,$3,$3)`,
            playerId, runLocality, run.id);
          await write(`UPDATE app.idempotency_keys SET response_body=$4,response_status=201,completed_at=clock_timestamp()
            WHERE user_id=$1 AND operation=$2 AND key=$3`, playerId, runLocality, run.id, locality);
        }
        return run;
      },
      updateRun: async (run) => {
        const updated = await one<{ updatedAt: Date }>(`UPDATE app.gauntlet_runs SET status=$2,current_match_id=$3,completed_matches=$4
          WHERE id=$1 RETURNING updated_at "updatedAt"`, run.id, run.status, run.currentMatchId, run.completedMatches);
        if (updated) run.updatedAt = updated.updatedAt;
      },
      ratingMatches: () => list<RatedMatch>(`SELECT m.id,m.player_a_id a,m.player_b_id b,m.winner_id winner,m.confirmed_at at
        FROM app.matches m LEFT JOIN app.divisions d ON d.id=m.division_id WHERE m.status='confirmed' AND m.source IN ('league','gauntlet','playoff')
          AND m.partner_a_id IS NULL AND m.partner_b_id IS NULL AND m.player_a_id IS NOT NULL AND m.player_b_id IS NOT NULL
          AND (d.id IS NULL OR (d.format='singles' AND NOT d.is_junior))
        ORDER BY m.confirmed_at,m.id`),
      confirmationTime: async () => (await one<{ at: Date }>(`SELECT greatest(clock_timestamp(), max(confirmed_at) + interval '1 millisecond') at
        FROM app.matches WHERE status='confirmed'`))!.at,
      persistRating: async (playerId, item) => {
        await write(`INSERT INTO app.rating_history
          (player_id,match_id,algorithm_version,rating_before,rating_after,rated_matches,confidence,applied_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (player_id,match_id,algorithm_version) DO UPDATE SET
            rating_before=EXCLUDED.rating_before,rating_after=EXCLUDED.rating_after,rated_matches=EXCLUDED.rated_matches,
            confidence=EXCLUDED.confidence,applied_at=EXCLUDED.applied_at
          WHERE (rating_history.rating_before,rating_history.rating_after,rating_history.rated_matches,
                 rating_history.confidence,rating_history.applied_at)
            IS DISTINCT FROM (EXCLUDED.rating_before,EXCLUDED.rating_after,EXCLUDED.rated_matches,
                              EXCLUDED.confidence,EXCLUDED.applied_at)`,
        playerId, item.matchId, item.algorithmVersion, item.ratingBefore, item.ratingAfter, item.ratedMatches, item.confidence, item.appliedAt);
      },
      persistCurrentRating: async (playerId, item) => {
        await write(`UPDATE app.player_profiles SET courtside_rating=$2,rating_confidence=$3 WHERE user_id=$1
          AND (courtside_rating,rating_confidence) IS DISTINCT FROM ($2::double precision,$3::text)`,
          playerId, item.ratingAfter, item.confidence);
      },
      ratingHistory: async (playerId, page) => {
        const profile = await app.one<{ courtsideRating: number; ratingConfidence: RatingEntry["confidence"] }>(`
          SELECT courtside_rating::float8 "courtsideRating",rating_confidence "ratingConfidence"
          FROM app.player_profiles WHERE user_id=$1`, playerId);
        const entries = await app.list<RatingEntry>(`
          SELECT match_id "matchId",applied_at "appliedAt",algorithm_version "algorithmVersion",
            rating_before::float8 "ratingBefore",rating_after::float8 "ratingAfter",rated_matches "ratedMatches",confidence
          FROM (
            SELECT DISTINCT ON (match_id) id,match_id,applied_at,algorithm_version,rating_before,rating_after,rated_matches,confidence
            FROM app.rating_history WHERE player_id=$1 AND algorithm_version IN ($2,$3)
            ORDER BY match_id,(algorithm_version=$2) DESC,applied_at DESC,id DESC
          ) history ORDER BY applied_at DESC,id DESC LIMIT $4 OFFSET $5`,
        playerId, algorithmVersion, pilotAlgorithmVersion, page.limit + 1, page.offset);
        return {
          ...(profile ?? { courtsideRating: 1500, ratingConfidence: "provisional" }),
          items: entries.slice(0, page.limit),
          nextCursor: entries.length > page.limit ? page.cursor(page.offset + page.limit) : null,
        };
      },
      blocks: (actor) => app.list<Block>(`SELECT blocked_id "blockedId",created_at "createdAt" FROM app.blocks WHERE blocker_id=$1`, actor),
      addBlock: async (actor, target, context) => {
        await app.write("INSERT INTO app.blocks (blocker_id,blocked_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", actor, target);
        const operation = contextOperation(context.kind, context.id);
        const key = (await app.one<{ generation: string }>("SELECT created_at::text generation FROM app.blocks WHERE blocker_id=$1 AND blocked_id=$2", actor, target))!.generation;
        await write(`INSERT INTO app.idempotency_keys (user_id,operation,key,request_fingerprint) VALUES ($1,$2,$3,$4)
          ON CONFLICT DO NOTHING`, actor, operation, key, target);
        await write(`UPDATE app.idempotency_keys SET response_status=200,response_body='{}',completed_at=clock_timestamp()
          WHERE user_id=$1 AND operation=$2 AND key=$3 AND completed_at IS NULL`, actor, operation, key);
      },
      blockContext: async (actor, { kind, id }) => (await one<{ target: string }>(`
        SELECT b.blocked_id target FROM app.idempotency_keys k JOIN app.blocks b
          ON b.blocker_id=k.user_id AND b.blocked_id::text=k.request_fingerprint
        WHERE k.user_id=$1 AND k.operation=$2 AND k.completed_at>=b.created_at`, actor, contextOperation(kind, id)))?.target,
      removeBlock: (actor, target) => app.write("DELETE FROM app.blocks WHERE blocker_id=$1 AND blocked_id=$2", actor, target),
      feedTarget: async (actor, target, reporting) => {
        const comment = target.kind === "feed_comment";
        if (!reporting) {
          const table = comment ? "feed_comments" : "feed_posts";
          return (await app.one<{ author: string }>(`SELECT author_id author FROM app.${table} WHERE id=$1`, target.id))?.author;
        }
        const from = comment ? "app.feed_comments c JOIN app.feed_posts p ON p.id=c.post_id" : "app.feed_posts p";
        const subject = comment ? "c" : "p";
        const row = await one<{ author: string }>(`SELECT ${subject}.author_id author FROM ${from}
          WHERE ${subject}.id=$1 AND NOT ${subject}.is_hidden AND NOT p.is_hidden
          AND EXISTS (SELECT FROM app.users u WHERE u.id=${subject}.author_id AND NOT u.is_minor AND u.age_screened_at IS NOT NULL)
          AND EXISTS (SELECT FROM app.users u WHERE u.id=p.author_id AND NOT u.is_minor AND u.age_screened_at IS NOT NULL)
          AND NOT EXISTS (SELECT FROM app.blocks b
            WHERE (b.blocker_id IN (${subject}.author_id,p.author_id) AND b.blocked_id=$2)
                OR (NOT $3 AND b.blocker_id=$2 AND b.blocked_id IN (${subject}.author_id,p.author_id)))
          AND (p.author_id=$2 OR p.visibility='public'
            OR (p.visibility='followers' AND EXISTS (SELECT FROM app.follows f WHERE f.follower_id=$2 AND f.followee_id=p.author_id))
            OR (p.visibility='club' AND EXISTS (SELECT FROM app.club_memberships m
              WHERE m.club_id=p.club_id AND m.user_id=$2 AND m.status='active')))`, target.id, actor, reporting);
        return row?.author;
      },
      safetyReport: async (actor, target, reason, details) => (await one<{ id: string }>(`
        INSERT INTO app.reports (reporter_id,target_type,target_id,reason,details) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      actor, target.type, target.id, reason, details))!.id,
    };
  }
}
