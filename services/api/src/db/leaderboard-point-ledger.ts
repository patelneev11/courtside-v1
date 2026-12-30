import type { Pool, PoolClient } from "pg";

export const pointAwards = { session_logged: 5, match_played: 15, match_win: 25 } as const;

export async function hasPointLedger(db: Pool | PoolClient) {
  const { rows: [row] } = await db.query<{ supported: boolean }>(
    "SELECT to_regclass('app.leaderboard_point_ledger') IS NOT NULL AS supported",
  );
  return row.supported;
}
