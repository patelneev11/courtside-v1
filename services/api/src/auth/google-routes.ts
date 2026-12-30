import { createHash, createHmac, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import type { AccountRecord, AuthStore } from "../db/types.js";
import { cookieToken } from "../middleware/auth.js";
import { ApiError, email, signupIsMinor } from "../schemas/auth.js";
import type { GoogleCodeExchange, GoogleOAuth } from "./google-provider.js";
import { loginCsrfCookieName, matchesCsrfToken, openLoginCsrfToken } from "./session.js";

const stateCookie = "__Host-courtside-google-oauth";
const pendingCookie = "__Host-courtside-google-pending";
const stateMaxAge = 600;
const pendingMaxAge = 900;
const randomToken = () => randomBytes(32).toString("base64url");
const nonce = z.string().min(1).max(256);
const name = z.string().trim().min(1).max(100).refine((value) => !value.includes("\0"));
const code = z.string().min(1).max(2048);
const mobileInput = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("id_token"), idToken: z.string().min(1).max(8192), nonce }),
  z.strictObject({
    mode: z.literal("pkce"), code, codeVerifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
    redirectUri: z.string().max(2048).pipe(z.url()), nonce: nonce.optional(),
  }),
]);
const completion = {
  role: z.enum(["player", "coach"]), dateOfBirth: z.iso.date(), acceptedTerms: z.literal(true),
  termsVersion: z.string().optional(), name: name.optional(),
};
const pendingToken = z.string().min(1).max(4096);
const completionInput = z.discriminatedUnion("transport", [
  z.strictObject({ ...completion, transport: z.literal("cookie"), pendingToken: pendingToken.optional() }),
  z.strictObject({ ...completion, transport: z.literal("bearer"), pendingToken }),
]);
const statePayload = z.object({
  state: z.string(), nonce: z.string(), codeVerifier: z.string(), returnTo: z.string(), exp: z.int(),
});
const profilePayload = z.object({
  sub: z.string().regex(/^[!-~]{1,255}$/), email, name: name.nullable(), image: z.string().nullable(),
});
const pendingPayload = profilePayload.extend({ jti: z.string(), exp: z.int() });
const claimsPayload = z.object({
  iss: z.enum(["accounts.google.com", "https://accounts.google.com"]), aud: z.string(), exp: z.int(),
  sub: profilePayload.shape.sub, email, email_verified: z.boolean().optional(),
  nonce: z.string().optional(),
  name: z.unknown().optional(), picture: z.unknown().optional(),
});
type Profile = z.infer<typeof profilePayload>;
type Transport = z.infer<typeof completionInput>["transport"];
type Route = "start" | "callback" | "mobile" | "complete";

export function googleRoute(method: string | undefined, path: string): Route | undefined {
  if (method === "GET") {
    if (path === "/api/v1/auth/google/start") return "start";
    if (path === "/api/v1/auth/google/callback") return "callback";
  }
  if (method === "POST") {
    if (path === "/api/v1/auth/google/mobile") return "mobile";
    if (path === "/api/v1/auth/google/complete") return "complete";
  }
}

