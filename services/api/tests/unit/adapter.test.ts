import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createCourtsideAuthAdapter } from "../../src/db/adapter.js";
import { MemoryAuthStore } from "../../src/db/memory-store.js";

describe("Auth.js adapter", () => {
  it("stores users, maps Auth.js fields, and returns null for unknown users", async () => {
    const adapter = createCourtsideAuthAdapter(new MemoryAuthStore());
    const user = await adapter.createUser({
      id: "7bc178d8-79ea-447d-ba32-751e62bbaf1b", name: "Ada",
      email: "ada@example.test", emailVerified: new Date(), image: null,
    });
    expect(await adapter.getUser(user.id)).toEqual(user);
    expect(await adapter.getUserByEmail("ada@example.test")).toEqual(user);
    expect(await adapter.getUserByEmail("missing@example.test")).toBeNull();
    expect(await adapter.getUser("missing")).toBeNull();
    expect(user).not.toHaveProperty("passwordHash");
    expect(await adapter.updateUser({ id: user.id, name: null })).toEqual({ ...user, name: null });
    await expect(adapter.updateUser({ id: "missing" })).rejects.toThrow("User not found");
  });

  it("finds a user by an account only while the account is linked", async () => {
    const adapter = createCourtsideAuthAdapter(new MemoryAuthStore());
    const user = await adapter.createUser({
      id: "7bc178d8-79ea-447d-ba32-751e62bbaf1b", email: "ada@example.test", emailVerified: null,
    });
    const key = { provider: "test-provider", providerAccountId: "ada" };
    expect(await adapter.getUserByAccount(key)).toBeNull();
    await adapter.linkAccount({ ...key, type: "oauth", userId: user.id });
    expect(await adapter.getUserByAccount(key)).toEqual(user);
    await adapter.unlinkAccount(key);
    expect(await adapter.getUserByAccount(key)).toBeNull();
  });

  it("creates, reads, updates, and deletes database sessions", async () => {
    const store = new MemoryAuthStore();
    const adapter = createCourtsideAuthAdapter(store);
    const user = await adapter.createUser({
      id: "7bc178d8-79ea-447d-ba32-751e62bbaf1b", email: "ada@example.test",
      emailVerified: null,
    });
    const session = { sessionToken: "test-token", userId: user.id, expires: new Date(Date.now() + 30_000) };
    expect(await adapter.createSession(session)).toEqual(session);
    const digest = createHash("sha256").update(session.sessionToken).digest("hex");
    expect([...store["sessions"].keys()]).toEqual([digest]);
    expect(store["sessions"].get(digest)).not.toHaveProperty("sessionToken");
    expect(await adapter.getSessionAndUser(session.sessionToken)).toEqual({ session, user });
    expect(await adapter.getSessionAndUser(digest)).toBeNull();
    const expires = new Date(Date.now() + 60_000);
    expect(await adapter.updateSession({ sessionToken: session.sessionToken, expires }))
      .toEqual({ ...session, expires });
    expect([...store["sessions"].keys()]).toEqual([digest]);
    expect(store["sessions"].get(digest)).not.toHaveProperty("sessionToken");
    expect(await adapter.updateSession({ sessionToken: "missing", expires })).toBeNull();
    await adapter.deleteSession(session.sessionToken);
    expect(await adapter.getSessionAndUser(session.sessionToken)).toBeNull();
  });

  it("consumes a verification token only once and only for its identifier", async () => {
    const adapter = createCourtsideAuthAdapter(new MemoryAuthStore());
    const token = { identifier: "ada@example.test", token: "verification", expires: new Date() };
    expect(await adapter.createVerificationToken(token)).toEqual(token);
    expect(await adapter.useVerificationToken({ ...token, identifier: "other@example.test" })).toBeNull();
    expect(await adapter.useVerificationToken(token)).toEqual(token);
    expect(await adapter.useVerificationToken(token)).toBeNull();
  });
});
