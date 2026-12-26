import type { AdapterAccount, AdapterSession, AdapterUser, VerificationToken } from "@auth/core/adapters";
import type { Pool, PoolClient } from "pg";
import { hashSessionToken } from "../auth/session.js";
import { accountRecord, adapterUser, EmailAlreadyExists, type AuthStore, type Registration, type Role, type SessionUpdate, type UserRecord, type UserUpdate } from "./types.js";

const userColumns = 'u.id, u.name, u.email, u.email_verified AS "emailVerified", u.image';
const accountColumns = `${userColumns}, u.is_minor AS "isMinor", u.created_at AS "createdAt", u.updated_at AS "updatedAt"`;
const sessionColumns = 'user_id AS "userId", expires';
type StoredSession = Pick<AdapterSession, "userId" | "expires">;

export class PostgresAuthStore implements AuthStore {
  constructor(private readonly authPool: Pool, private readonly appPool: Pool) {}

  private async transaction<T>(run: (client: PoolClient) => Promise<T>, pool = this.authPool): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await run(client);
      await client.query("COMMIT");
      client.release();
      return result;
    } catch (error) {
      client.release(true);
      throw error;
    }
  }

  async healthCheck() {
    await Promise.all([this.authPool.query("SELECT 1"), this.appPool.query("SELECT 1")]);
  }

  async register(input: Registration) {
    try {
      return await this.transaction(async (client) => {
        const { rows: [user] } = await client.query<Omit<UserRecord, "passwordHash">>(
          `INSERT INTO app.users AS u (email, name, password_hash, is_minor)
           VALUES ($1, $2, $3, $4) RETURNING ${accountColumns}`,
          [input.email, input.name, input.passwordHash, input.isMinor],
        );
        await client.query("INSERT INTO app.user_roles (user_id, role) VALUES ($1, $2)", [user.id, input.role]);
        return accountRecord(user, [input.role]);
      });
    } catch (error) {
      if (typeof error === "object" && error && "code" in error && error.code === "23505"
        && "constraint" in error && error.constraint === "idx_users_email_lower") throw new EmailAlreadyExists();
      throw error;
    }
  }

  async createUser(user: AdapterUser) {
    return this.transaction(async (client) => {
      const { rows } = await client.query<AdapterUser>(
        `INSERT INTO app.users AS u (id, name, email, email_verified, image)
         VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5) RETURNING ${userColumns}`,
        [user.id, user.name, user.email, user.emailVerified, user.image],
      );
      return rows[0];
    });
  }

  async getUser(id: string) {
    return this.transaction(async (client) => {
      const { rows } = await client.query<AdapterUser>(
        `SELECT ${userColumns} FROM app.users AS u WHERE u.id = $1`, [id],
      );
      return rows[0] ?? null;
    });
  }

  async updateUser(user: UserUpdate) {
    return this.transaction(async (client) => {
      const { rows: [row] } = await client.query<AdapterUser>(
        `UPDATE app.users AS u SET email = COALESCE($2, email),
         name = CASE WHEN $3 THEN $4 ELSE name END,
         email_verified = CASE WHEN $5 THEN $6 ELSE email_verified END,
         image = CASE WHEN $7 THEN $8 ELSE image END
         WHERE u.id = $1 RETURNING ${userColumns}`,
        [user.id, user.email, user.name !== undefined, user.name,
          user.emailVerified !== undefined, user.emailVerified, user.image !== undefined, user.image],
      );
      if (!row) throw new Error("User not found");
      return row;
    });
  }

  async getUserByEmail(email: string) {
    return this.transaction(async (client) => {
      const { rows } = await client.query<UserRecord>(
        `SELECT ${accountColumns}, u.password_hash AS "passwordHash" FROM app.users AS u WHERE lower(u.email) = lower($1)`, [email],
      );
      return rows[0] ?? null;
    });
  }

  async getUserByAccount(provider: string, accountId: string) {
    return this.transaction(async (client) => {
      const { rows } = await client.query<AdapterUser>(
        `SELECT ${userColumns} FROM app.users AS u JOIN app.accounts AS a ON a.user_id = u.id
         WHERE a.provider = $1 AND a.provider_account_id = $2`, [provider, accountId],
      );
      return rows[0] ?? null;
    });
  }

  async linkAccount(account: AdapterAccount) {
    await this.transaction(async (client) => {
      await client.query(
        `INSERT INTO app.accounts (user_id, type, provider, provider_account_id, refresh_token, access_token,
         expires_at, token_type, scope, id_token, session_state) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [account.userId, account.type, account.provider, account.providerAccountId, account.refresh_token,
          account.access_token, account.expires_at, account.token_type, account.scope, account.id_token, account.session_state],
      );
    });
  }

  async unlinkAccount(provider: string, accountId: string) {
    await this.transaction(async (client) => {
      await client.query("DELETE FROM app.accounts WHERE provider = $1 AND provider_account_id = $2", [provider, accountId]);
    });
  }

  async getAccount(userId: string) {
    return this.transaction(async (client) => {
      await client.query("SELECT set_config('app.current_user_id', $1, true)", [userId]);
      const { rows: [user] } = await client.query<Omit<UserRecord, "passwordHash"> & { roles: Role[] }>(
        `SELECT ${accountColumns},
           ARRAY(SELECT role FROM app.user_roles WHERE user_id = u.id ORDER BY role) AS roles
         FROM app.users AS u WHERE u.id = $1`, [userId],
      );
      return user ? accountRecord(user, user.roles) : null;
    }, this.appPool);
  }

  async createSession({ sessionToken, userId, expires }: AdapterSession) {
    return this.transaction(async (client) => {
      const { rows: [row] } = await client.query<StoredSession>(
        `INSERT INTO app.sessions (session_token, user_id, expires) VALUES ($1, $2, $3) RETURNING ${sessionColumns}`,
        [hashSessionToken(sessionToken), userId, expires],
      );
      return { ...row, sessionToken };
    });
  }

  async getSessionAndUser(sessionToken: string) {
    return this.transaction(async (client) => {
      const { rows: [row] } = await client.query<StoredSession & AdapterUser>(
        `SELECT ${sessionColumns}, ${userColumns} FROM app.sessions AS s
         JOIN app.users AS u ON u.id = s.user_id WHERE s.session_token = $1`, [hashSessionToken(sessionToken)],
      );
      if (!row) return null;
      const { userId, expires } = row;
      return { session: { sessionToken, userId, expires }, user: adapterUser(row) };
    });
  }

  async updateSession({ sessionToken, userId, expires }: SessionUpdate) {
    return this.transaction(async (client) => {
      const { rows: [row] } = await client.query<StoredSession>(
        `UPDATE app.sessions SET user_id = COALESCE($2, user_id), expires = COALESCE($3, expires)
         WHERE session_token = $1 RETURNING ${sessionColumns}`,
        [hashSessionToken(sessionToken), userId, expires],
      );
      return row ? { ...row, sessionToken } : null;
    });
  }

  async deleteSession(token: string) {
    await this.transaction(async (client) => {
      await client.query("DELETE FROM app.sessions WHERE session_token = $1", [hashSessionToken(token)]);
    });
  }

  async createVerificationToken(token: VerificationToken) {
    return this.transaction(async (client) => {
      const { rows } = await client.query<VerificationToken>(
        "INSERT INTO app.verification_tokens (identifier, token, expires) VALUES ($1, $2, $3) RETURNING identifier, token, expires",
        [token.identifier, token.token, token.expires],
      );
      return rows[0];
    });
  }

  async useVerificationToken({ identifier, token }: Pick<VerificationToken, "identifier" | "token">) {
    return this.transaction(async (client) => {
      const { rows } = await client.query<VerificationToken>(
        "DELETE FROM app.verification_tokens WHERE identifier = $1 AND token = $2 RETURNING identifier, token, expires",
        [identifier, token],
      );
      return rows[0] ?? null;
    });
  }
}
