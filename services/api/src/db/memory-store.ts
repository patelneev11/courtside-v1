import { randomUUID } from "node:crypto";
import type { AdapterAccount, AdapterSession, AdapterUser, VerificationToken } from "@auth/core/adapters";
import { adapterUser, EmailAlreadyExists, type AuthStore, type Registration, type Role, type SessionUpdate, type SignupRole, type UserRecord, type UserUpdate } from "./types.js";

export class MemoryAuthStore implements AuthStore {
  private users = new Map<string, UserRecord>();
  private sessions = new Map<string, AdapterSession>();
  private accounts = new Map<string, AdapterAccount>();
  private verificationTokens = new Map<string, VerificationToken>();
  readonly roles = new Map<string, Role[]>();
  readonly profiles = new Map<string, { role: SignupRole; displayName: string }>();

  async register(input: Registration) {
    const user = this.insertUser({
      id: randomUUID(), name: input.name, email: input.email, emailVerified: null, passwordHash: input.passwordHash,
    });
    this.roles.set(user.id, [input.role]);
    this.profiles.set(user.id, { role: input.role, displayName: input.name });
    const session = await this.createSession({ sessionToken: input.sessionToken, userId: user.id, expires: input.expires });
    return { user, session };
  }

  async createUser(user: AdapterUser) {
    return this.insertUser({ ...user, passwordHash: null });
  }

  private insertUser(user: UserRecord) {
    if ([...this.users.values()].some(({ email }) => email === user.email)) throw new EmailAlreadyExists();
    this.users.set(user.id, user);
    return adapterUser(user);
  }

  async getUser(id: string) {
    const user = this.users.get(id);
    return user ? adapterUser(user) : null;
  }

  async updateUser(input: UserUpdate) {
    const user = this.users.get(input.id);
    if (!user) throw new Error("User not found");
    if (input.email !== undefined && input.email !== user.email && await this.getUserByEmail(input.email)) {
      throw new EmailAlreadyExists();
    }
    if (input.email !== undefined) user.email = input.email;
    if (input.name !== undefined) user.name = input.name;
    if (input.emailVerified !== undefined) user.emailVerified = input.emailVerified;
    if (input.image !== undefined) user.image = input.image;
    return adapterUser(user);
  }

  async getUserByEmail(email: string) {
    return [...this.users.values()].find((user) => user.email === email) ?? null;
  }

  async getUserByAccount(provider: string, accountId: string) {
    const account = this.accounts.get(JSON.stringify([provider, accountId]));
    return account ? this.getUser(account.userId) : null;
  }

  async linkAccount(account: AdapterAccount) {
    this.accounts.set(JSON.stringify([account.provider, account.providerAccountId]), account);
  }

  async unlinkAccount(provider: string, accountId: string) {
    this.accounts.delete(JSON.stringify([provider, accountId]));
  }

  async getRoles(userId: string) {
    return this.roles.get(userId) ?? [];
  }

  async createSession(session: AdapterSession) {
    this.sessions.set(session.sessionToken, session);
    return session;
  }

  async getSessionAndUser(sessionToken: string) {
    const session = this.sessions.get(sessionToken);
    const user = session && await this.getUser(session.userId);
    return session && user ? { session, user } : null;
  }

  async updateSession(input: SessionUpdate) {
    const session = this.sessions.get(input.sessionToken);
    if (!session) return null;
    return this.createSession({
      sessionToken: input.sessionToken, userId: input.userId ?? session.userId, expires: input.expires ?? session.expires,
    });
  }

  async deleteSession(token: string) {
    this.sessions.delete(token);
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
