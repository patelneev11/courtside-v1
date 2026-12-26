import { createHash } from "node:crypto";

export const sessionCookieName = "__Secure-authjs.session-token";
export const sessionMaxAge = 30 * 24 * 60 * 60;

export function hashSessionToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}
