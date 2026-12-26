import { Auth, type AuthConfig } from "@auth/core";
import type { createCourtsideAuthAdapter } from "../db/adapter.js";

export const authBasePath = "/api/v1/auth";
export const sessionCookieName = "authjs.session-token";
export const sessionMaxAge = 30 * 24 * 60 * 60;

export function createAuthHandler(adapter: ReturnType<typeof createCourtsideAuthAdapter>, secret: string, secure: boolean) {
  const config = {
    adapter,
    basePath: authBasePath,
    secret,
    trustHost: true,
    // Auth.js Credentials requires JWT sessions; the REST endpoints use this adapter for database sessions.
    providers: [],
    session: { strategy: "database", maxAge: sessionMaxAge },
    cookies: {
      sessionToken: {
        name: sessionCookieName,
        options: { httpOnly: true, sameSite: "lax", path: "/api/v1", secure },
      },
    },
  } satisfies AuthConfig;
  return (request: Request) => Auth(request, config);
}
