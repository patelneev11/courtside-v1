import type { AdapterAccount, AdapterSession, AdapterUser, VerificationToken } from "@auth/core/adapters";
import type {
  AccountUpdate, CoachAvailabilitySlot, CoachProfile, CoachTier, Entitlements, MembershipBilling, PlayerProfile, PlayerTier,
  PublicCoachProfile,
} from "../client/generated.js";
import type { CoachProfileFields, PlayerProfileFields } from "../schemas/profile.js";

export type Role = "player" | "coach" | "admin";
export type SignupRole = Exclude<Role, "admin">;
export type UserRecord = AdapterUser & {
  isMinor: boolean;
  ageScreenedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  passwordHash: string | null;
  termsVersion?: string;
  acceptedTermsAt?: Date;
};
export type AccountRecord = Omit<UserRecord, "passwordHash"> & { roles: Role[] };
export type UserUpdate = Pick<AdapterUser, "id"> & Partial<AdapterUser>;
export type Registration = {
  name: string | null;
  email: string;
  passwordHash: string | null;
  emailVerified?: Date | null;
  image?: string | null;
  google?: { subject: string; pendingHash: string; expiresAt: Date };
  terms?: { version: string; acceptedAt: Date; requirePersistence?: boolean };
  role: SignupRole;
  isMinor: boolean;
  ageScreenedAt?: Date | null;
};
export type SessionUpdate = Pick<AdapterSession, "sessionToken"> & Partial<AdapterSession>;
export type UserSession = { session: AdapterSession; user: AdapterUser };

export class EmailAlreadyExists extends Error {}

export type CoachSearch = { city?: string; state?: string; limit: number; offset: number };
export type CoachOpenings = { timezone: string; items: CoachAvailabilitySlot[] };
export type OpeningSearch = { startsAt: string; endsAt: string; limit: number; offset: number; includeReserved?: boolean };
export type EntitlementRecord = { playerBilling?: MembershipBilling; coachBilling?: MembershipBilling; grantedEntitlements: string[] };
export type SavedProfile<T> = { profile: T; created: boolean };

export interface AuthStore {
  healthCheck(): Promise<void>;
  register(input: Registration): Promise<AccountRecord>;
  createUser(user: AdapterUser): Promise<AdapterUser>;
  getUser(id: string): Promise<AdapterUser | null>;
  updateUser(user: UserUpdate): Promise<AdapterUser>;
  getUserByEmail(email: string): Promise<UserRecord | null>;
  getUserByAccount(provider: string, accountId: string): Promise<AdapterUser | null>;
  linkAccount(account: AdapterAccount): Promise<void>;
  attachGoogleSubject(userId: string, subject: string, authorizingToken: string): Promise<boolean>;
  consumeGoogleState(stateHash: string, expires: Date): Promise<boolean>;
  createGoogleMobileNonce(binding: string, nonceHash: string, expires: Date): Promise<void>;
  checkGoogleMobileNonce(binding: string, nonceHash: string, codeHash?: string): Promise<boolean>;
  consumeGoogleMobileNonce(binding: string, nonceHash: string, tokenHash: string, tokenExpiry: Date): Promise<boolean>;
  revokeGoogleRegistration(pendingHash: string, expires: Date): Promise<boolean>;
  unlinkAccount(provider: string, accountId: string): Promise<void>;
  getAccount(userId: string): Promise<AccountRecord | null>;
  updateAccount(userId: string, input: AccountUpdate): Promise<AccountRecord | null>;
  getPlayerProfile(userId: string): Promise<PlayerProfile | null>;
  putPlayerProfile(userId: string, input: PlayerProfileFields): Promise<SavedProfile<PlayerProfile> | null>;
  getCoachProfile(userId: string): Promise<CoachProfile | null>;
  putCoachProfile(userId: string, input: CoachProfileFields): Promise<SavedProfile<CoachProfile>>;
  listCoaches(userId: string, query: CoachSearch): Promise<PublicCoachProfile[]>;
  getCoach(userId: string, coachUserId: string): Promise<PublicCoachProfile | null>;
  listCoachAvailability(userId: string, coachUserId: string, query: OpeningSearch): Promise<CoachOpenings | null>;
  getEntitlements(account: AccountRecord): Promise<Entitlements>;
  createSession(session: AdapterSession, googleSubject?: string, replacedToken?: string): Promise<AdapterSession>;
  getSessionAndUser(sessionToken: string): Promise<UserSession | null>;
  updateSession(session: SessionUpdate): Promise<AdapterSession | null>;
  deleteSession(sessionToken: string): Promise<void>;
  createVerificationToken(token: VerificationToken): Promise<VerificationToken>;
  useVerificationToken(input: Pick<VerificationToken, "identifier" | "token">): Promise<VerificationToken | null>;
}

export function adapterUser(user: AdapterUser): AdapterUser {
  return { id: user.id, email: user.email, emailVerified: user.emailVerified, name: user.name ?? null, image: user.image ?? null };
}

export function accountRecord(user: Omit<UserRecord, "passwordHash">, roles: Role[]): AccountRecord {
  const { isMinor, ageScreenedAt, createdAt, updatedAt } = user;
  return { ...adapterUser(user), isMinor, ageScreenedAt, createdAt, updatedAt, roles };
}

export function publicAccount(account: AccountRecord) {
  const { isMinor, createdAt, updatedAt, roles } = account;
  return { ...adapterUser(account), isMinor, createdAt, updatedAt, roles };
}

export function publicCoach(profile: CoachProfile): PublicCoachProfile {
  const { userId, displayName, bio, certifications, playingBackground, hourlyRateCents, homeCity, homeState } = profile;
  return { userId, displayName, bio, certifications, playingBackground, hourlyRateCents, homeCity, homeState };
}

export function entitlements(
  roles: Role[], playerTier: PlayerTier = "qualis", coachTier: CoachTier = "starter_coach", record?: EntitlementRecord,
): Entitlements {
  const unbilled = { provider: null, trialEndsAt: null };
  return {
    playerMembership: roles.includes("player") ? { tier: playerTier, billing: record?.playerBilling ?? unbilled } : null,
    coachMembership: roles.includes("coach") ? { tier: coachTier, billing: record?.coachBilling ?? unbilled } : null,
    grantedEntitlements: record?.grantedEntitlements ?? [],
  };
}
