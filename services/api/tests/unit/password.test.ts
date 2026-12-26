import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../../src/auth/password.js";

describe("scrypt passwords", () => {
  it("uses unique salts and verifies the correct password", async () => {
    const password = "long test passphrase";
    const first = await hashPassword(password);
    expect(first).not.toContain(password);
    expect(first).not.toBe(await hashPassword(password));
    expect(await verifyPassword(password, first)).toBe(true);
    expect(await verifyPassword("wrong password", first)).toBe(false);
  });

  it("fails closed on empty or malformed hashes", async () => {
    expect(await verifyPassword("password", "")).toBe(false);
    expect(await verifyPassword("password", "scrypt:bad:hash")).toBe(false);
  });
});
