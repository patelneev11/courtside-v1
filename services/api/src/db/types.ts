import type { AdapterAccount, AdapterSession, AdapterUser, VerificationToken } from "@auth/core/adapters";

export type Role = "player" | "coach" | "admin";
export type SignupRole = Exclude<Role, "admin">;
export type UserRecord = AdapterUser & {
  isMinor: boolean;
  createdAt: Date;
  updatedAt: Date;
  passwordHash: string | null;
};
export type AccountRecord = Omit<UserRecord, "passwordHash"> & { roles: Role[] };
export type UserUpdate = Pick<AdapterUser, "id"> & Partial<AdapterUser>;
export type Registration = {
  name: string | null;
  email: string;
  passwordHash: string;
  role: SignupRole;
  isMinor: boolean;
};
export type SessionUpdate = Pick<AdapterSession, "sessionToken"> & Partial<AdapterSession>;
export type UserSession = { session: AdapterSession; user: AdapterUser };

export class EmailAlreadyExists extends Error {}

export interface AuthStore {
  healthCheck(): Promise<void>;
  register(input: Registration): Promise<AccountRecord>;
  createUser(user: AdapterUser): Promise<AdapterUser>;
  getUser(id: string): Promise<AdapterUser | null>;
  updateUser(user: UserUpdate): Promise<AdapterUser>;
  getUserByEmail(email: string): Promise<UserRecord | null>;
  getUserByAccount(provider: string, accountId: string): Promise<AdapterUser | null>;
  linkAccount(account: AdapterAccount): Promise<void>;
  unlinkAccount(provider: string, accountId: string): Promise<void>;
  getAccount(userId: string): Promise<AccountRecord | null>;
  createSession(session: AdapterSession): Promise<AdapterSession>;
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
  const { isMinor, createdAt, updatedAt } = user;
  return { ...adapterUser(user), isMinor, createdAt, updatedAt, roles };
}
