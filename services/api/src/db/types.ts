import type { AdapterAccount, AdapterSession, AdapterUser, VerificationToken } from "@auth/core/adapters";

export type Role = "player" | "coach" | "admin";
export type SignupRole = Exclude<Role, "admin">;
export type UserRecord = AdapterUser & { passwordHash: string | null };
export type UserUpdate = Pick<AdapterUser, "id"> & Partial<AdapterUser>;
export type Registration = {
  name: string;
  email: string;
  passwordHash: string;
  role: SignupRole;
  sessionToken: string;
  expires: Date;
};
export type SessionUpdate = Pick<AdapterSession, "sessionToken"> & Partial<AdapterSession>;
export type UserSession = { session: AdapterSession; user: AdapterUser };

export class EmailAlreadyExists extends Error {}

export interface AuthStore {
  register(input: Registration): Promise<UserSession>;
  createUser(user: AdapterUser): Promise<AdapterUser>;
  getUser(id: string): Promise<AdapterUser | null>;
  updateUser(user: UserUpdate): Promise<AdapterUser>;
  getUserByEmail(email: string): Promise<UserRecord | null>;
  getUserByAccount(provider: string, accountId: string): Promise<AdapterUser | null>;
  linkAccount(account: AdapterAccount): Promise<void>;
  unlinkAccount(provider: string, accountId: string): Promise<void>;
  getRoles(userId: string): Promise<Role[]>;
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
