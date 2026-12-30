import { createHash, createHmac, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import type { AccountRecord, AuthStore } from "../db/types.js";
import { cookieToken } from "../middleware/auth.js";
import { ApiError, email, signupIsMinor } from "../schemas/auth.js";
import type { GoogleOAuth } from "./google-provider.js";
import { matchesCsrfToken } from "./session.js";

const stateCookie = "__Host-courtside-google-oauth";
const onboardingCookie = "__Host-courtside-google-onboarding";
const defaultWebNext = "/home";
const stateMaxAge = 600;
const onboardingMaxAge = 900;
const randomToken = () => randomBytes(32).toString("base64url");
const nonce = z.string().min(1).max(256);
const name = z.string().trim().min(1).max(100).refine((value) => !value.includes("\0"));
const code = z.string().min(1).max(2048);
const mobileInput = z.union([
  z.strictObject({ idToken: z.string().min(1).max(8192), nonce: nonce.optional() }),
  z.strictObject({
    code, codeVerifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
    redirectUri: z.string().min(1).max(2048), nonce: nonce.optional(),
  }),
]);
const completion = {
  role: z.enum(["player", "coach"]), dateOfBirth: z.iso.date(), acceptTerms: z.literal(true), name: name.optional(),
};
const completionInput = z.discriminatedUnion("transport", [
  z.strictObject({ ...completion, transport: z.literal("cookie") }),
  z.strictObject({ ...completion, transport: z.literal("bearer"), onboardingToken: z.string().min(1).max(4096) }),
]);
const statePayload = z.object({
  state: z.string(), nonce: z.string(), codeVerifier: z.string(), next: z.string(), exp: z.int(),
});
const profilePayload = z.object({
  sub: z.string().regex(/^[!-~]{1,255}$/), email, name: name.nullable(), image: z.string().nullable(),
});
const onboardingPayload = profilePayload.extend({ next: z.string(), exp: z.int() });
const claimsPayload = z.object({
  iss: z.enum(["accounts.google.com", "https://accounts.google.com"]), aud: z.string(), exp: z.int(),
  sub: profilePayload.shape.sub, email, email_verified: z.boolean().optional(),
  nonce: z.string().optional(), hd: z.string().optional(),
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

function safeNext(params: URLSearchParams, origin: string) {
  const values = params.getAll("next");
  if (!values.length) return defaultWebNext;
  const [next] = values;
  const isUnsafe = (value: string) => !value.startsWith("/") || value.startsWith("//") || /[\\\p{Cc}]/u.test(value);
  if (values.length !== 1 || next.length > 512 || isUnsafe(next)) throw new ApiError("VALIDATION_ERROR");
  try {
    const path = decodeURIComponent(next.split(/[?#]/, 1)[0]);
    const url = new URL(next, origin);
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
  rejectForeignOrigin(request: IncomingMessage): void;
  issueSession(account: AccountRecord, transport: Transport): Promise<{
    session: unknown; sessionToken: string;
  }>;
  sessionCookie(token: string, maxAge: number): string;
  sessionMaxAge: number;
  json(response: ServerResponse, status: number, body: unknown): void;
};

export function googleRoutes({
  store, webOrigin, authSecret, oauth, readJson, isTrustedOrigin, rejectForeignOrigin,
  issueSession, sessionCookie, sessionMaxAge, json,
}: Options) {
  function redirectToWeb(response: ServerResponse, path: string) {
    return redirect(response, new URL(path, webOrigin).href);
  }

  async function identity(token: string, audiences: string[], expectedNonce?: string) {
    const result = claimsPayload.safeParse(await oauth!.verifyIdToken(token));
    if (!result.success || !audiences.includes(result.data.aud) || result.data.exp <= Date.now() / 1000
      || (expectedNonce !== undefined && !matchesCsrfToken(result.data.nonce, expectedNonce))) {
      throw new ApiError("OAUTH_TOKEN_INVALID");
    }
    const claims = result.data;
    if (claims.email_verified !== true) throw new ApiError("OAUTH_EMAIL_UNVERIFIED");
    const domain = claims.email.split("@")[1];
    return {
      profile: { sub: claims.sub, email: claims.email, name: name.safeParse(claims.name).data ?? null, image: googleImage(claims.picture) },
      authoritativeEmail: domain === "gmail.com" || claims.hd?.toLowerCase() === domain,
    };
  }

  async function resolve(profile: Profile, authoritativeEmail: boolean) {
    const linked = await store.getUserByAccount("google", profile.sub);
    if (linked) return getAccount(linked.id);
    const existing = await store.getUserByEmail(profile.email);
    if (!existing) return null;
    if (!authoritativeEmail || !existing.emailVerified || !await store.linkGoogleAccount(existing.id, profile.email, profile.sub)) {
      throw new ApiError("OAUTH_LINK_REQUIRED");
    }
    return getAccount(existing.id);
  }

  async function getAccount(userId: string) {
    const account = await store.getAccount(userId);
    if (!account) throw new ApiError("UNAUTHENTICATED");
    return account;
  }

  return async (route: Route, request: IncomingMessage, response: ServerResponse, params: URLSearchParams, limit: () => void) => {
    if (route === "callback") {
      response.setHeader("Set-Cookie", flowCookie(stateCookie, "", 0));
      response.setHeader("Referrer-Policy", "no-referrer");
    }
    if (!oauth) throw new ApiError("OAUTH_NOT_CONFIGURED");
    limit();
    const { config } = oauth;
    if (route === "start") {
      const next = safeNext(params, webOrigin);
      const state = randomToken();
      const nonce = randomToken();
      const codeVerifier = randomToken();
      const value = seal("state", { state, nonce, codeVerifier, next, exp: Date.now() + stateMaxAge * 1000 }, authSecret);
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
      const codes = params.getAll("code");
      const states = params.getAll("state");
      if (!flow || params.has("error") || codes.length !== 1 || states.length !== 1 || !code.safeParse(codes[0]).success
        || !matchesCsrfToken(states[0], flow.state)
        || !await store.consumeGoogleState(createHash("sha256").update(flow.state).digest("hex"), new Date(flow.exp))) {
        throw new ApiError("OAUTH_STATE_INVALID");
      }
      const token = await oauth.exchangeCode({ code: codes[0], codeVerifier: flow.codeVerifier, redirectUri: config.redirectUri });
      const { profile, authoritativeEmail } = await identity(token, [config.clientId], flow.nonce);
      const account = await resolve(profile, authoritativeEmail);
      if (account) {
        const { sessionToken } = await issueSession(account, "cookie");
        response.appendHeader("Set-Cookie", sessionCookie(sessionToken, sessionMaxAge));
        return redirectToWeb(response, flow.next);
      }
      const value = seal("cookie", { ...profile, next: flow.next, exp: Date.now() + onboardingMaxAge * 1000 }, authSecret);
      response.appendHeader("Set-Cookie", flowCookie(onboardingCookie, value, onboardingMaxAge));
      return redirectToWeb(response, `/onboarding/google${flow.next === defaultWebNext ? "" : `?next=${encodeURIComponent(flow.next)}`}`);
    }

    if (route === "mobile") {
      rejectForeignOrigin(request);
      const parsed = mobileInput.safeParse(await readJson(request));
      if (!parsed.success) throw new ApiError("VALIDATION_ERROR");
    const input = parsed.data;
      let token: string;
      let audiences = config.mobileClientIds;
      if ("code" in input) {
        const { code, codeVerifier, redirectUri } = input;
        if (!config.mobileRedirectUris.includes(redirectUri)) throw new ApiError("VALIDATION_ERROR");
        const clientId = config.mobileClientIds.includes(config.clientId) ? config.clientId
          : config.mobileClientIds.length === 1 ? config.mobileClientIds[0] : undefined;
        if (!clientId) throw new ApiError("VALIDATION_ERROR");
        audiences = [clientId];
        token = await oauth.exchangeCode({ code, codeVerifier, redirectUri, ...(clientId === config.clientId ? {} : { clientId }) });
      } else token = input.idToken;
      const { profile, authoritativeEmail } = await identity(token, audiences, input.nonce);
      const account = await resolve(profile, authoritativeEmail);
      if (account) {
        const { session, sessionToken } = await issueSession(account, "bearer");
        return json(response, 200, { status: "authenticated", transport: "bearer", session, accessToken: sessionToken });
      }
      const onboardingToken = seal("bearer", { ...profile, next: "/", exp: Date.now() + onboardingMaxAge * 1000 }, authSecret);
      return json(response, 202, {
        status: "onboarding_required", onboardingToken, profile: { email: profile.email, name: profile.name, image: profile.image },
      });
    }

    const parsed = completionInput.safeParse(await readJson(request));
    if (!parsed.success) throw new ApiError("VALIDATION_ERROR");
    const input = parsed.data;
    const { transport } = input;
    if (transport === "cookie") {
      if (!isTrustedOrigin(request.headers.origin)) throw new ApiError("CSRF_INVALID");
    } else rejectForeignOrigin(request);
    const token = transport === "cookie" ? cookieToken(request, onboardingCookie) : input.onboardingToken;
    const pending = open(transport, token, authSecret, onboardingPayload);
    if (!pending) throw new ApiError("OAUTH_ONBOARDING_INVALID");
    const now = new Date();
    const isMinor = signupIsMinor(input.dateOfBirth, input.role, now);
    const account = await store.register({
      name: input.name ?? pending.name, email: pending.email, image: pending.image, passwordHash: null,
      emailVerified: now, ageScreenedAt: now, isMinor, role: input.role, googleSubject: pending.sub,
    });
    const { session, sessionToken } = await issueSession(account, transport);
    if (transport === "cookie") response.setHeader("Set-Cookie", [
      flowCookie(onboardingCookie, "", 0), sessionCookie(sessionToken, sessionMaxAge),
    ]);
    return json(response, 201, {
      transport, session, next: pending.next, ...(transport === "bearer" ? { accessToken: sessionToken } : {}),
    });
  };
}
