import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { authBasePath, createAuthHandler, sessionCookieName, sessionMaxAge } from "./auth/authjs.js";
import { dummyPasswordHash, hashPassword, verifyPassword } from "./auth/password.js";
import { createCourtsideAuthAdapter } from "./db/adapter.js";
import { adapterUser, EmailAlreadyExists, type AuthStore, type UserSession } from "./db/types.js";
import { requireAuth, requireRole } from "./middleware/auth.js";
import { openApi } from "./openapi.js";
import { ApiError, signIn, signUp } from "./schemas/auth.js";

type ApiOptions = { store: AuthStore; origin: string; secret: string };

const publicSession = ({ user, session }: UserSession) => ({
  user, session: { expires: session.expires.toISOString() },
});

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

const sessionExpiration = () => new Date(Date.now() + sessionMaxAge * 1000);

export function createApiServer({ store, origin, secret }: ApiOptions) {
  const adapter = createCourtsideAuthAdapter(store);
  const secure = new URL(origin).protocol === "https:";
  const nativeAuth = createAuthHandler(adapter, secret, secure);
  const cookie = (token: string, maxAge: number) =>
    `${sessionCookieName}=${token}; Path=/api/v1; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}; Max-Age=${maxAge}`;

  return createServer(async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    try {
      const method = request.method;
      const url = new URL(request.url ?? "/", origin);
      if (url.origin !== origin) throw new ApiError("NOT_FOUND");
      const path = url.pathname;
      if (method === "POST" && request.headers.origin && request.headers.origin !== origin) {
        throw new ApiError("FORBIDDEN");
      }

      if (method === "GET" && path === "/api/v1/health") return json(response, 200, { status: "ok" });
      if (method === "GET" && path === "/api/v1/openapi.json") return json(response, 200, openApi);

      if (method === "POST" && path === `${authBasePath}/signup`) {
        const input = signUp.safeParse(await readJson(request));
        if (!input.success) throw new ApiError("VALIDATION_ERROR");
        const { name, email, password, role } = input.data;
        const sessionToken = randomBytes(32).toString("base64url");
        const result = await store.register({
          name, email, passwordHash: await hashPassword(password), role, sessionToken, expires: sessionExpiration(),
        });
        response.setHeader("Set-Cookie", cookie(sessionToken, sessionMaxAge));
        return json(response, 201, { ...publicSession(result), roles: [role], sessionToken });
      }

      if (method === "POST" && path === `${authBasePath}/signin`) {
        const input = signIn.safeParse(await readJson(request));
        if (!input.success) throw new ApiError("VALIDATION_ERROR");
        const { email, password } = input.data;
        const record = await store.getUserByEmail(email);
        const valid = await verifyPassword(password, record?.passwordHash ?? dummyPasswordHash);
        if (!record?.passwordHash || !valid) throw new ApiError("INVALID_CREDENTIALS");
        const user = adapterUser(record);
        const roles = await store.getRoles(user.id);
        const sessionToken = randomBytes(32).toString("base64url");
        const session = await adapter.createSession({ sessionToken, userId: user.id, expires: sessionExpiration() });
        response.setHeader("Set-Cookie", cookie(sessionToken, sessionMaxAge));
        return json(response, 200, { ...publicSession({ user, session }), roles, sessionToken });
      }

      if (method === "POST" && path === `${authBasePath}/signout`) {
        const { session } = await requireAuth(request, adapter, store);
        await adapter.deleteSession(session.sessionToken);
        response.setHeader("Set-Cookie", cookie("", 0));
        response.writeHead(204).end();
        return;
      }

      if (method === "GET" && path === `${authBasePath}/session`) {
        const result = await requireAuth(request, adapter, store);
        return json(response, 200, { ...publicSession(result), roles: result.roles });
      }

      if (method === "GET" && path === "/api/v1/me") {
        const { user, roles } = await requireAuth(request, adapter, store);
        return json(response, 200, { user, roles });
      }

      const role = path.match(/^\/api\/v1\/roles\/(player|coach|admin)$/)?.[1];
      if (method === "GET" && (role === "player" || role === "coach" || role === "admin")) {
        const { roles } = await requireAuth(request, adapter, store);
        requireRole(roles, role);
        return json(response, 200, { allowed: true });
      }

      if (method === "GET" && [`${authBasePath}/csrf`, `${authBasePath}/providers`].includes(path)) {
        const headers = new Headers();
        if (request.headers.cookie) headers.set("cookie", request.headers.cookie);
        const result = await nativeAuth(new Request(url, { headers }));
        result.headers.forEach((value, name) => {
          if (name !== "set-cookie") response.setHeader(name, value);
        });
        const cookies = result.headers.getSetCookie();
        if (cookies.length) response.setHeader("Set-Cookie", cookies);
        response.writeHead(result.status).end(await result.text());
        return;
      }

      throw new ApiError("NOT_FOUND");
    } catch (error) {
      const failure = error instanceof ApiError ? error : error instanceof EmailAlreadyExists
        ? new ApiError("EMAIL_ALREADY_EXISTS") : new ApiError("INTERNAL_ERROR");
      json(response, failure.status, { error: { code: failure.code, message: failure.message } });
    }
  });
}
