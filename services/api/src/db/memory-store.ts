import { randomUUID } from "node:crypto";
import type { AdapterAccount, AdapterSession, AdapterUser, VerificationToken } from "@auth/core/adapters";
import { hashSessionToken } from "../auth/session.js";
import type { AccountUpdate, CoachProfile, PlayerProfile } from "../client/generated.js";
import { initialRating, type CoachProfileFields, type PlayerProfileFields } from "../schemas/profile.js";
import { ApiError } from "../schemas/auth.js";
import {
  accountRecord, adapterUser, EmailAlreadyExists, entitlements, publicCoach,
  type AccountRecord, type AuthStore, type CoachOpenings, type CoachSearch, type EntitlementRecord, type OpeningSearch,
  type Registration, type Role, type SessionUpdate, type UserRecord, type UserUpdate,
} from "./types.js";

export class MemoryAuthStore implements AuthStore {
  private users = new Map<string, UserRecord>();
  private sessions = new Map<string, Pick<AdapterSession, "userId" | "expires">>();
  private googleSessionSubjects = new Map<string, string>();
  private accounts = new Map<string, AdapterAccount>();
  private verificationTokens = new Map<string, VerificationToken>();
  private googleStates = new Map<string, number>();
  private googleRegistrations = new Map<string, number>();
  private nextGoogleCleanup = 0;
  private roles = new Map<string, Role[]>();
  private playerProfiles = new Map<string, PlayerProfile>();
  private coachProfiles = new Map<string, CoachProfile>();
  private coachOpenings = new Map<string, CoachOpenings>();
  private entitlementRecords = new Map<string, EntitlementRecord>();

  async healthCheck() {}

  async register(input: Registration) {
    const now = new Date();
    const google = input.google;
    const googleKey = google && JSON.stringify(["google", google.subject]);
    if (google) {
      for (const [key, end] of this.googleRegistrations) if (end <= now.getTime()) this.googleRegistrations.delete(key);
      if (google.expiresAt <= now || this.googleRegistrations.has(google.pendingHash)) throw new ApiError("PENDING_TOKEN_INVALID");
    }
    if (googleKey && this.accounts.has(googleKey)) throw new EmailAlreadyExists();
    const user = this.insertUser({
      id: randomUUID(), name: input.name, email: input.email, emailVerified: input.emailVerified ?? null,
      image: input.image ?? null, passwordHash: input.passwordHash,
      isMinor: input.isMinor, ageScreenedAt: input.ageScreenedAt === undefined ? now : input.ageScreenedAt,
      createdAt: now, updatedAt: now,
      ...(input.terms && { termsVersion: input.terms.version, acceptedTermsAt: input.terms.acceptedAt }),
    });
    this.roles.set(user.id, [input.role]);
    if (google && googleKey) {
      this.accounts.set(googleKey, { userId: user.id, type: "oauth", provider: "google", providerAccountId: google.subject });
      this.googleRegistrations.set(google.pendingHash, google.expiresAt.getTime());
    }
    return accountRecord(user, [input.role]);
  }

  async createUser(user: AdapterUser) {
    const now = new Date();
    return adapterUser(this.insertUser({
      ...user, passwordHash: null, isMinor: false, ageScreenedAt: null, createdAt: now, updatedAt: now,
    }));
  }

  private insertUser(user: UserRecord) {
    if (this.findUserByEmail(user.email)) throw new EmailAlreadyExists();
    this.users.set(user.id, user);
    return user;
  }

  async getUser(id: string) {
    const user = this.users.get(id);
    return user ? adapterUser(user) : null;
  }

  async updateUser(input: UserUpdate) {
    const user = this.users.get(input.id);
    if (!user) throw new Error("User not found");
    const existing = input.email === undefined ? null : this.findUserByEmail(input.email);
    if (existing && existing.id !== user.id) {
      throw new EmailAlreadyExists();
    }
    if (input.email !== undefined) user.email = input.email;
    if (input.name !== undefined) user.name = input.name;
    if (input.emailVerified !== undefined) user.emailVerified = input.emailVerified;
    if (input.image !== undefined) user.image = input.image;
    user.updatedAt = new Date();
    return adapterUser(user);
  }

  async getUserByEmail(email: string) {
    return this.findUserByEmail(email);
  }

  private findUserByEmail(email: string) {
    return [...this.users.values()].find((user) => user.email.toLowerCase() === email.toLowerCase()) ?? null;
  }

  async getUserByAccount(provider: string, accountId: string) {
    const account = this.accounts.get(JSON.stringify([provider, accountId]));
    return account ? this.getUser(account.userId) : null;
  }

  async linkAccount(account: AdapterAccount) {
    this.accounts.set(JSON.stringify([account.provider, account.providerAccountId]), account);
  }

