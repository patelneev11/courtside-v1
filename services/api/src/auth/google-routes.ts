import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import type { AccountRecord, AuthStore, UserSession } from "../db/types.js";
import { cookieToken } from "../middleware/auth.js";
import { ApiError, email, signupIsMinor } from "../schemas/auth.js";
import type { GoogleCodeExchange, GoogleOAuth } from "./google-provider.js";
import { loginCsrfCookieName, matchesCsrfToken, openLoginCsrfToken, sessionCsrfToken } from "./session.js";

const stateCookie = "__Host-courtside-google-oauth";
const pendingCookie = "__Host-courtside-google-pending";
const credentialMaxAge = 600;
const pendingTokenMaxLength = 2048;
const randomToken = () => randomBytes(32).toString("base64url");
const nonce = z.string().min(1).max(256);
const name = z.string().trim().min(1).max(100).refine((value) => !value.includes("\0"));
const code = z.string().min(1).max(2048);
const platform = z.enum(["ios", "android"]);
const intent = z.enum(["signin", "link"]).default("signin");
const mobileStartInput = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("id_token"), platform, intent }),
  z.strictObject({ mode: z.literal("pkce"), platform: z.literal("ios"), intent }),
]);
const redirectUri = z.url();
const mobileInput = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("id_token"), platform, idToken: z.string().min(1).max(4096), nonce }),
  z.strictObject({
    mode: z.literal("pkce"), platform: z.literal("ios"), code, codeVerifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
    redirectUri: z.string().refine((value) => !/[\s\p{Cc}]/u.test(value) && redirectUri.safeParse(value).success),
    nonce,
  }),
]);
const completion = {
  role: z.enum(["player", "coach"]), dateOfBirth: z.iso.date(), acceptedTerms: z.literal(true),
  termsVersion: z.string().min(1).max(64), name: z.string().max(120).refine((value) => !value.includes("\0")).optional(),
};
const pendingToken = z.string().min(1).max(pendingTokenMaxLength);
const completionInput = z.discriminatedUnion("transport", [
  z.strictObject({ ...completion, transport: z.literal("cookie"), pendingToken: pendingToken.optional() }),
  z.strictObject({ ...completion, transport: z.literal("bearer"), pendingToken }),
]);
const statePayload = z.object({
  state: z.string(), nonce: z.string(), codeVerifier: z.string(), returnTo: z.string(), exp: z.int(),
  linkUserId: z.string().optional(),
});
const profilePayload = z.object({
  sub: z.string().regex(/^[!-~]{1,255}$/), email, name: name.nullable(), image: z.string().nullable(),
});
const pendingPayload = profilePayload.extend({ exp: z.int() });
const claimsPayload = z.object({
  iss: z.enum(["accounts.google.com", "https://accounts.google.com"]), aud: z.string(), exp: z.int(),
  sub: profilePayload.shape.sub, email, email_verified: z.boolean().optional(),
  nonce: z.string().optional(),
  iat: z.int().optional(), jti: z.string().min(1).optional(),
  name: z.unknown().optional(), picture: z.unknown().optional(),
});
type Profile = z.infer<typeof profilePayload>;
type Transport = z.infer<typeof completionInput>["transport"];
type Route = "start" | "callback" | "mobileStart" | "mobile" | "link" | "complete";
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
type MobileFlow = Pick<z.infer<typeof mobileStartInput>, "platform" | "mode">;
const mobileBinding = ({ platform, mode }: MobileFlow, linkUserId?: string) =>
  `courtside:google:mobile:${platform}:${mode}:${linkUserId === undefined ? "signin" : `link:${linkUserId}`}`;

export function googleRoute(method: string | undefined, path: string): Route | undefined {
  if (method === "GET") {
    if (path === "/api/v1/auth/google/start") return "start";
    if (path === "/api/v1/auth/google/callback") return "callback";
  }
  if (method === "POST") {
    if (path === "/api/v1/auth/google/mobile/start") return "mobileStart";
    if (path === "/api/v1/auth/google/mobile") return "mobile";
    if (path === "/api/v1/auth/google/link") return "link";
    if (path === "/api/v1/auth/google/complete") return "complete";
  }
}

