import type { AdapterAccount, AdapterSession, AdapterUser, VerificationToken } from "@auth/core/adapters";
import type { Pool, PoolClient } from "pg";
import { hashSessionToken } from "../auth/session.js";
import type { AccountUpdate, CoachProfile, PlayerProfile, PublicCoachProfile } from "../client/generated.js";
import { ApiError } from "../schemas/auth.js";
import { initialRating, type CoachProfileFields, type PlayerProfileFields } from "../schemas/profile.js";
import { serviceConnection } from "./service-transaction.js";
import {
  accountRecord, adapterUser, EmailAlreadyExists, entitlements,
  type AccountRecord, type AuthStore, type CoachSearch, type OpeningSearch, type Registration, type SessionUpdate,
  type UserRecord, type UserUpdate,
} from "./types.js";

const userColumns = 'u.id, u.name, u.email, u.email_verified AS "emailVerified", u.image';
const appAccountColumns = `${userColumns}, u.is_minor AS "isMinor",
  u.created_at AS "createdAt", u.updated_at AS "updatedAt"`;
const accountColumns = `${appAccountColumns}, u.age_screened_at AS "ageScreenedAt"`;
const timestamps = 'created_at AS "createdAt", updated_at AS "updatedAt"';
const publicCoachColumns = `user_id AS "userId", display_name AS "displayName", bio, certifications,
  playing_background AS "playingBackground", hourly_rate_cents AS "hourlyRateCents",
  home_city AS "homeCity", home_state AS "homeState"`;
const coachColumns = `${publicCoachColumns}, is_public AS "isPublic", subscription_tier AS "subscriptionTier", ${timestamps}`;
const playerColumns = `user_id AS "userId", display_name AS "displayName",
  self_reported_utr::double precision AS "selfReportedUtr", self_reported_ntrp::double precision AS "selfReportedNtrp",
  dominant_hand AS "dominantHand", backhand_style AS "backhandStyle", preferred_surface AS "preferredSurface",
  home_city AS "homeCity", home_state AS "homeState", home_zip AS "homeZip", home_radius_miles AS "homeRadiusMiles",
  courtside_rating::double precision AS "courtsideRating", rating_confidence AS "ratingConfidence",
  subscription_tier AS "subscriptionTier", ${timestamps}`;
const sessionColumns = 'user_id AS "userId", expires';
const googleSessionPrefix = "courtside:google:session:";
const googleSessionIdentifier = (subject: string) => googleSessionPrefix + hashSessionToken(subject);
type StoredSession = Pick<AdapterSession, "userId" | "expires">;
type ProfileRow<T> = Omit<T, "createdAt" | "updatedAt"> & { createdAt: Date; updatedAt: Date };

function serializeProfile<T extends { createdAt: Date; updatedAt: Date }>(row: T) {
  return { ...row, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() };
}