function safeReturnTo(params: URLSearchParams, origin: string) {
  const values = params.getAll("returnTo");
  if (!values.length) return "/";
  const [returnTo] = values;
  const isUnsafe = (value: string) => !value.startsWith("/") || value.startsWith("//") || /[\\\p{Cc}]/u.test(value);
  if (values.length !== 1 || returnTo.length > 512 || isUnsafe(returnTo)) throw new ApiError("VALIDATION_ERROR");
  try {
    const path = decodeURIComponent(returnTo.split(/[?#]/, 1)[0]);
    const url = new URL(returnTo, origin);
    const normalizedPath = new URL(path, origin).pathname;
    if (isUnsafe(path) || isUnsafe(url.pathname) || isUnsafe(normalizedPath) || path.includes("%")
      || url.origin !== origin || /^\/api(?:\/|$)/i.test(normalizedPath)) {
      throw new ApiError("VALIDATION_ERROR");
    }
    return url.pathname + url.search + url.hash;
  } catch {
    throw new ApiError("VALIDATION_ERROR");
  }
}

function flowCookie(key: string, value: string, maxAge: number) {
  return `${key}=${value}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=${maxAge}`;
}

function signature(kind: string, body: string, secret: string) {
  return createHmac("sha256", secret).update(`courtside:google:${kind}:${body}`).digest("base64url");
}

function seal(kind: string, payload: object, secret: string) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${signature(kind, body, secret)}`;
}

function open<T extends { exp: number }>(kind: string, token: string | undefined, secret: string, schema: z.ZodType<T>) {
  const parts = token && token.length <= 4096 && /^([\w-]+)\.([\w-]{43})$/.exec(token);
  if (!parts || !matchesCsrfToken(parts[2], signature(kind, parts[1], secret))) return;
  try {
    const result = schema.safeParse(JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")));
    if (result.success && result.data.exp > Date.now()) return result.data;
  } catch {
    return;
  }
}

function googleImage(input: unknown) {
  if (typeof input !== "string" || input.length > 512) return null;
  try {
    const url = new URL(input);
    if (url.protocol === "https:" && !url.username && !url.password && !url.port
      && url.hostname.endsWith(".googleusercontent.com")) return url.href;
  } catch {
    return null;
  }
  return null;
}

function redirect(response: ServerResponse, path: string) {
  response.writeHead(302, { Location: path }).end();
}

type Options = {
  store: AuthStore;
  webOrigin: string;
  authSecret: string;
  oauth: GoogleOAuth | null | undefined;
  readJson(request: IncomingMessage): Promise<unknown>;
  isTrustedOrigin(origin: string | undefined): boolean;
  requireCsrf(request: IncomingMessage, token: string | undefined): void;
  issueSession(account: AccountRecord, transport: Transport): Promise<{
    session: unknown; sessionToken: string;
  }>;
  sessionCookie(token: string, maxAge: number): string;
  sessionMaxAge: number;
  bootstrapCookie(token: string, maxAge: number): string;
  json(response: ServerResponse, status: number, body: unknown): void;
};

export function googleRoutes({
  store, webOrigin, authSecret, oauth, readJson, isTrustedOrigin, requireCsrf,
  issueSession, sessionCookie, sessionMaxAge, bootstrapCookie, json,
}: Options) {
  function redirectToWeb(response: ServerResponse, path: string) {
    return redirect(response, new URL(path, webOrigin).href);
  }

  async function identity(
    provider: GoogleOAuth, exchange: string | GoogleCodeExchange, audiences: string[],
    errorCode: "OAUTH_CODE_EXCHANGE_FAILED" | "GOOGLE_TOKEN_INVALID", expectedNonce?: string,
  ): Promise<Profile> {
    let claims: unknown;
    try {
      const token = typeof exchange === "string" ? exchange : await provider.exchangeCode(exchange);
      claims = await provider.verifyIdToken(token);
    } catch {
      throw new ApiError(errorCode);
    }
    const result = claimsPayload.safeParse(claims);
    if (!result.success || !audiences.includes(result.data.aud) || result.data.exp <= Date.now() / 1000
      || (expectedNonce !== undefined && !matchesCsrfToken(result.data.nonce, expectedNonce))) {
      throw new ApiError(errorCode);
    }
    const { sub, email, email_verified, name: displayName, picture } = result.data;
    if (email_verified !== true) throw new ApiError("GOOGLE_EMAIL_UNVERIFIED");
    return { sub, email, name: name.safeParse(displayName).data ?? null, image: googleImage(picture) };
  }

  async function resolve(profile: Profile) {
    const linked = await store.getUserByAccount("google", profile.sub);
    if (linked) return getAccount(linked.id);
    const existing = await store.getUserByEmail(profile.email);
    if (!existing) return null;
    if (!existing.emailVerified || !await store.linkGoogleAccount(existing.id, profile.email, profile.sub)) return false;
    return getAccount(existing.id);
  }

  async function getAccount(userId: string) {
    const account = await store.getAccount(userId);
    if (!account) throw new ApiError("UNAUTHENTICATED");
    return account;
  }

  function createPending(profile: Profile, transport: Transport) {
    const exp = Date.now() + pendingMaxAge * 1000;
    return {
      token: seal(`pending:${transport}`, { ...profile, jti: randomToken(), exp }, authSecret),
      expiresAt: new Date(exp),
    };
  }

  async function completeRegistration(request: IncomingMessage, response: ServerResponse) {
    const parsed = completionInput.safeParse(await readJson(request));
    if (!parsed.success) throw new ApiError("VALIDATION_ERROR");
    const input = parsed.data;
    const { transport } = input;
    if (transport === "cookie") {
      requireCsrf(request, openLoginCsrfToken(cookieToken(request, loginCsrfCookieName), authSecret));
    } else if (request.headers.origin !== undefined && !isTrustedOrigin(request.headers.origin)) {
      throw new ApiError("CSRF_INVALID");
    }
    const token = transport === "cookie" ? cookieToken(request, pendingCookie) : input.pendingToken;
    const pending = open(`pending:${transport}`, token, authSecret, pendingPayload);
    if (!pending || !token) throw new ApiError("PENDING_TOKEN_INVALID");
    const now = new Date();
    const isMinor = signupIsMinor(input.dateOfBirth, input.role, now);
    const account = await store.register({
      name: input.name ?? pending.name, email: pending.email, image: pending.image, passwordHash: null,
      emailVerified: now, ageScreenedAt: now, isMinor, role: input.role,
      google: { subject: pending.sub, pendingHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(pending.exp) },
    });
    const { session, sessionToken } = await issueSession(account, transport);
    if (transport === "cookie") response.setHeader("Set-Cookie", [
      flowCookie(pendingCookie, "", 0), sessionCookie(sessionToken, sessionMaxAge), bootstrapCookie("", 0),
    ]);
    return json(response, 201, { transport, session, ...(transport === "bearer" ? { accessToken: sessionToken } : {}) });
  }

  return async (route: Route, request: IncomingMessage, response: ServerResponse, params: URLSearchParams, limit: () => void) => {
    if (route === "complete") {
      limit();
      return completeRegistration(request, response);
    }
    if (route === "callback") {
      response.setHeader("Set-Cookie", flowCookie(stateCookie, "", 0));
      response.setHeader("Referrer-Policy", "no-referrer");
    }
    if (!oauth) throw new ApiError("GOOGLE_OAUTH_NOT_CONFIGURED");
    limit();
    const { config } = oauth;
    if (route === "start") {
      const returnTo = safeReturnTo(params, webOrigin);
      const state = randomToken();
      const nonce = randomToken();
      const codeVerifier = randomToken();
      const value = seal("state", { state, nonce, codeVerifier, returnTo, exp: Date.now() + stateMaxAge * 1000 }, authSecret);
      response.setHeader("Set-Cookie", flowCookie(stateCookie, value, stateMaxAge));
      const authorization = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      authorization.search = new URLSearchParams({
        client_id: config.clientId, redirect_uri: config.redirectUri, response_type: "code", scope: "openid email profile",
        state, nonce, code_challenge: createHash("sha256").update(codeVerifier).digest("base64url"),
        code_challenge_method: "S256", prompt: "select_account",
      }).toString();
      return redirect(response, authorization.href);
    }

    if (route === "callback") {
      const flow = open("state", cookieToken(request, stateCookie), authSecret, statePayload);
      const states = params.getAll("state");
      if (!flow || states.length !== 1 || !matchesCsrfToken(states[0], flow.state)
        || !await store.consumeGoogleState(createHash("sha256").update(flow.state).digest("hex"), new Date(flow.exp))) {
        throw new ApiError("OAUTH_STATE_INVALID");
      }
      const codes = params.getAll("code");
      if (params.has("error") || codes.length !== 1 || !code.safeParse(codes[0]).success) {
        throw new ApiError("OAUTH_CODE_EXCHANGE_FAILED");
      }
      const profile = await identity(oauth, { code: codes[0], codeVerifier: flow.codeVerifier, redirectUri: config.redirectUri },
        [config.clientId], "OAUTH_CODE_EXCHANGE_FAILED", flow.nonce);
      const account = await resolve(profile);
      if (account === false) return redirectToWeb(response, "/sign-in?error=ACCOUNT_LINK_REQUIRED");
      if (account) {
        const { sessionToken } = await issueSession(account, "cookie");
        response.appendHeader("Set-Cookie", sessionCookie(sessionToken, sessionMaxAge));
        return redirectToWeb(response, flow.returnTo);
      }
      response.appendHeader("Set-Cookie", flowCookie(pendingCookie, createPending(profile, "cookie").token, pendingMaxAge));
      const completionPath = "/auth/google/complete";
      return redirectToWeb(response, flow.returnTo === "/" ? completionPath
        : `${completionPath}?returnTo=${encodeURIComponent(flow.returnTo)}`);
    }

    if (request.headers.origin !== undefined && !isTrustedOrigin(request.headers.origin)) throw new ApiError("VALIDATION_ERROR");
    const parsed = mobileInput.safeParse(await readJson(request));
    if (!parsed.success) throw new ApiError("VALIDATION_ERROR");
    const input = parsed.data;
    let exchange: string | GoogleCodeExchange;
    let audiences = config.mobileClientIds;
    if (input.mode === "pkce") {
      const { code, codeVerifier, redirectUri } = input;
      const scheme = new URL(redirectUri).protocol;
      const nativeClientId = audiences.find((id) => id !== config.clientId
        && scheme === `${id.split(".").reverse().join(".").toLowerCase()}:`);
      const clientId = nativeClientId ?? config.clientId;
      audiences = [clientId];
      exchange = { code, codeVerifier, redirectUri, ...(nativeClientId ? { clientId } : {}) };
    } else {
      exchange = input.idToken;
    }
    const { sub, email, name, image } = await identity(oauth, exchange, audiences, "GOOGLE_TOKEN_INVALID", input.nonce);
    const account = await resolve({ sub, email, name, image });
    if (account === false) throw new ApiError("ACCOUNT_LINK_REQUIRED");
    if (account) {
      const { session, sessionToken } = await issueSession(account, "bearer");
      return json(response, 200, { transport: "bearer", session, accessToken: sessionToken });
    }
    const pending = createPending({ sub, email, name, image }, "bearer");
    return json(response, 202, {
      status: "pending_registration", pendingToken: pending.token, expiresAt: pending.expiresAt, prefill: { email, name, image },
    });
  };
}