  async attachGoogleSubject(userId: string, subject: string, authorizingToken: string) {
    const session = this.sessions.get(hashSessionToken(authorizingToken));
    if (!session || session.userId !== userId || session.expires.getTime() <= Date.now()) {
      throw new ApiError("UNAUTHENTICATED");
    }
    const key = JSON.stringify(["google", subject]);
    const existing = this.accounts.get(key);
    if (existing) return existing.userId === userId;
    this.accounts.set(key, { userId, type: "oauth", provider: "google", providerAccountId: subject });
    return true;
  }

  async createGoogleMobileNonce(binding: string, nonceHash: string, expires: Date) {
    this.recordGoogleMobileUse(binding, nonceHash, expires);
  }

  async checkGoogleMobileNonce(binding: string, nonceHash: string, codeHash?: string) {
    const nonce = this.verificationTokens.get(JSON.stringify([binding, nonceHash]));
    return Boolean(nonce && nonce.expires.getTime() > Date.now()
      && (!codeHash || this.recordGoogleMobileUse("courtside:google:mobile-code", codeHash, nonce.expires)));
  }

  async consumeGoogleMobileNonce(binding: string, nonceHash: string, tokenHash: string, tokenExpiry: Date) {
    const key = JSON.stringify([binding, nonceHash]);
    const nonce = this.verificationTokens.get(key);
    this.verificationTokens.delete(key);
    return Boolean(nonce && nonce.expires.getTime() > Date.now()
      && this.recordGoogleMobileUse("courtside:google:mobile-token", tokenHash, tokenExpiry));
  }

  private recordGoogleMobileUse(identifier: string, token: string, expires: Date) {
    const now = Date.now();
    if (now >= this.nextGoogleCleanup) {
      this.nextGoogleCleanup = now + 60_000;
      let remaining = 256;
      for (const [key, row] of this.verificationTokens) {
        if (row.identifier.startsWith("courtside:google:mobile") && row.expires.getTime() <= now) {
          this.verificationTokens.delete(key);
          if (--remaining === 0) break;
        }
      }
    }
    const key = JSON.stringify([identifier, token]);
    const existing = this.verificationTokens.get(key);
    if (expires.getTime() <= now || (existing && existing.expires.getTime() > now)) return false;
    this.verificationTokens.set(key, { identifier, token, expires });
    return true;
  }

  async consumeGoogleState(stateHash: string, expires: Date) {
    const now = Date.now();
    for (const [key, end] of this.googleStates) if (end <= now) this.googleStates.delete(key);
    if (expires.getTime() <= now || this.googleStates.has(stateHash)) return false;
    this.googleStates.set(stateHash, expires.getTime());
    return true;
  }

  async revokeGoogleRegistration(pendingHash: string, expires: Date) {
    if (expires.getTime() <= Date.now() || this.googleRegistrations.has(pendingHash)) return false;
    this.googleRegistrations.set(pendingHash, expires.getTime());
    return true;
  }

  async unlinkAccount(provider: string, accountId: string) {
    this.accounts.delete(JSON.stringify([provider, accountId]));
    if (provider === "google") {
      for (const [hash, subject] of this.googleSessionSubjects) {
        if (subject === accountId) {
          this.sessions.delete(hash);
          this.googleSessionSubjects.delete(hash);
        }
      }
    }
  }

  async getAccount(userId: string) {
    const user = this.users.get(userId);
    return user ? accountRecord(user, this.roles.get(userId) ?? []) : null;
  }

  setAgeScreening(userId: string, ageScreenedAt: Date | null, isMinor: boolean) {
    const user = this.users.get(userId);
    if (!user) throw new Error("User not found");
    user.isMinor = isMinor;
    user.ageScreenedAt = ageScreenedAt;
  }

  async updateAccount(userId: string, input: AccountUpdate) {
    const user = this.users.get(userId);
    if (!user) return null;
    if (input.name !== undefined || input.image !== undefined) await this.updateUser({ id: userId, ...input });
    return this.getAccount(userId);
  }

  async getPlayerProfile(userId: string) {
    return this.playerProfiles.get(userId) ?? null;
  }

  async putPlayerProfile(userId: string, { provisionalSkillBand, ...fields }: PlayerProfileFields) {
    const previous = this.playerProfiles.get(userId);
    if (previous && provisionalSkillBand !== undefined) return null;
    const now = new Date().toISOString();
    const profile: PlayerProfile = {
      userId, ...fields, createdAt: previous?.createdAt ?? now, updatedAt: now,
      courtsideRating: previous?.courtsideRating ?? initialRating(provisionalSkillBand),
      ratingConfidence: previous?.ratingConfidence ?? "provisional",
      subscriptionTier: previous?.subscriptionTier ?? "qualis",
    };
    this.playerProfiles.set(userId, profile);
    return { profile, created: !previous };
  }

