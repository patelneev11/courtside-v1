import type { IncomingMessage } from "node:http";
import { sessionCookieName } from "../auth/authjs.js";
import type { createCourtsideAuthAdapter } from "../db/adapter.js";
import type { AuthStore, Role } from "../db/types.js";
import { ApiError } from "../schemas/auth.js";

type AuthAdapter = ReturnType<typeof createCourtsideAuthAdapter>;

async function authenticateSession(request: IncomingMessage, adapter: AuthAdapter) {
  const header = request.headers.authorization;
  const token = header !== undefined
    ? /^Bearer ([A-Za-z0-9_-]+)$/i.exec(header)?.[1]
    : request.headers.cookie?.split(";").map((cookie) => cookie.trim())
        .find((cookie) => cookie.startsWith(`${sessionCookieName}=`))?.slice(sessionCookieName.length + 1);
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const result = await adapter.getSessionAndUser(token);
  return result && result.session.expires.getTime() > Date.now() ? result : null;
}

export async function requireAuth(request: IncomingMessage, adapter: AuthAdapter, store: AuthStore) {
  const result = await authenticateSession(request, adapter);
  if (!result) throw new ApiError("UNAUTHORIZED");
  return { ...result, roles: await store.getRoles(result.user.id) };
}

export function requireRole(roles: Role[], role: Role) {
  if (!roles.includes(role) && !roles.includes("admin")) throw new ApiError("FORBIDDEN");
}
