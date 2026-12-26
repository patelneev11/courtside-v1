import type { IncomingMessage } from "node:http";
import { sessionCookieName } from "../auth/session.js";
import type { createCourtsideAuthAdapter } from "../db/adapter.js";
import type { Role } from "../db/types.js";
import { ApiError } from "../schemas/auth.js";

type AuthAdapter = ReturnType<typeof createCourtsideAuthAdapter>;

export function cookieToken(request: IncomingMessage, name: string) {
  return request.headers.cookie?.split(";").map((cookie) => cookie.trim())
    .find((cookie) => cookie.startsWith(`${name}=`))?.slice(name.length + 1);
}

export function sessionCookieToken(request: IncomingMessage) {
  return cookieToken(request, sessionCookieName);
}

export async function requireSession(request: IncomingMessage, adapter: AuthAdapter) {
  const header = request.headers.authorization;
  const token = header !== undefined
    ? /^Bearer ([A-Za-z0-9_-]+)$/i.exec(header)?.[1]
    : sessionCookieToken(request);
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw new ApiError("UNAUTHENTICATED");
  const result = await adapter.getSessionAndUser(token);
  if (!result || result.session.expires.getTime() <= Date.now()) throw new ApiError("UNAUTHENTICATED");
  return result;
}

export function requireRole(roles: Role[], role: Role) {
  if (!roles.includes(role)) throw new ApiError("FORBIDDEN");
}
