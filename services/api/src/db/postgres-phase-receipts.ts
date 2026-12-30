import { AsyncLocalStorage } from "node:async_hooks";
import type { Pool, PoolClient } from "pg";
import { ApiError } from "../schemas/auth.js";
import type { PhaseReceipts, Receipt, Reply } from "./activity-store.js";
import { phaseAsUser, phaseTransaction, phaseUserTransaction } from "./postgres-phase-transaction.js";
import { serviceTransaction } from "./service-transaction.js";

const parkCreationOperation = /^phase:POST:\/api\/v1\/public-courts\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/(?:check-ins|runs)$/;

export class PostgresPhaseReceipts implements PhaseReceipts {
  private readonly transaction = new AsyncLocalStorage<{ ownerId: string; operation: string; client: PoolClient; actorScoped: boolean }>();

  constructor(private readonly servicePool: Pool, private readonly appPool?: Pool) {}

  atomic<T>(ownerId: string, operation: string, scope: string, work: () => Promise<T>) {
    const appPool = parkCreationOperation.test(operation) ? this.appPool : undefined;
    const run = async (client: PoolClient) => {
      const { rows: [row] } = await client.query<{ locked: boolean }>(
        "SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS locked", [`phase-receipt:${scope}`],
      );
      if (!row.locked) throw new ApiError("IDEMPOTENCY_IN_PROGRESS");
      return this.transaction.run({ ownerId, operation, client, actorScoped: !!appPool },
        () => appPool
          ? phaseUserTransaction.run({ pool: appPool, actorId: ownerId, client }, work)
          : serviceTransaction.run({ pool: this.servicePool, client }, work));
    };
    return appPool ? phaseAsUser(appPool, ownerId, run) : phaseTransaction(this.servicePool, run);
  }

  async receipt(key: string) {
    const { client, ownerId, operation, actorScoped } = this.transaction.getStore()!;
    // atomic() holds this key's lock, so an uncompleted row here was abandoned by its writer.
    await client.query(
      `DELETE FROM app.idempotency_keys WHERE user_id = $1 AND operation = $2 AND key = $3
        AND (completed_at IS NULL OR ($4 AND completed_at <= statement_timestamp() - interval '24 hours'))`,
      [ownerId, operation, key, !actorScoped && operation !== "phase:PUT:/api/v1/ai-coach/consent"],
    );
    const { rows: [row] } = await client.query<{ request_fingerprint: string; response_body: Reply | null }>(
      `SELECT request_fingerprint, response_body FROM app.idempotency_keys
        WHERE user_id = $1 AND operation = $2 AND key = $3`, [ownerId, operation, key],
    );
    if (row) return { fingerprint: row.request_fingerprint, response: row.response_body ?? undefined, expiresAt: Infinity };
  }

  async saveReceipt(key: string, receipt: Receipt) {
    const { client, ownerId, operation } = this.transaction.getStore()!;
    if (!receipt.response) {
      await client.query(`INSERT INTO app.idempotency_keys (user_id, operation, key, request_fingerprint)
        VALUES ($1, $2, $3, $4)`, [ownerId, operation, key, receipt.fingerprint]);
    } else {
      await client.query(`UPDATE app.idempotency_keys
        SET completed_at = clock_timestamp(), response_status = $4, response_body = $5
        WHERE user_id = $1 AND operation = $2 AND key = $3`,
      [ownerId, operation, key, receipt.response.status, JSON.stringify(receipt.response)]);
    }
  }

  clearReceipt() {}
}