function safeReturnTo(params: URLSearchParams, origin: string, defaultPath: string) {
  const values = params.getAll("returnTo");
  if (!values.length) return defaultPath;
  const [returnTo] = values;
  const isUnsafe = (value: string) => !value.startsWith("/") || value.startsWith("//") || /[\\\p{Cc}]/u.test(value);
  if (values.length !== 1 || returnTo.length > 2048 || isUnsafe(returnTo)) throw new ApiError("VALIDATION_ERROR");
  try {
    const path = decodeURIComponent(returnTo.split(/[?#]/, 1)[0]);
    const url = new URL(returnTo, origin);
    const normalizedPath = new URL(path, origin).pathname;
    if (isUnsafe(path) || isUnsafe(url.pathname) || isUnsafe(normalizedPath) || path.includes("%")
      || url.origin !== origin || /^\/api(?:\/|$)/i.test(normalizedPath)) {
      throw new ApiError("VALIDATION_ERROR");
    }
    return returnTo;
  } catch {
    throw new ApiError("VALIDATION_ERROR");
  }
}

function flowCookie(key: string, value: string, maxAge: number) {
  return `${key}=${value}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=${maxAge}`;
}

function seal(kind: string, payload: object, key: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(kind));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
}

function open<T extends { exp: number }>(kind: string, token: string | undefined, key: Buffer, schema: z.ZodType<T>) {
  if (!token || token.length > 4000 || !/^[\w-]+$/.test(token)) return;
  try {
    const raw = Buffer.from(token, "base64url");
    if (raw.length <= 28 || raw.toString("base64url") !== token) return;
    const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
    decipher.setAAD(Buffer.from(kind));
    decipher.setAuthTag(raw.subarray(12, 28));
    const payload = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
    const result = schema.safeParse(JSON.parse(payload.toString("utf8")));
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
  requireSession(request: IncomingMessage): Promise<UserSession>;
  termsVersion?: string;
  issueSession(account: AccountRecord, transport: Transport, googleSubject: string): Promise<{
    session: unknown; sessionToken: string;
  }>;
  sessionCookie(token: string, maxAge: number): string;
  sessionMaxAge: number;
  bootstrapCookie(token: string, maxAge: number): string;
  json(response: ServerResponse, status: number, body: unknown): void;
};

export function googleRoutes({
  store, webOrigin, authSecret, oauth, readJson, isTrustedOrigin, requireCsrf, requireSession, termsVersion,
  issueSession, sessionCookie, sessionMaxAge, bootstrapCookie, json,
}: Options) {
  const credentialKey = createHash("sha256").update("courtside-google-oauth\0").update(authSecret).digest();

  function redirectToWeb(response: ServerResponse, path: string) {
    return redirect(response, new URL(path, webOrigin).href);
  }

  async function linkUser(request: IncomingMessage, cookieOnly = false) {
    if (cookieOnly && request.headers.authorization !== undefined) throw new ApiError("UNAUTHENTICATED");
    const { user, session } = await requireSession(request);
    if (!cookieOnly && request.headers.authorization === undefined) requireCsrf(request, sessionCsrfToken(session.sessionToken));
    return user.id;
  }

  function mobileAudience(provider: GoogleOAuth, { mode, platform }: MobileFlow) {
    const ios = provider.config.mobile.ios;
    const audience = mode === "pkce" ? ios?.redirectUris.length && ios.clientId : provider.config.mobile.idTokenAudiences[platform];
    if (!audience) throw new ApiError("GOOGLE_OAUTH_NOT_CONFIGURED");
    return audience;
  }

  async function identity(
    provider: GoogleOAuth, exchange: string | GoogleCodeExchange, audience: string, expectedNonce: string,
  ) {
    let token: string;
    try {
      token = typeof exchange === "string" ? exchange : await provider.exchangeCode(exchange);
    } catch (error) {
      if (error instanceof ApiError && error.code === "GOOGLE_OAUTH_UNAVAILABLE") throw error;
      throw new ApiError("OAUTH_CODE_EXCHANGE_FAILED");
    }
    let claims: unknown;
    try {
      claims = await provider.verifyIdToken(token);
    } catch (error) {
      if (error instanceof ApiError && error.code === "GOOGLE_OAUTH_UNAVAILABLE") throw error;
      throw new ApiError("GOOGLE_TOKEN_INVALID");
    }
    const result = claimsPayload.safeParse(claims);
    if (!result.success || result.data.aud !== audience || result.data.exp <= Date.now() / 1000
      || !matchesCsrfToken(result.data.nonce, expectedNonce)) {
      throw new ApiError("GOOGLE_TOKEN_INVALID");
    }
    const { sub, email, email_verified, name: displayName, picture } = result.data;
    if (email_verified !== true) throw new ApiError("GOOGLE_EMAIL_UNVERIFIED");
    const profile: Profile = { sub, email, name: name.safeParse(displayName).data ?? null, image: googleImage(picture) };
    return { profile, claims: result.data };
  }

  async function resolve(profile: Profile) {
    const linked = await store.getUserByAccount("google", profile.sub);
    if (linked) return getAccount(linked.id);
    return await store.getUserByEmail(profile.email) ? false : null;
  }

  async function getAccount(userId: string) {
    const account = await store.getAccount(userId);
    if (!account) throw new ApiError("UNAUTHENTICATED");
    return account;
  }

  function createPending(profile: Profile, transport: Transport) {
    const exp = Date.now() + credentialMaxAge * 1000;
    const kind = `pending:${transport}`;
    const token = seal(kind, { ...profile, exp }, credentialKey);
    return { token: token.length <= pendingTokenMaxLength ? token
      : seal(kind, { ...profile, name: null, image: null, exp }, credentialKey), expiresAt: new Date(exp) };
  }

  async function completeRegistration(request: IncomingMessage, response: ServerResponse) {
    const parsed = completionInput.safeParse(await readJson(request));
    if (!parsed.success) throw new ApiError("VALIDATION_ERROR");
    const input = parsed.data;
    if (input.termsVersion !== termsVersion) throw new ApiError("VALIDATION_ERROR");
    const { transport } = input;
    if (transport === "cookie") {
      requireCsrf(request, openLoginCsrfToken(cookieToken(request, loginCsrfCookieName), authSecret));
    } else if (request.headers.origin !== undefined && !isTrustedOrigin(request.headers.origin)) {
      throw new ApiError("CSRF_INVALID");
    }
    const token = transport === "cookie" ? cookieToken(request, pendingCookie) : input.pendingToken;
    const pending = open(`pending:${transport}`, token, credentialKey, pendingPayload);
    if (!pending || !token) throw new ApiError("PENDING_TOKEN_INVALID");
    const now = new Date();
    const registration = { subject: pending.sub, pendingHash: digest(token), expiresAt: new Date(pending.exp) };
    let isMinor: boolean;
    try {
      isMinor = signupIsMinor(input.dateOfBirth, input.role, now);
    } catch (error) {
      if (error instanceof ApiError && (error.code === "AGE_INELIGIBLE" || error.code === "ROLE_INELIGIBLE")) {
        if (!await store.revokeGoogleRegistration(registration.pendingHash, registration.expiresAt)) {
          throw new ApiError("PENDING_TOKEN_INVALID");
        }
        if (transport === "cookie") response.setHeader("Set-Cookie", flowCookie(pendingCookie, "", 0));
      }
      throw error;
    }
    const account = await store.register({
      name: input.name?.trim() || pending.name, email: pending.email, image: pending.image, passwordHash: null,
      emailVerified: now, ageScreenedAt: now, isMinor, role: input.role,
      google: registration,
      terms: { version: input.termsVersion, acceptedAt: now },
    });
    const { session, sessionToken } = await issueSession(account, transport, pending.sub);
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
    const web = oauth.config.web;
    if ((route === "start" || route === "callback") && !web) throw new ApiError("GOOGLE_OAUTH_NOT_CONFIGURED");
    limit();
    if (route === "start" && web) {
      const intents = params.getAll("intent");
      const parsed = intent.safeParse(intents[0]);
      if (intents.length > 1 || !parsed.success) throw new ApiError("VALIDATION_ERROR");
      const linkUserId = parsed.data === "link" ? await linkUser(request, true) : undefined;
      const returnTo = safeReturnTo(params, webOrigin, linkUserId ? "/settings/account?linked=google" : "/");
      const state = randomToken();
      const nonce = randomToken();
      const codeVerifier = randomToken();
      const value = seal("state", { state, nonce, codeVerifier, returnTo, linkUserId, exp: Date.now() + credentialMaxAge * 1000 }, credentialKey);
      if (value.length > 4000) throw new ApiError("VALIDATION_ERROR");
      response.setHeader("Set-Cookie", flowCookie(stateCookie, value, credentialMaxAge));
      const authorization = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      authorization.search = new URLSearchParams({
        client_id: web.clientId, redirect_uri: web.redirectUri, response_type: "code", scope: "openid email profile",
        state, nonce, code_challenge: createHash("sha256").update(codeVerifier).digest("base64url"),
        code_challenge_method: "S256", prompt: "select_account",
      }).toString();
      return redirect(response, authorization.href);
    }

    if (route === "callback" && web) {
      const flow = open("state", cookieToken(request, stateCookie), credentialKey, statePayload);
      const states = params.getAll("state");
      if (!flow || states.length !== 1 || !matchesCsrfToken(states[0], flow.state)
        || !await store.consumeGoogleState(digest(flow.state), new Date(flow.exp))) {
        throw new ApiError("OAUTH_STATE_INVALID");
      }
      if (flow.linkUserId && flow.linkUserId !== await linkUser(request, true)) throw new ApiError("UNAUTHENTICATED");
      const codes = params.getAll("code");
      const errors = params.getAll("error");
      if (codes.length === 0 && errors.length === 1 && errors[0] === "access_denied") {
        return redirectToWeb(response, "/sign-in?error=OAUTH_CANCELLED");
      }
      if (params.has("error") || codes.length !== 1 || !code.safeParse(codes[0]).success) {
        throw new ApiError("OAUTH_CODE_EXCHANGE_FAILED");
      }
      const { profile } = await identity(oauth, { code: codes[0], codeVerifier: flow.codeVerifier, redirectUri: web.redirectUri },
        web.clientId, flow.nonce);
      if (flow.linkUserId) {
        const attached = await store.attachGoogleSubject(flow.linkUserId, profile.sub);
        return redirectToWeb(response, attached ? flow.returnTo : "/settings/account?error=GOOGLE_ALREADY_LINKED");
      }
      const account = await resolve(profile);
      if (account === false) return redirectToWeb(response, "/sign-in?error=ACCOUNT_LINK_REQUIRED");
      if (account) {
        const { sessionToken } = await issueSession(account, "cookie", profile.sub);
        response.appendHeader("Set-Cookie", sessionCookie(sessionToken, sessionMaxAge));
        return redirectToWeb(response, flow.returnTo);
      }
      response.appendHeader("Set-Cookie", flowCookie(pendingCookie, createPending(profile, "cookie").token, credentialMaxAge));
      return redirectToWeb(response, "/auth/google/complete");
    }

    if (route === "mobileStart") {
      const parsed = mobileStartInput.safeParse(await readJson(request));
      if (!parsed.success) throw new ApiError("VALIDATION_ERROR");
      const linkUserId = parsed.data.intent === "link" ? await linkUser(request) : undefined;
      if (request.headers.origin !== undefined && !isTrustedOrigin(request.headers.origin)) throw new ApiError("VALIDATION_ERROR");
      mobileAudience(oauth, parsed.data);
      const nonce = randomToken();
      const expiresAt = new Date(Date.now() + credentialMaxAge * 1000);
      await store.createGoogleMobileNonce(mobileBinding(parsed.data, linkUserId), digest(nonce), expiresAt);
      return json(response, 200, { nonce, expiresAt });
    }
    const linkUserId = route === "link" ? await linkUser(request) : undefined;
    if (request.headers.origin !== undefined && !isTrustedOrigin(request.headers.origin)) throw new ApiError("VALIDATION_ERROR");
    const parsed = mobileInput.safeParse(await readJson(request));
    if (!parsed.success) throw new ApiError("VALIDATION_ERROR");
    const input = parsed.data;
    const audience = mobileAudience(oauth, input);
    if (input.mode === "pkce" && !oauth.config.mobile.ios?.redirectUris.includes(input.redirectUri)) throw new ApiError("VALIDATION_ERROR");
    const binding = mobileBinding(input, linkUserId);
    const nonceHash = digest(input.nonce);
    if (!await store.checkGoogleMobileNonce(binding, nonceHash, input.mode === "pkce" ? digest(input.code) : undefined)) {
      throw new ApiError("GOOGLE_TOKEN_INVALID");
    }
    const exchange = input.mode === "pkce"
      ? { code: input.code, codeVerifier: input.codeVerifier, redirectUri: input.redirectUri, platform: input.platform }
      : input.idToken;
    const { profile, claims } = await identity(oauth, exchange, audience, input.nonce);
    const now = Math.floor(Date.now() / 1000);
    const tokenExpiry = new Date(claims.exp * 1000);
    if (claims.iat === undefined || claims.iat > now || claims.iat < now - credentialMaxAge || claims.iat >= claims.exp
      || !Number.isFinite(tokenExpiry.getTime())) {
      throw new ApiError("GOOGLE_TOKEN_INVALID");
    }
    const tokenHash = digest(JSON.stringify(claims.jti ? ["jti", claims.jti] : ["claims", claims.sub, input.nonce, claims.iat]));
    if (!await store.consumeGoogleMobileNonce(binding, nonceHash, tokenHash, tokenExpiry)) {
      throw new ApiError("GOOGLE_TOKEN_INVALID");
    }
    if (linkUserId) {
      if (!await store.attachGoogleSubject(linkUserId, profile.sub)) throw new ApiError("GOOGLE_ALREADY_LINKED");
      return response.writeHead(204).end();
    }
    const account = await resolve(profile);
    if (account === false) throw new ApiError("ACCOUNT_LINK_REQUIRED");
    if (account) {
      const { session, sessionToken } = await issueSession(account, "bearer", profile.sub);
      return json(response, 200, { transport: "bearer", session, accessToken: sessionToken });
    }
    const { email, name, image } = profile;
    const pending = createPending(profile, "bearer");
    return json(response, 202, {
      status: "pending_registration", pendingToken: pending.token, expiresAt: pending.expiresAt, prefill: { email, name, image },
    });
  };
}
