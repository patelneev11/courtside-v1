import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { isIP } from "node:net";
import { dummyPasswordHash, hashPassword, verifyPassword } from "./auth/password.js";
import { createAuthRateLimiter, type AuthRateLimitOptions } from "./auth/rate-limit.js";
import {
  loginCsrfCookieName, loginCsrfMaxAge, matchesCsrfToken, openLoginCsrfToken, sealLoginCsrfToken,
  sessionCookieName, sessionCsrfToken, sessionMaxAge,
} from "./auth/session.js";
import { createCourtsideAuthAdapter } from "./db/adapter.js";
import { EmailAlreadyExists, type AuthStore } from "./db/types.js";
import { cookieToken, requireSession, sessionCookieToken } from "./middleware/auth.js";
import { ApiError, logIn, signUp, signupIsMinor } from "./schemas/auth.js";

type ApiOptions = { store: AuthStore; origin: string; authSecret: string; rateLimit?: AuthRateLimitOptions; trustProxy?: boolean };

function json(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

async function readJson(request: IncomingMessage) {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new ApiError("VALIDATION_ERROR");
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    bytes += chunk.length;
    if (bytes > 16 * 1024) throw new ApiError("VALIDATION_ERROR");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new ApiError("VALIDATION_ERROR");
  }
}