  async getCoachProfile(userId: string) {
    return this.coachProfiles.get(userId) ?? null;
  }

  async putCoachProfile(userId: string, fields: CoachProfileFields) {
    const previous = this.coachProfiles.get(userId);
    const now = new Date().toISOString();
    const profile: CoachProfile = {
      ...previous, ...fields, userId, createdAt: previous?.createdAt ?? now, updatedAt: now,
      subscriptionTier: previous?.subscriptionTier ?? "starter_coach",
    };
    this.coachProfiles.set(userId, profile);
    return { profile, created: !previous };
  }

  private publishedCoach(coachUserId: string) {
    const profile = this.coachProfiles.get(coachUserId);
    const owner = this.users.get(coachUserId);
    return profile?.isPublic && owner?.ageScreenedAt && !owner.isMinor && this.roles.get(coachUserId)?.includes("coach")
      ? publicCoach(profile) : null;
  }

  async listCoaches(userId: string, { city, state, limit, offset }: CoachSearch) {
    if (!this.users.has(userId)) return [];
    return [...this.coachProfiles.keys()].sort().flatMap((id) => {
      const coach = this.publishedCoach(id);
      return coach && (city === undefined || city === coach.homeCity) && (state === undefined || state === coach.homeState) ? [coach] : [];
    }).slice(offset, offset + limit + 1);
  }

  async getCoach(userId: string, coachUserId: string) {
    return this.users.has(userId) ? this.publishedCoach(coachUserId) : null;
  }

  setCoachAvailability(coachUserId: string, openings: CoachOpenings) {
    this.coachOpenings.set(coachUserId, openings);
  }

  async listCoachAvailability(userId: string, coachUserId: string, { startsAt, endsAt, limit, offset }: OpeningSearch) {
    if (!await this.getCoach(userId, coachUserId)) return null;
    const { timezone, items } = this.coachOpenings.get(coachUserId) ?? { timezone: "UTC", items: [] };
    const start = Date.parse(startsAt);
    const end = Date.parse(endsAt);
    return {
      timezone,
      items: items.filter((item) => item.bookable && Date.parse(item.startsAt) >= start && Date.parse(item.startsAt) < end)
        .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || a.slotRef.localeCompare(b.slotRef))
        .slice(offset, offset + limit + 1)
        .map(({ slotRef, startsAt, endsAt, durationMinutes, priceCents, currency }) => ({
          slotRef, startsAt, endsAt, durationMinutes, priceCents, currency, bookable: true as const,
        })),
    };
  }

  setEntitlementRecord(userId: string, record: EntitlementRecord) {
    this.entitlementRecords.set(userId, record);
  }

  async getEntitlements({ id, roles }: AccountRecord) {
    return entitlements(roles, this.playerProfiles.get(id)?.subscriptionTier, this.coachProfiles.get(id)?.subscriptionTier,
      this.entitlementRecords.get(id));
  }

  async createSession({ sessionToken, userId, expires }: AdapterSession, googleSubject?: string, replacedToken?: string) {
    const hash = hashSessionToken(sessionToken);
    if (googleSubject !== undefined) {
      if (this.accounts.get(JSON.stringify(["google", googleSubject]))?.userId !== userId) throw new ApiError("UNAUTHENTICATED");
      this.googleSessionSubjects.set(hash, googleSubject);
    }
    if (replacedToken !== undefined) this.removeSession(replacedToken);
    this.sessions.set(hash, { userId, expires });
    return { sessionToken, userId, expires };
  }

  async getSessionAndUser(sessionToken: string) {
    const session = this.sessions.get(hashSessionToken(sessionToken));
    const user = session && await this.getUser(session.userId);
    return session && user ? { session: { ...session, sessionToken }, user } : null;
  }

  async updateSession({ sessionToken, userId, expires }: SessionUpdate) {
    const digest = hashSessionToken(sessionToken);
    const session = this.sessions.get(digest);
    if (!session) return null;
    const updated = { userId: userId ?? session.userId, expires: expires ?? session.expires };
    this.sessions.set(digest, updated);
    return { ...updated, sessionToken };
  }

  async deleteSession(token: string) {
    this.removeSession(token);
  }

  private removeSession(token: string) {
    const hash = hashSessionToken(token);
    this.sessions.delete(hash);
    this.googleSessionSubjects.delete(hash);
  }

  async createVerificationToken(token: VerificationToken) {
    this.verificationTokens.set(JSON.stringify([token.identifier, token.token]), token);
    return token;
  }

  async useVerificationToken({ identifier, token }: Pick<VerificationToken, "identifier" | "token">) {
    const key = JSON.stringify([identifier, token]);
    const row = this.verificationTokens.get(key);
    this.verificationTokens.delete(key);
    return row ?? null;
  }
}
