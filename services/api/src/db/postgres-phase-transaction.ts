import { AsyncLocalStorage } from "node:async_hooks";
import type { Pool, PoolClient } from "pg";

export const phaseUserTransaction = new AsyncLocalStorage<{ pool: Pool; actorId: string; client: PoolClient }>();

export async function phaseTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export function phaseAsUser<T>(pool: Pool, actorId: string, work: (client: PoolClient) => Promise<T>) {
  const active = phaseUserTransaction.getStore();
  if (active?.pool === pool && active.actorId === actorId) return work(active.client);
  return phaseTransaction(pool, async (client) => {
    await client.query("SELECT set_config('app.current_user_id', $1, true)", [actorId]);
    return work(client);
  });
}