export class PostgresAuthStore implements AuthStore {
  private nextGoogleCleanup = 0;
  constructor(
    private readonly authPool: Pool,
    private readonly appPool: Pool,
    private readonly servicePool: Pool,
    private readonly googleOAuthSandbox = false,
  ) {
    if (!servicePool) throw new Error("A PostgreSQL service pool (SERVICE_DATABASE_URL) is required.");
  }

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
    await Promise.all([
      this.authPool.query("SELECT 1"), this.appPool.query("SELECT 1"),
      this.servicePool.query("SELECT age_screened_at FROM app.users LIMIT 0"),
    ]);
  }

  private async googleSchema(client: PoolClient) {
    const { rows: [schema] } = await client.query<{ terms: boolean; provenance: boolean }>(
      `SELECT (SELECT count(*) = 2 FROM pg_attribute WHERE attrelid = 'app.users'::regclass
               AND attname IN ('terms_version', 'accepted_terms_at') AND NOT attisdropped) AS terms,
              EXISTS (
                SELECT 1 FROM pg_constraint c
                JOIN pg_attribute session_account ON session_account.attrelid = c.conrelid
                  AND session_account.attname = 'oauth_account_id' AND NOT session_account.attisdropped
                JOIN pg_attribute session_owner ON session_owner.attrelid = c.conrelid
                  AND session_owner.attname = 'user_id' AND NOT session_owner.attisdropped
                JOIN pg_attribute account_id ON account_id.attrelid = c.confrelid
                  AND account_id.attname = 'id' AND NOT account_id.attisdropped
                JOIN pg_attribute account_user ON account_user.attrelid = c.confrelid
                  AND account_user.attname = 'user_id' AND NOT account_user.attisdropped
                WHERE c.conrelid = 'app.sessions'::regclass AND c.confrelid = 'app.accounts'::regclass
                  AND c.contype = 'f' AND c.convalidated AND c.confdeltype = 'c'
                  AND c.conkey = ARRAY[session_account.attnum, session_owner.attnum]
                  AND c.confkey = ARRAY[account_id.attnum, account_user.attnum]
              ) AS provenance`,
    );
    return schema;
  }

  async register(input: Registration) {
    try {
      return await this.transaction(async (client) => {
        if (input.google && !await this.recordGoogleUse(
          client, "courtside:google:used-registration", input.google.pendingHash, input.google.expiresAt,
        )) throw new ApiError("PENDING_TOKEN_INVALID");
        const { terms } = input;
        if (input.google && !terms) throw new ApiError("SERVICE_UNAVAILABLE");
        if (terms) {
          const schema = await this.googleSchema(client);
          if (!schema.terms || (input.google && !this.googleOAuthSandbox && !schema.provenance)) {
            throw new ApiError("SERVICE_UNAVAILABLE");
          }
        }
        const { rows: [user] } = await client.query<Omit<UserRecord, "passwordHash">>(
          `INSERT INTO app.users AS u (email, name, password_hash, is_minor, age_screened_at, email_verified, image
             ${terms ? ", terms_version, accepted_terms_at" : ""})
           VALUES ($1, $2, $3, $4, CASE WHEN $5 THEN now() ELSE $6 END, $7, $8${terms ? ", $9, $10" : ""})
           RETURNING ${accountColumns}`,
          [input.email, input.name, input.passwordHash, input.isMinor, input.ageScreenedAt === undefined,
            input.ageScreenedAt, input.emailVerified ?? null, input.image ?? null,
            ...(terms ? [terms.version, terms.acceptedAt] : [])],
        );
        await client.query("INSERT INTO app.user_roles (user_id, role) VALUES ($1, $2)", [user.id, input.role]);
        if (input.google) {
          const inserted = await client.query(
            `INSERT INTO app.accounts (user_id, type, provider, provider_account_id) VALUES ($1, 'oauth', 'google', $2)
             ON CONFLICT (provider, provider_account_id) DO NOTHING`, [user.id, input.google.subject],
          );
          if (!inserted.rowCount) throw new EmailAlreadyExists();
        }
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

  async attachGoogleSubject(userId: string, subject: string, authorizingToken: string) {
    return this.transaction(async (client) => {
      const inserted = await client.query(
        `INSERT INTO app.accounts (user_id, type, provider, provider_account_id) VALUES ($1, 'oauth', 'google', $2)
         ON CONFLICT (provider, provider_account_id) DO NOTHING`, [userId, subject],
      );
      const { rows: [session] } = await client.query<{ expires: Date }>(
        "SELECT expires FROM app.sessions WHERE session_token = $1 AND user_id = $2 FOR SHARE",
        [hashSessionToken(authorizingToken), userId],
      );
      if (!session || session.expires.getTime() <= Date.now()) throw new ApiError("UNAUTHENTICATED");
      if (inserted.rowCount) return true;
      const existing = await client.query(
        "SELECT 1 FROM app.accounts WHERE provider = 'google' AND provider_account_id = $1 AND user_id = $2",
        [subject, userId],
      );
      return Boolean(existing.rowCount);
    });
  }

  async createGoogleMobileNonce(binding: string, nonceHash: string, expires: Date) {
    await this.transaction((client) => this.recordGoogleUse(client, binding, nonceHash, expires));
  }

  async checkGoogleMobileNonce(binding: string, nonceHash: string, codeHash?: string) {
    return this.transaction(async (client) => {
      const { rows: [nonce] } = await client.query<{ expires: Date }>(
        "SELECT expires FROM app.verification_tokens WHERE identifier = $1 AND token = $2 AND expires > now() FOR UPDATE",
        [binding, nonceHash],
      );
      return Boolean(nonce && (!codeHash || await this.recordGoogleUse(client, "courtside:google:mobile-code", codeHash, nonce.expires)));
    });
  }

  async consumeGoogleMobileNonce(binding: string, nonceHash: string, tokenHash: string, tokenExpiry: Date) {
    return this.transaction(async (client) => {
      const nonce = await client.query(
        "DELETE FROM app.verification_tokens WHERE identifier = $1 AND token = $2 AND expires > now()", [binding, nonceHash],
      );
      return Boolean(nonce.rowCount && await this.recordGoogleUse(client, "courtside:google:mobile-token", tokenHash, tokenExpiry));
    });
  }

  async consumeGoogleState(stateHash: string, expires: Date) {
    return this.transaction((client) => this.recordGoogleUse(client, "courtside:google:used-state", stateHash, expires));
  }

  async revokeGoogleRegistration(pendingHash: string, expires: Date) {
    return this.transaction((client) => this.recordGoogleUse(client, "courtside:google:used-registration", pendingHash, expires));
  }

  private async recordGoogleUse(client: PoolClient, identifier: string, hash: string, expires: Date) {
    const now = Date.now();
    if (now >= this.nextGoogleCleanup) {
      this.nextGoogleCleanup = now + 60_000;
      await client.query(
        `WITH expired AS (
           SELECT identifier, token FROM app.verification_tokens
           WHERE identifier LIKE 'courtside:google:%' AND expires <= now()
             AND (identifier NOT LIKE $1 OR NOT EXISTS (
               SELECT 1 FROM app.sessions WHERE session_token = app.verification_tokens.token
             ))
           LIMIT 256 FOR UPDATE SKIP LOCKED
         )
         DELETE FROM app.verification_tokens AS v USING expired
         WHERE v.identifier = expired.identifier AND v.token = expired.token`, [`${googleSessionPrefix}%`],
      );
    }
    const inserted = await client.query(
      `INSERT INTO app.verification_tokens (identifier, token, expires)
       SELECT $1, $2, $3::timestamptz WHERE $3::timestamptz > now()
       ON CONFLICT (identifier, token) DO UPDATE SET expires = EXCLUDED.expires
       WHERE app.verification_tokens.expires <= now()`,
      [identifier, hash, expires],
    );
    return Boolean(inserted.rowCount);
  }

  async unlinkAccount(provider: string, accountId: string) {
    await this.transaction(async (client) => {
      const { rows: [removed] } = await client.query<{ user_id: string }>(
        "DELETE FROM app.accounts WHERE provider = $1 AND provider_account_id = $2 RETURNING user_id", [provider, accountId],
      );
      if (provider === "google" && removed) {
        await client.query(
          `WITH revoked AS (
             DELETE FROM app.verification_tokens WHERE identifier = $1 RETURNING token
           )
           DELETE FROM app.sessions AS s USING revoked
           WHERE s.session_token = revoked.token AND s.user_id = $2`, [googleSessionIdentifier(accountId), removed.user_id],
        );
      }
    });
  }

  private async asUser<T>(userId: string, run: (client: PoolClient) => Promise<T>) {
    return this.transaction(async (client) => {
      await client.query("SELECT set_config('app.current_user_id', $1, true)", [userId]);
      return run(client);
    }, this.appPool);
  }

  private async accountWithScreening(user: Omit<AccountRecord, "ageScreenedAt"> | undefined) {
    if (!user) return null;
    const { rows: [screening] } = await serviceConnection(this.servicePool).query<Pick<AccountRecord, "ageScreenedAt">>(
      'SELECT age_screened_at AS "ageScreenedAt" FROM app.users WHERE id = $1', [user.id],
    );
    return screening ? accountRecord({ ...user, ...screening }, user.roles) : null;
  }

  async getAccount(userId: string) {
    const user = await this.asUser(userId, async (client) => {
      const { rows } = await client.query<Omit<AccountRecord, "ageScreenedAt">>(
        `SELECT ${appAccountColumns},
           ARRAY(SELECT role FROM app.user_roles WHERE user_id = u.id ORDER BY role) AS roles
         FROM app.users AS u WHERE u.id = $1`, [userId],
      );
      return rows[0];
    });
    return this.accountWithScreening(user);
  }

  async updateAccount(userId: string, input: AccountUpdate) {
    if (input.name === undefined && input.image === undefined) return this.getAccount(userId);
    const user = await this.asUser(userId, async (client) => {
      const { rows } = await client.query<Omit<AccountRecord, "ageScreenedAt">>(
        `UPDATE app.users AS u SET name = CASE WHEN $2 THEN $3 ELSE name END,
           image = CASE WHEN $4 THEN $5 ELSE image END WHERE id = $1
         RETURNING ${appAccountColumns}, ARRAY(SELECT role FROM app.user_roles WHERE user_id = u.id ORDER BY role) AS roles`,
        [userId, input.name !== undefined, input.name, input.image !== undefined, input.image],
      );
      return rows[0];
    });
    return this.accountWithScreening(user);
  }

  async getPlayerProfile(userId: string) {
    return this.asUser(userId, async (client) => {
      const { rows: [row] } = await client.query<ProfileRow<PlayerProfile>>(
        `SELECT ${playerColumns} FROM app.player_profiles WHERE user_id = $1`, [userId],
      );
      return row ? serializeProfile(row) : null;
    });
  }

  async putPlayerProfile(userId: string, input: PlayerProfileFields) {
    const values = [userId, input.displayName, input.selfReportedUtr, input.selfReportedNtrp, input.dominantHand,
      input.backhandStyle, input.preferredSurface, input.homeCity, input.homeState, input.homeZip, input.homeRadiusMiles];
    const update = () => this.asUser(userId, async (client) => {
      const { rows: [updated] } = await client.query<ProfileRow<PlayerProfile>>(
        `UPDATE app.player_profiles SET display_name = $2, self_reported_utr = $3, self_reported_ntrp = $4,
           dominant_hand = $5, backhand_style = $6, preferred_surface = $7, home_city = $8, home_state = $9,
           home_zip = $10, home_radius_miles = $11 WHERE user_id = $1 RETURNING ${playerColumns}`, values,
      );
      return updated ? { profile: serializeProfile(updated), created: false } : null;
    });
    if (input.provisionalSkillBand === undefined) {
      const existing = await update();
      if (existing) return existing;
    } else if (await this.getPlayerProfile(userId)) {
      return null;
    }
    const { rowCount } = await this.servicePool.query(
      `INSERT INTO app.player_profiles (user_id, display_name, self_reported_utr, self_reported_ntrp,
         dominant_hand, backhand_style, preferred_surface, home_city, home_state, home_zip, home_radius_miles, courtside_rating)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (user_id) DO NOTHING`, [...values, initialRating(input.provisionalSkillBand)],
    );
    if (rowCount === 1) {
      const profile = await this.getPlayerProfile(userId);
      if (!profile) throw new Error("Unable to read initialized player profile");
      return { profile, created: true };
    }
    return input.provisionalSkillBand === undefined ? update() : null;
  }

  async getCoachProfile(userId: string) {
    return this.asUser(userId, async (client) => {
      const { rows: [row] } = await client.query<ProfileRow<CoachProfile>>(
        `SELECT ${coachColumns} FROM app.coach_profiles WHERE user_id = $1`, [userId],
      );
      return row ? serializeProfile(row) : null;
    });
  }

  async putCoachProfile(userId: string, input: CoachProfileFields) {
    return this.asUser(userId, async (client) => {
      const values = [userId, input.displayName, input.bio, input.certifications, input.playingBackground,
        input.hourlyRateCents, input.homeCity, input.homeState, input.isPublic];
      const { rows: [inserted] } = await client.query<ProfileRow<CoachProfile>>(
        `INSERT INTO app.coach_profiles (user_id, display_name, bio, certifications, playing_background,
           hourly_rate_cents, home_city, home_state, is_public)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (user_id) DO NOTHING RETURNING ${coachColumns}`, values,
      );
      if (inserted) return { profile: serializeProfile(inserted), created: true };
      const { rows: [updated] } = await client.query<ProfileRow<CoachProfile>>(
        `UPDATE app.coach_profiles SET display_name = $2, bio = $3, certifications = $4, playing_background = $5,
           hourly_rate_cents = $6, home_city = $7, home_state = $8, is_public = $9
         WHERE user_id = $1 RETURNING ${coachColumns}`, values,
      );
      return { profile: serializeProfile(updated), created: false };
    });
  }

  private async screenedCoaches(rows: PublicCoachProfile[]) {
    if (rows.length === 0) return rows;
    const { rows: screened } = await serviceConnection(this.servicePool).query<{ id: string }>(
      "SELECT id FROM app.users WHERE id = ANY($1::uuid[]) AND age_screened_at IS NOT NULL AND NOT is_minor",
      [rows.map(({ userId }) => userId)],
    );
    const eligible = new Set(screened.map(({ id }) => id));
    return rows.filter(({ userId }) => eligible.has(userId));
  }

  async listCoaches(userId: string, { city, state, limit, offset }: CoachSearch) {
    const items: PublicCoachProfile[] = [];
    const batchSize = limit + 1;
    let remainingOffset = offset;
    let after: string | null = null;
    while (items.length < batchSize) {
      const { rows }: { rows: PublicCoachProfile[] } = await this.asUser(userId, (client) => client.query<PublicCoachProfile>(
        `SELECT ${publicCoachColumns} FROM app.coach_directory
           WHERE ($1::text IS NULL OR home_city = $1) AND ($2::text IS NULL OR home_state = $2)
             AND ($3::uuid IS NULL OR user_id > $3)
           ORDER BY user_id LIMIT $4`, [city, state, after, batchSize],
      ));
      const eligible = await this.screenedCoaches(rows);
      items.push(...eligible.slice(remainingOffset, remainingOffset + batchSize - items.length));
      remainingOffset = Math.max(0, remainingOffset - eligible.length);
      if (rows.length < batchSize) break;
      after = rows[rows.length - 1].userId;
    }
    return items;
  }

  async getCoach(userId: string, coachUserId: string) {
    const { rows } = await this.asUser(userId, (client) => client.query<PublicCoachProfile>(
      `SELECT ${publicCoachColumns} FROM app.coach_directory WHERE user_id = $1`, [coachUserId],
    ));
    const [eligible] = await this.screenedCoaches(rows);
    return eligible ?? null;
  }

  async listCoachAvailability(userId: string, coachUserId: string, { startsAt, endsAt, limit, offset, includeReserved }: OpeningSearch) {
    if (!await this.getCoach(userId, coachUserId)) return null;
    const { rows: reserved } = includeReserved ? { rows: [] } : await serviceConnection(this.servicePool).query<{ id: string }>(
      `SELECT o.id FROM app.coach_openings o
       WHERE o.coach_id = $1 AND o.status = 'open' AND o.starts_at >= $2 AND o.starts_at < $3 AND o.starts_at > now()
       AND EXISTS (SELECT 1 FROM app.coach_lessons l WHERE l.coach_id = o.coach_id
         AND l.status IN ('requested', 'confirmed') AND l.starts_at < o.ends_at AND l.ends_at > o.starts_at)`,
      [coachUserId, startsAt, endsAt],
    );
    return this.asUser(userId, async (client) => {
      const { rows } = await client.query<{
        id: string; starts_at: Date; ends_at: Date; rate_cents: number; currency: string; timezone: string;
      }>(
        `SELECT o.id, o.starts_at, o.ends_at, o.rate_cents, o.currency, coalesce(c.timezone, 'UTC') AS timezone
         FROM app.coach_openings o LEFT JOIN app.clubs c ON c.id = o.club_id
         WHERE o.coach_id = $1 AND o.status = 'open' AND o.starts_at >= $2 AND o.starts_at < $3 AND o.starts_at > now()
           AND o.id <> ALL($6::uuid[])
         ORDER BY o.starts_at, o.id LIMIT $4 OFFSET $5`,
        [coachUserId, startsAt, endsAt, limit + 1, offset, reserved.map(({ id }) => id)],
      );
      return { timezone: rows[0]?.timezone ?? "UTC", items: rows.map((row) => ({
        slotRef: row.id, startsAt: row.starts_at.toISOString(), endsAt: row.ends_at.toISOString(),
        durationMinutes: (row.ends_at.getTime() - row.starts_at.getTime()) / 60_000,
        priceCents: row.rate_cents, currency: row.currency.toUpperCase(), bookable: true as const,
      })) };
    });
  }

  async getEntitlements({ id, roles }: AccountRecord) {
    return this.asUser(id, async (client) => {
      const { rows: [tiers] } = await client.query<{
        playerTier: PlayerProfile["subscriptionTier"] | null; coachTier: CoachProfile["subscriptionTier"] | null;
      }>(
        `SELECT (SELECT subscription_tier FROM app.player_profiles WHERE user_id = $1) AS "playerTier",
           (SELECT subscription_tier FROM app.coach_profiles WHERE user_id = $1) AS "coachTier"`, [id],
      );
      return entitlements(roles, tiers.playerTier ?? undefined, tiers.coachTier ?? undefined);
    });
  }

  async createSession({ sessionToken, userId, expires }: AdapterSession, googleSubject?: string, replacedToken?: string) {
    return this.transaction(async (client) => {
      let oauthAccountId: string | undefined;
      if (googleSubject !== undefined) {
        const schema = await this.googleSchema(client);
        if (!this.googleOAuthSandbox && (!schema.terms || !schema.provenance)) {
          throw new ApiError("SERVICE_UNAVAILABLE");
        }
        const { rows: [link] } = await client.query<{ id: string }>(
          "SELECT id FROM app.accounts WHERE provider = 'google' AND provider_account_id = $1 AND user_id = $2 FOR KEY SHARE",
          [googleSubject, userId],
        );
        if (!link) throw new ApiError("UNAUTHENTICATED");
        if (schema.provenance) oauthAccountId = link.id;
      }
      if (replacedToken !== undefined) await this.removeSession(client, replacedToken);
      const hash = hashSessionToken(sessionToken);
      const { rows: [row] } = await client.query<StoredSession>(
        `INSERT INTO app.sessions (session_token, user_id, expires${oauthAccountId ? ", oauth_account_id" : ""})
         VALUES ($1, $2, $3${oauthAccountId ? ", $4" : ""}) RETURNING ${sessionColumns}`,
        oauthAccountId ? [hash, userId, expires, oauthAccountId] : [hash, userId, expires],
      );
      if (googleSubject !== undefined && !oauthAccountId) await client.query(
        "INSERT INTO app.verification_tokens (identifier, token, expires) VALUES ($1, $2, $3)",
        [googleSessionIdentifier(googleSubject), hash, expires],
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
    await this.transaction((client) => this.removeSession(client, token));
  }

  private async removeSession(client: PoolClient, token: string) {
    const hash = hashSessionToken(token);
    await client.query(
      "DELETE FROM app.verification_tokens WHERE identifier LIKE $1 AND token = $2", [`${googleSessionPrefix}%`, hash],
    );
    await client.query("DELETE FROM app.sessions WHERE session_token = $1", [hash]);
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
