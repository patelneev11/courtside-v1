import type { AdapterAccount, AdapterSession, AdapterUser, VerificationToken } from "@auth/core/adapters";
import type { Pool, PoolClient } from "pg";
import { adapterUser, EmailAlreadyExists, type AuthStore, type Registration, type Role, type SessionUpdate, type UserRecord, type UserUpdate } from "./types.js";

const userColumns = 'u.id, u.name, u.email, u.email_verified AS "emailVerified", u.image';
const sessionColumns = 'session_token AS "sessionToken", user_id AS "userId", expires';

export class PostgresAuthStore implements AuthStore {
  constructor(private readonly pool: Pool) {}

  private async transaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE courtside_auth");
      const result = await run(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  private async asUser(client: PoolClient, userId: string) {
    await client.query("SET LOCAL ROLE courtside_app");
    await client.query("SELECT set_config('app.current_user_id', $1, true)", [userId]);
  }

  async register(input: Registration) {
    try {
      return await this.transaction(async (client) => {
        const { rows: [user] } = await client.query<AdapterUser>(
          `INSERT INTO app.users AS u (email, name, password_hash) VALUES ($1, $2, $3) RETURNING ${userColumns}`,
          [input.email, input.name, input.passwordHash],
        );
        await client.query("INSERT INTO app.user_roles (user_id, role) VALUES ($1, $2)", [user.id, input.role]);
        const session = await this.insertSession(client, {
          sessionToken: input.sessionToken, userId: user.id, expires: input.expires,
        });
        await this.asUser(client, user.id);
        const insertProfile = input.role === "player"
          ? "INSERT INTO app.player_profiles (user_id, display_name) VALUES ($1, $2)"
          : "INSERT INTO app.coach_profiles (user_id, display_name) VALUES ($1, $2)";
        await client.query(insertProfile, [user.id, input.name]);
        return { user, session };
      });
    } catch (error) {
      if (typeof error === "object" && error && "code" in error && error.code === "23505"
        && "constraint" in error && error.constraint === "users_email_key") throw new EmailAlreadyExists();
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
        `SELECT ${userColumns}, u.password_hash AS "passwordHash" FROM app.users AS u WHERE u.email = $1`, [email],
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

  async getRoles(userId: string) {
    return this.transaction(async (client) => {
      await this.asUser(client, userId);
      const { rows } = await client.query<{ role: Role }>(
        "SELECT role FROM app.user_roles WHERE user_id = $1 ORDER BY role", [userId],
      );
      return rows.map(({ role }) => role);
    });
  }

  private async insertSession(client: PoolClient, session: AdapterSession) {
    const { rows } = await client.query<AdapterSession>(
      `INSERT INTO app.sessions (session_token, user_id, expires) VALUES ($1, $2, $3) RETURNING ${sessionColumns}`,
      [session.sessionToken, session.userId, session.expires],
    );
    return rows[0];
  }

  async createSession(session: AdapterSession) {
    return this.transaction((client) => this.insertSession(client, session));
  }

  async getSessionAndUser(token: string) {
    return this.transaction(async (client) => {
      const { rows: [row] } = await client.query<AdapterSession & AdapterUser>(
        `SELECT ${sessionColumns}, ${userColumns} FROM app.sessions AS s
         JOIN app.users AS u ON u.id = s.user_id WHERE s.session_token = $1`, [token],
      );
      if (!row) return null;
      const { sessionToken, userId, expires } = row;
      return { session: { sessionToken, userId, expires }, user: adapterUser(row) };
    });
  }

  async updateSession(session: SessionUpdate) {
    return this.transaction(async (client) => {
      const { rows } = await client.query<AdapterSession>(
        `UPDATE app.sessions SET user_id = COALESCE($2, user_id), expires = COALESCE($3, expires)
         WHERE session_token = $1 RETURNING ${sessionColumns}`,
        [session.sessionToken, session.userId, session.expires],
      );
      return rows[0] ?? null;
    });
  }

  async deleteSession(token: string) {
    await this.transaction(async (client) => {
      await client.query("DELETE FROM app.sessions WHERE session_token = $1", [token]);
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