export function createApiServer({ store, origin, authSecret, rateLimit, trustProxy = false }: ApiOptions) {
  const adapter = createCourtsideAuthAdapter(store);
  const limit = createAuthRateLimiter(rateLimit);
  const limitCsrf = createAuthRateLimiter(rateLimit);
  const cookie = (token: string, maxAge: number) =>
    `${sessionCookieName}=${token}; Path=/api/v1; HttpOnly; SameSite=Lax; Secure; Max-Age=${maxAge}`;
  const bootstrapCookie = (value: string, maxAge: number) =>
    `${loginCsrfCookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=${maxAge}`;

  function requireCsrf(request: IncomingMessage, token: string | undefined) {
    if (request.headers.origin !== origin || !matchesCsrfToken(request.headers["x-csrf-token"], token)) {
      throw new ApiError("CSRF_INVALID");
    }
  }

  function rejectForeignOrigin(request: IncomingMessage) {
    if (request.headers.origin !== undefined && request.headers.origin !== origin) throw new ApiError("FORBIDDEN");
  }

  function clientIp(request: IncomingMessage) {
    const forwarded = trustProxy ? request.headers["x-forwarded-for"] : undefined;
    const proxyIp = typeof forwarded === "string" ? forwarded.slice(forwarded.lastIndexOf(",") + 1).trim() : "";
    return isIP(proxyIp) ? proxyIp : request.socket.remoteAddress ?? "unknown";
  }

  function enforceRateLimit(response: ServerResponse, retryAfter: number) {
    if (retryAfter) {
      response.setHeader("Retry-After", retryAfter);
      throw new ApiError("RATE_LIMITED");
    }
  }

  async function getAccount(userId: string) {
    const account = await store.getAccount(userId);
    if (!account) throw new ApiError("UNAUTHENTICATED");
    return account;
  }

  return createServer(async (request, response) => {
    const requestId = randomUUID();
    const method = request.method;
    let path: string | undefined;
    response.setHeader("Cache-Control", "no-store");
    try {
      const url = new URL(request.url ?? "/", origin);
      if (url.origin !== origin) throw new ApiError("NOT_FOUND");
      path = url.pathname;

      if (method === "GET" && path === "/api/v1/health") {
        try {
          await store.healthCheck();
        } catch {
          throw new ApiError("SERVICE_UNAVAILABLE");
        }
        return json(response, 200, { status: "ok" });
      }

      if (method === "POST" && path === "/api/v1/auth/signup") {
        if (sessionCookieToken(request) !== undefined && request.headers.origin !== origin) {
          throw new ApiError("CSRF_INVALID");
        }
        rejectForeignOrigin(request);
        const input = signUp.safeParse(await readJson(request));
        if (!input.success) throw new ApiError("VALIDATION_ERROR");
        const { name, email, password, role, dateOfBirth } = input.data;
        enforceRateLimit(response, limit(clientIp(request), email));
        const isMinor = signupIsMinor(dateOfBirth, role);
        const account = await store.register({
          name: name ?? null, email, passwordHash: await hashPassword(password), role, isMinor,
        });
        return json(response, 201, account);
      }

      if (method === "GET" && path === "/api/v1/auth/csrf") {
        if (request.headers.origin !== undefined && request.headers.origin !== origin) throw new ApiError("CSRF_INVALID");
        enforceRateLimit(response, limitCsrf(clientIp(request)));
        const csrfToken = randomBytes(32).toString("base64url");
        response.setHeader("Set-Cookie", bootstrapCookie(sealLoginCsrfToken(csrfToken, authSecret), loginCsrfMaxAge));
        return json(response, 200, { csrfToken });
      }

      if (method === "POST" && path === "/api/v1/auth/login") {
        const input = logIn.safeParse(await readJson(request));
        if (!input.success) throw new ApiError("VALIDATION_ERROR");
        const { email, password, transport } = input.data;
        if (transport === "cookie") {
          requireCsrf(request, openLoginCsrfToken(cookieToken(request, loginCsrfCookieName), authSecret));
        }
        else rejectForeignOrigin(request);
        enforceRateLimit(response, limit(clientIp(request), email));
        const record = await store.getUserByEmail(email);
        const valid = await verifyPassword(password, record?.passwordHash ?? dummyPasswordHash);
        if (!record?.passwordHash || !valid) throw new ApiError("INVALID_CREDENTIALS");
        const account = await getAccount(record.id);
        const sessionToken = randomBytes(32).toString("base64url");
        const { expires } = await adapter.createSession({
          sessionToken, userId: account.id, expires: new Date(Date.now() + sessionMaxAge * 1000),
        });
        const session = { account, expiresAt: expires, csrfToken: transport === "cookie" ? sessionCsrfToken(sessionToken) : null };
        if (transport === "bearer") return json(response, 200, { transport, session, accessToken: sessionToken });
        response.setHeader("Set-Cookie", [cookie(sessionToken, sessionMaxAge), bootstrapCookie("", 0)]);
        return json(response, 200, { transport, session });
      }

      if (method === "POST" && path === "/api/v1/auth/logout") {
        const { session } = await requireSession(request, adapter);
        const isCookieSession = request.headers.authorization === undefined;
        if (isCookieSession) requireCsrf(request, sessionCsrfToken(session.sessionToken));
        await adapter.deleteSession(session.sessionToken);
        if (isCookieSession) response.setHeader("Set-Cookie", cookie("", 0));
        response.writeHead(204).end();
        return;
      }

      if (method === "GET" && (path === "/api/v1/auth/session" || path === "/api/v1/me")) {
        const { user, session } = await requireSession(request, adapter);
        const account = await getAccount(user.id);
        if (path === "/api/v1/me") return json(response, 200, account);
        const csrfToken = request.headers.authorization === undefined ? sessionCsrfToken(session.sessionToken) : null;
        return json(response, 200, { account, expiresAt: session.expires, csrfToken });
      }

      throw new ApiError("NOT_FOUND");
    } catch (error) {
      const failure = error instanceof ApiError ? error : error instanceof EmailAlreadyExists
        ? new ApiError("EMAIL_IN_USE") : new ApiError("INTERNAL_ERROR");
      if (failure.status === 500) {
        const message = error instanceof Error ? error.message : "Unknown error";
        console.error("Unexpected API error", { method, path, requestId, message });
      }
      json(response, failure.status, { error: { code: failure.code, message: failure.message, details: {}, requestId } });
    }
  });
}
