import { randomUUID } from "node:crypto";
import type { AdapterAccount, AdapterSession, AdapterUser, VerificationToken } from "@auth/core/adapters";
import { hashSessionToken } from "../auth/session.js";
import { accountRecord, adapterUser, EmailAlreadyExists, type AuthStore, type Registration, type Role, type SessionUpdate, type UserRecord, type UserUpdate } from "./types.js";

export class MemoryAuthStore implements AuthStore {
  private users = new Map<string, UserRecord>();
  private sessions = new Map<string, Pick<AdapterSession, "userId" | "expires">>();
  private accounts = new Map<string, AdapterAccount>();
  private verificationTokens = new Map<string, VerificationToken>();
  private roles = new Map<string, Role[]>();

  async healthCheck() {}

  async register(input: Registration) {
    const now = new Date();
    const user = this.insertUser({
      id: randomUUID(), name: input.name, email: input.email, emailVerified: null, passwordHash: input.passwordHash,
      isMinor: input.isMinor, createdAt: now, updatedAt: now,
    });
    this.roles.set(user.id, [input.role]);
    return accountRecord(user, [input.role]);
  }

  async createUser(user: AdapterUser) {
    const now = new Date();
    return adapterUser(this.insertUser({ ...user, passwordHash: null, isMinor: false, createdAt: now, updatedAt: now }));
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

  async unlinkAccount(provider: string, accountId: string) {
    this.accounts.delete(JSON.stringify([provider, accountId]));
  }

  async getAccount(userId: string) {
    const user = this.users.get(userId);
    return user ? accountRecord(user, this.roles.get(userId) ?? []) : null;
  }

  async createSession({ sessionToken, userId, expires }: AdapterSession) {
    this.sessions.set(hashSessionToken(sessionToken), { userId, expires });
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
    this.sessions.delete(hashSessionToken(token));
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
