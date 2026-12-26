import { AsyncLocalStorage } from "node:async_hooks";
import type { Pool, PoolClient } from "pg";

export const serviceTransaction = new AsyncLocalStorage<{ pool: Pool; client: PoolClient }>();

export function serviceConnection(pool: Pool) {
  const active = serviceTransaction.getStore();
  return active?.pool === pool ? active.client : pool;
}
