import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const sessionCookieName = "__Secure-authjs.session-token";
export const sessionMaxAge = 30 * 24 * 60 * 60;
export const loginCsrfCookieName = "__Host-courtside-login-csrf";
export const loginCsrfMaxAge = 5 * 60;

export function hashSessionToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function sessionCsrfToken(sessionToken: string) {
  return createHmac("sha256", sessionToken).update("courtside:session-csrf").digest("base64url");
}

export function matchesCsrfToken(received: string | string[] | undefined, expected: string | undefined) {
  if (typeof received !== "string" || !expected) return false;
  const actual = Buffer.from(received);
  const target = Buffer.from(expected);
  return actual.length === target.length && timingSafeEqual(actual, target);
}
