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

function signLoginCsrf(value: string, secret: string) {
  return createHmac("sha256", secret).update(`courtside:login-csrf:${value}`).digest("base64url");
}

export function sealLoginCsrfToken(token: string, secret: string) {
  const value = `${token}.${Date.now() + loginCsrfMaxAge * 1000}`;
  return `${value}.${signLoginCsrf(value, secret)}`;
}

export function openLoginCsrfToken(cookie: string | undefined, secret: string) {
  const match = /^([\w-]{43})\.(\d+)\.([\w-]{43})$/.exec(cookie ?? "");
  if (!match) return;
  const [, token, expiry, signature] = match;
  if (Number(expiry) <= Date.now()) return;
  if (matchesCsrfToken(signature, signLoginCsrf(`${token}.${expiry}`, secret))) return token;
}

export function matchesCsrfToken(received: string | string[] | undefined, expected: string | undefined) {
  if (typeof received !== "string" || !expected) return false;
  const actual = Buffer.from(received);
  const target = Buffer.from(expected);
  return actual.length === target.length && timingSafeEqual(actual, target);
}
