import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { isIP } from "node:net";
import { pipeline } from "node:stream/promises";
import { IntegrationError, type StripeAdapter } from "@courtside/integrations";
import { activityRoutes } from "./activity-routes.js";
import { coachRoutes, type CoachOptions } from "./ai-coach-routes.js";
import { createGoogleOAuth, type GoogleOAuth } from "./auth/google-provider.js";
import { googleRoute, googleRoutes } from "./auth/google-routes.js";
import { dummyPasswordHash, hashPassword, verifyPassword } from "./auth/password.js";
import { createAuthRateLimiter, type AuthRateLimitOptions } from "./auth/rate-limit.js";
import {
  loginCsrfCookieName, loginCsrfMaxAge, matchesCsrfToken, openLoginCsrfToken, sealLoginCsrfToken,
  sessionCookieName, sessionCsrfToken, sessionMaxAge,
} from "./auth/session.js";
import { BookingService } from "./booking.js";
import { challengeRoutes } from "./challenge-routes.js";
import { clipPlayback } from "./clip-playback.js";
import { coachConnectRoutes, type CoachConnectService } from "./coach-connect-routes.js";
import { MemoryCompeteStore } from "./compete/memory-store.js";
import { identifyCompete, parseAction, type CompeteStore } from "./compete/routes.js";
import { createCourtsideAuthAdapter } from "./db/adapter.js";
import { MemoryActivityStore, type ActivityStore, type PhaseReceipts } from "./db/activity-store.js";
import { SandboxCoachStore } from "./db/ai-coach-store.js";
import { MemoryChallengeStore, type ChallengeStore } from "./db/challenge-store.js";
import { maxClipBytes, type ClipVideoStorage } from "./db/clip-video-storage.js";
import type { PostgresCoachRunner } from "./db/postgres-coach-runner.js";
import type { PostgresCoachStore } from "./db/postgres-coach-store.js";
import { postgresCoachRoutes } from "./postgres-coach-routes.js";
import type { BookStore } from "./db/book-store.js";
import { EmailAlreadyExists, publicAccount, type AccountRecord, type AuthStore } from "./db/types.js";
import { cookieToken, requireRole, requireSession, sessionCookieToken } from "./middleware/auth.js";
import { mutations, paginator } from "./phase-http.js";
import { publicCourtRoutes, type PublicCourtOptions } from "./public-court-routes.js";
import { ApiError, logIn, signUp, signupIsMinor } from "./schemas/auth.js";
import { stripVideoMetadata, videoDurationMs } from "./video-duration.js";
import { bookingInput, entityId, idempotencyKey, joinClassInput } from "./schemas/book.js";
import {
  accountUpdate, coachProfileInput, coachQuery, coachUserId, openingQuery, pageOffset, pageQuery, pageResult,
  parseProfileInput, playerProfileInput,
} from "./schemas/profile.js";

type ApiOptions = {
  store: AuthStore;
  compete?: CompeteStore;
  origin: string;
  allowedOrigins?: string[];
  authSecret: string;
  googleOAuth?: GoogleOAuth | null;
  googleTermsVersion?: string;
  googleOAuthCredentialKey?: string;
  googleOAuthSandbox?: boolean;
  rateLimit?: AuthRateLimitOptions;
  trustProxy?: boolean;
  activity?: ActivityStore; phaseReceipts?: PhaseReceipts; coach?: CoachOptions; activityRateLimit?: { perActor: number; windowMs: number };
  challenges?: ChallengeStore;
  postgresCoach?: PostgresCoachStore;
  postgresCoachRunner?: PostgresCoachRunner;
  coachConnect?: CoachConnectService;
  clipVideo?: ClipVideoStorage;
  publicCourts?: PublicCourtOptions;
  booking?: {
    store: BookStore; stripe: StripeAdapter; webhookSecret?: string; webhookAccount?: string;
    joinRateLimit?: AuthRateLimitOptions; paymentsEnabled?: boolean;
  };
};

function clipDisposition(contentType: string | undefined) {
  const extension = contentType === "video/webm" ? "webm" : contentType === "video/quicktime" ? "mov" : "mp4";
  return `inline; filename="clip.${extension}"`;
}

function json(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

async function readBody(request: IncomingMessage, maxBytes: number) {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new ApiError("VALIDATION_ERROR");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(request: IncomingMessage) {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new ApiError("VALIDATION_ERROR");
  }
  const body = await readBody(request, 16 * 1024);
  try {
    return JSON.parse(body.toString("utf8")) as unknown;
  } catch {
    throw new ApiError("VALIDATION_ERROR");
  }
}

export function createApiServer({
  store, compete, origin, allowedOrigins, authSecret, rateLimit, trustProxy = false, booking,
  googleOAuth = createGoogleOAuth(origin),
  googleTermsVersion = process.env.GOOGLE_OAUTH_TERMS_VERSION?.trim(),
  googleOAuthCredentialKey = process.env.GOOGLE_OAUTH_CREDENTIAL_KEY,
  googleOAuthSandbox = false,
  activity = new MemoryActivityStore(), challenges, phaseReceipts, coach, postgresCoach, postgresCoachRunner, coachConnect,
  clipVideo, publicCourts,
  activityRateLimit = { perActor: 30, windowMs: 60_000 },
}: ApiOptions) {
  if ((postgresCoach || !(activity instanceof MemoryActivityStore) || (challenges && !(challenges instanceof MemoryChallengeStore))) && !phaseReceipts) {
    throw new Error("phaseReceipts is required when PostgreSQL activity or coach stores are configured.");
  }
  const trustedOrigins = new Set([origin, ...(allowedOrigins ?? [])].map((value) => new URL(value).origin));
  let webOrigin = origin;
  if (googleOAuth?.config.web) {
    const configured = URL.parse(googleOAuth.config.web.redirectUri);
    if (!configured || !["https:", "http:"].includes(configured.protocol)
      || configured.username || configured.password || configured.hash || !trustedOrigins.has(configured.origin)) {
      throw new Error("GOOGLE_OAUTH_REDIRECT_URI must use a trusted origin (AUTH_URL or CORS_ORIGINS).");
    }
    webOrigin = configured.origin;
  }
  const adapter = createCourtsideAuthAdapter(store);
  const limit = createAuthRateLimiter(rateLimit);
  const limitCsrf = createAuthRateLimiter(rateLimit);
  const limitGoogle = {
    start: createAuthRateLimiter(rateLimit), callback: createAuthRateLimiter(rateLimit),
    mobileStart: createAuthRateLimiter(rateLimit), mobile: createAuthRateLimiter(rateLimit),
    link: createAuthRateLimiter(rateLimit), linkStart: createAuthRateLimiter(rateLimit),
    complete: createAuthRateLimiter(rateLimit),
  };
  const limitClipUpload = createAuthRateLimiter(rateLimit);
  const limitClipPlayback = createAuthRateLimiter({ perIp: 180, perEmail: 180, windowMs: 60_000 });
  const completingMemoryUploads = new Set<string>();
  const bookingService = booking && new BookingService(booking.store, store, booking.stripe, booking.paymentsEnabled);
  const limitJoin = createAuthRateLimiter(booking?.joinRateLimit);
  const limitCompete = createAuthRateLimiter({ perIp: 60, perEmail: 60, windowMs: 60_000, ...rateLimit });
  const activityBudget = {
    perIp: activityRateLimit.perActor, perEmail: activityRateLimit.perActor, windowMs: activityRateLimit.windowMs,
  };
  const limitActivity = createAuthRateLimiter(activityBudget);
  const limitWithdrawal = createAuthRateLimiter(activityBudget);
  const mutate = mutations(phaseReceipts ?? (activity as MemoryActivityStore), limitActivity);
  const playback = clipPlayback(origin, authSecret);
  const memoryCoachStore = postgresCoach
    ? undefined
    : (coach?.store ?? new SandboxCoachStore(
      coach?.policyVersion ?? "v1",
      clipVideo ? `${origin}/api/v1/ai-coach/clips/uploads` : undefined,
    ));
  postgresCoachRunner?.start();
  const coaching = postgresCoach
    ? {
      routes: postgresCoachRoutes(postgresCoach, mutate, limitWithdrawal, playback.issue, coach?.termsFor, postgresCoachRunner, clipVideo),
      ...(postgresCoachRunner ? { stop: () => { void postgresCoachRunner.stop(); } } : {}),
    }
    : coachRoutes((id) => store.getAccount(id), mutate, limitWithdrawal, playback.issue, { ...coach, store: memoryCoachStore }, clipVideo);
  const connectRoutes = coachConnectRoutes(coachConnect, mutate, booking?.store);
  const parksRoutes = publicCourts && publicCourtRoutes(publicCourts, authSecret, clientIp);
  const page = paginator(authSecret);
  const loadAccount = (id: string) => store.getAccount(id);
  if (activity instanceof MemoryActivityStore) {
    activity.useScoringSources({
      book: booking?.store,
      ...(compete instanceof MemoryCompeteStore ? {
        matches: () => compete.confirmedMatches(), blocked: (a, b) => compete.hasBlock(a, b),
      } : {}),
    });
  }
  const challengeStore = challenges ?? (activity instanceof MemoryActivityStore ? new MemoryChallengeStore() : undefined);
  const routes = [
    ...activityRoutes(activity, loadAccount, mutate, page),
    ...(challengeStore ? challengeRoutes(challengeStore, activity, loadAccount, mutate, page) : []),
    ...coaching.routes,
  ];
  const cookie = (token: string, maxAge: number) =>
    `${sessionCookieName}=${token}; Path=/api/v1; HttpOnly; SameSite=Lax; Secure; Max-Age=${maxAge}`;
  const bootstrapCookie = (value: string, maxAge: number) =>
    `${loginCsrfCookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=${maxAge}`;

  function isTrustedOrigin(value: string | undefined): value is string {
    return typeof value === "string" && trustedOrigins.has(value);
  }

  function requireCsrf(request: IncomingMessage, token: string | undefined) {
    if (!isTrustedOrigin(request.headers.origin) || !matchesCsrfToken(request.headers["x-csrf-token"], token)) {
      throw new ApiError("CSRF_INVALID");
    }
  }

  function rejectForeignOrigin(request: IncomingMessage) {
    if (request.headers.origin !== undefined && !isTrustedOrigin(request.headers.origin)) throw new ApiError("FORBIDDEN");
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

  async function issueSession(request: IncomingMessage, account: AccountRecord, transport: "cookie" | "bearer", googleSubject?: string) {
    const sessionToken = randomBytes(32).toString("base64url");
    const prior = transport === "cookie" ? sessionCookieToken(request) : undefined;
    const { expires } = await store.createSession({
      sessionToken, userId: account.id, expires: new Date(Date.now() + sessionMaxAge * 1000),
    }, googleSubject, prior && /^[A-Za-z0-9_-]{43}$/.test(prior) ? prior : undefined);
    const session = { account: publicAccount(account), expiresAt: expires,
      csrfToken: transport === "cookie" ? sessionCsrfToken(sessionToken) : null };
    return { session, sessionToken };
  }

  const google = googleRoutes({
    store, webOrigin, authSecret, oauth: googleOAuth, readJson, isTrustedOrigin, requireCsrf,
    requireSession: (request) => requireSession(request, adapter), termsVersion: googleTermsVersion,
    configuredCredentialKey: googleOAuthCredentialKey,
    sandbox: googleOAuthSandbox,
    issueSession, sessionCookie: cookie, sessionMaxAge, bootstrapCookie, json,
  });

  const server = createServer(async (request, response) => {
    const requestId = randomUUID();
    const method = request.method;
    let path: string | undefined;
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Vary", "Origin");
    try {
      const requestOrigin = request.headers.origin;
      const corsAllowed = isTrustedOrigin(requestOrigin);
      if (corsAllowed) {
        response.setHeader("Access-Control-Allow-Origin", requestOrigin);
        response.setHeader("Access-Control-Allow-Credentials", "true");
        response.setHeader("Access-Control-Expose-Headers", "Location, Retry-After");
      }
      if (method === "OPTIONS") {
        if (!corsAllowed) throw new ApiError("FORBIDDEN");
        response.setHeader("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS");
        response.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-CSRF-Token, Idempotency-Key, Range");
        response.setHeader("Access-Control-Max-Age", "600");
        response.writeHead(204).end();
        return;
      }
      const url = new URL(request.url ?? "/", origin);
      if (url.origin !== origin) throw new ApiError("NOT_FOUND");
      path = url.pathname;

      if (parksRoutes) {
        const result = await parksRoutes(method, { request, response, url, readJson: () => readJson(request) }, async () => {
          const { user, session } = await requireSession(request, adapter);
          if (method !== "GET") {
            if (request.headers.authorization === undefined) requireCsrf(request, sessionCsrfToken(session.sessionToken));
            else rejectForeignOrigin(request);
          }
          return getAccount(user.id);
        });
        if (result?.status === 204) return void response.writeHead(204).end();
        if (result) return json(response, result.status, result.body);
      }

      if (clipVideo && method === "PUT") {
        const uploadMatch = /^\/api\/v1\/ai-coach\/clips\/uploads\/([^/]+)$/.exec(path);
        if (uploadMatch) {
          rejectForeignOrigin(request);
          enforceRateLimit(response, limitClipUpload(clientIp(request)));
          const grant = url.searchParams.get("grant");
          if (!grant) throw new ApiError("VALIDATION_ERROR");
          const grantUrl = `${origin}/api/v1/ai-coach/clips/uploads/${uploadMatch[1]}?grant=${encodeURIComponent(grant)}`;
          const uploadStore = postgresCoach ?? memoryCoachStore;
          if (!await uploadStore?.hasPendingUpload(grantUrl)) throw new ApiError("CLIP_UPLOAD_NOT_FOUND");
          const contentTypeHeader = request.headers["content-type"]?.split(";")[0].trim().toLowerCase();
          if (contentTypeHeader !== "video/mp4" && contentTypeHeader !== "video/quicktime" &&
            contentTypeHeader !== "video/webm") throw new ApiError("VALIDATION_ERROR");
          const body = await readBody(request, maxClipBytes);
          const durationMs = videoDurationMs(body, contentTypeHeader);
          if (durationMs === undefined || durationMs < 3 || durationMs > 60_000) throw new ApiError("VALIDATION_ERROR");
          if (!stripVideoMetadata(body, contentTypeHeader)) throw new ApiError("VALIDATION_ERROR");
          const clipId = uploadMatch[1].toLowerCase();
          const measured = { method: "PUT" as const, sizeBytes: body.length, durationMs, contentType: contentTypeHeader };
          const persist = async () => {
            try {
              await clipVideo.writeUpload(clipId, body, { contentType: contentTypeHeader, maxBytes: maxClipBytes });
            } catch (error) {
              if (error instanceof IntegrationError && error.code === "invalid_video_format") throw new ApiError("VALIDATION_ERROR");
              throw error;
            }
          };
          if (postgresCoach) {
            await postgresCoach.completeVideoUpload(grantUrl, measured, persist, () => clipVideo.hardDelete(clipId));
          } else {
            if (!memoryCoachStore || completingMemoryUploads.has(clipId)) throw new ApiError("CLIP_UPLOAD_NOT_FOUND");
            completingMemoryUploads.add(clipId);
            try {
              if (!await memoryCoachStore.hasPendingUpload(grantUrl)) throw new ApiError("CLIP_UPLOAD_NOT_FOUND");
              await persist();
              if (!memoryCoachStore.completeUpload(grantUrl, measured)) {
                await clipVideo.hardDelete(clipId).catch(() => {});
                throw new ApiError("CLIP_UPLOAD_NOT_FOUND");
              }
            } finally {
              completingMemoryUploads.delete(clipId);
            }
          }
          return void response.writeHead(204).end();
        }
      }

      if (clipVideo && (method === "GET" || method === "HEAD")) {
        const playbackMatch = /^\/api\/v1\/ai-coach\/clips\/([^/]+)\/playback$/.exec(path);
        if (playbackMatch) {
          rejectForeignOrigin(request);
          const id = playbackMatch[1];
          const grant = playback.verify(url.searchParams.get("grant"), id);
          if (!grant) throw new ApiError("NOT_FOUND");
          enforceRateLimit(response, limitClipPlayback(clientIp(request), grant.userId));
          if (postgresCoach) {
            const consent = await postgresCoach.requireConsent(grant.userId);
            const clip = await postgresCoach.ownedClip(grant.userId, id, consent);
            const job = await postgresCoach.job(grant.userId, grant.jobId);
            if (clip.status !== "ready" || job.clip_id !== id || job.status !== "succeeded") throw new ApiError("NOT_FOUND");
          } else {
            const clip = memoryCoachStore?.clip(id);
            if (!clip || clip.ownerId !== grant.userId || clip.deletedAt !== undefined) throw new ApiError("NOT_FOUND");
            if (!memoryCoachStore?.active(clip)) throw new ApiError("CONSENT_REQUIRED");
            const job = memoryCoachStore.job(grant.jobId);
            if (!job || job.uploadId !== id || job.ownerId !== grant.userId || !memoryCoachStore.activeJob(job)) {
              throw new ApiError("NOT_FOUND");
            }
          }
          if (corsAllowed) response.setHeader("Access-Control-Expose-Headers", "Accept-Ranges, Content-Range, Content-Length");
          response.setHeader("X-Content-Type-Options", "nosniff");
          if (method === "HEAD") {
            const media = await clipVideo.headObject(id);
            if (!media) throw new ApiError("NOT_FOUND");
            return void response.writeHead(200, {
              "Accept-Ranges": "bytes", "Content-Type": media.contentType,
              "Cache-Control": "private, no-store", "Content-Length": media.sizeBytes,
              "Content-Disposition": clipDisposition(media.contentType),
            }).end();
          }
          const video = await clipVideo.openRangeStream(id, request.headers.range).catch((error: unknown) => {
            if (error instanceof IntegrationError && error.code === "video_not_found") throw new ApiError("NOT_FOUND");
            throw error;
          });
          response.writeHead(video.status, { ...video.headers, "Content-Disposition": clipDisposition(video.headers["Content-Type"]) });
          if (video.stream) await pipeline(video.stream, response).catch(() => response.destroy());
          else response.end();
          return;
        }
      }

      if (method === "GET" && path === "/api/v1/health") {
        try {
          await store.healthCheck();
        } catch {
          throw new ApiError("SERVICE_UNAVAILABLE");
        }
        return json(response, 200, { status: "ok" });
      }

      const googleAction = googleRoute(method, path);
      if (googleAction) {
        return await google(googleAction, request, response, url.searchParams,
          () => enforceRateLimit(response, limitGoogle[googleAction](clientIp(request))));
      }

      if (method === "POST" && path === "/api/v1/auth/signup") {
        if (sessionCookieToken(request) !== undefined && !isTrustedOrigin(request.headers.origin)) {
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
        return json(response, 201, publicAccount(account));
      }

      if (method === "GET" && path === "/api/v1/auth/csrf") {
        if (request.headers.origin !== undefined && !isTrustedOrigin(request.headers.origin)) throw new ApiError("CSRF_INVALID");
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
        const { session, sessionToken } = await issueSession(request, account, transport);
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
        const account = publicAccount(await getAccount(user.id));
        if (path === "/api/v1/me") return json(response, 200, account);
        const csrfToken = request.headers.authorization === undefined ? sessionCsrfToken(session.sessionToken) : null;
        return json(response, 200, { account, expiresAt: session.expires, csrfToken });
      }

      if (method === "PATCH" && path === "/api/v1/me") {
        const { user, session } = await requireSession(request, adapter);
        if (request.headers.authorization === undefined) requireCsrf(request, sessionCsrfToken(session.sessionToken));
        const input = parseProfileInput(accountUpdate, await readJson(request));
        const account = await store.updateAccount(user.id, input);
        if (!account) throw new ApiError("UNAUTHENTICATED");
        return json(response, 200, publicAccount(account));
      }

      if ((method === "GET" || method === "PUT") && (path === "/api/v1/profiles/player/me" || path === "/api/v1/profiles/coach/me")) {
        const { user, session } = await requireSession(request, adapter);
        const account = await getAccount(user.id);
        const isPlayer = path === "/api/v1/profiles/player/me";
        requireRole(account.roles, isPlayer ? "player" : "coach");
        if (method === "GET") {
          const profile = isPlayer ? await store.getPlayerProfile(user.id) : await store.getCoachProfile(user.id);
          if (!profile) throw new ApiError("PROFILE_NOT_FOUND");
          return json(response, 200, profile);
        }
        if (request.headers.authorization === undefined) requireCsrf(request, sessionCsrfToken(session.sessionToken));
        if (isPlayer) {
          const input = parseProfileInput(playerProfileInput, await readJson(request));
          const saved = await store.putPlayerProfile(user.id, input);
          if (!saved) throw new ApiError("PROFILE_ALREADY_INITIALIZED");
          return json(response, saved.created ? 201 : 200, saved.profile);
        }
        const input = parseProfileInput(coachProfileInput, await readJson(request));
        if (input.isPublic) {
          if (!account.ageScreenedAt) throw new ApiError("AGE_INELIGIBLE");
          if (account.isMinor) throw new ApiError("MINOR_COACH_PUBLICATION_FORBIDDEN");
        }
        const saved = await store.putCoachProfile(user.id, input);
        return json(response, saved.created ? 201 : 200, saved.profile);
      }

      if (method === "GET" && path === "/api/v1/coaches") {
        const { user } = await requireSession(request, adapter);
        const { city, state, limit, cursor } = parseProfileInput(coachQuery, Object.fromEntries(url.searchParams));
        const scope = JSON.stringify([path, city, state]);
        const offset = pageOffset(cursor, scope);
        const items = await store.listCoaches(user.id, { city, state, limit, offset });
        return json(response, 200, pageResult(items, limit, offset, scope));
      }

      const coachPath = method === "GET" && /^\/api\/v1\/coaches\/([^/]+)(\/availability)?$/.exec(path);
      if (coachPath) {
        const { user } = await requireSession(request, adapter);
        const id = parseProfileInput(coachUserId, coachPath[1]);
        if (!coachPath[2]) {
          const coach = await store.getCoach(user.id, id);
          if (!coach) throw new ApiError("COACH_NOT_FOUND");
          return json(response, 200, coach);
        }
        const { startsAt, endsAt, limit, cursor } = parseProfileInput(openingQuery, Object.fromEntries(url.searchParams));
        const scope = JSON.stringify([id, startsAt, endsAt]);
        const offset = pageOffset(cursor, scope);
        const openings = await store.listCoachAvailability(user.id, id, { startsAt, endsAt, offset, limit });
        if (!openings) throw new ApiError("COACH_NOT_FOUND");
        return json(response, 200, { ...pageResult(openings.items, limit, offset, scope), timezone: openings.timezone });
      }

      if (method === "GET" && path === "/api/v1/me/entitlements") {
        const { user } = await requireSession(request, adapter);
        return json(response, 200, await store.getEntitlements(await getAccount(user.id)));
      }

      if (booking && bookingService) {
        const bookStore = bookingService.store;
        if (method === "POST" && path === "/api/v1/webhooks/stripe") {
          if (!booking.webhookSecret) throw new ApiError("WEBHOOK_UNAVAILABLE");
          const signature = request.headers["stripe-signature"];
          if (typeof signature !== "string" || !signature) throw new ApiError("INVALID_WEBHOOK_SIGNATURE");
          await bookingService.receive(await readBody(request, 256 * 1024), signature, booking.webhookSecret, booking.webhookAccount);
          response.writeHead(204).end();
          return;
        }

        if (method === "GET" && path === "/api/v1/clubs") {
          const { user } = await requireSession(request, adapter);
          const { city, state, cursor, limit } = parseProfileInput(coachQuery, Object.fromEntries(url.searchParams));
          const scope = JSON.stringify([path, city, state]);
          const offset = pageOffset(cursor, scope);
          const items = (await bookStore.listClubs(user.id)).map(({ club }) => club)
            .filter((club) => (city === undefined || club.city === city) && (state === undefined || club.state === state))
            .sort((a, b) => a.id.localeCompare(b.id)).slice(offset, offset + limit + 1);
          return json(response, 200, pageResult(items, limit, offset, scope));
        }

        const clubPath = method === "GET" && /^\/api\/v1\/clubs\/([^/]+)\/availability$/.exec(path);
        if (clubPath) {
          const { user } = await requireSession(request, adapter);
          const id = parseProfileInput(entityId, clubPath[1]);
          const { startsAt, endsAt, cursor, limit } = parseProfileInput(openingQuery, Object.fromEntries(url.searchParams));
          const scope = JSON.stringify([path, startsAt, endsAt]);
          const offset = pageOffset(cursor, scope);
          const items = await bookingService.availability(user.id, id, startsAt, endsAt);
          return json(response, 200, pageResult(items.slice(offset, offset + limit + 1), limit, offset, scope));
        }

        if (method === "GET" && (path === "/api/v1/classes" || path === "/api/v1/bookings")) {
          const { user } = await requireSession(request, adapter);
          const { cursor, limit } = parseProfileInput(pageQuery, Object.fromEntries(url.searchParams));
          const scope = JSON.stringify([path, user.id]);
          const offset = pageOffset(cursor, scope);
          if (path === "/api/v1/classes") {
            const items = (await bookStore.listClasses(user.id)).sort((a, b) => a.id.localeCompare(b.id)).slice(offset, offset + limit + 1)
              .map(({ id, coachUserId, name, startsAt, endsAt, timezone, currency, priceCents }) =>
                ({ id, coachUserId, name, startsAt, endsAt, timezone, currency, priceCents }));
            return json(response, 200, pageResult(items, limit, offset, scope));
          }
          const items = (await bookStore.listOwned(user.id)).slice(offset, offset + limit + 1).map((entry) => entry.booking);
          return json(response, 200, pageResult(items, limit, offset, scope));
        }

        if (method === "POST" && (path === "/api/v1/bookings" || path === "/api/v1/classes/join-by-code")) {
          const { user, session } = await requireSession(request, adapter);
          const account = await getAccount(user.id);
          requireRole(account.roles, "player");
          if (request.headers.authorization === undefined) requireCsrf(request, sessionCsrfToken(session.sessionToken));
          const key = parseProfileInput(idempotencyKey, request.headers["idempotency-key"]);
          const body = await readJson(request);
          const result = path === "/api/v1/bookings"
            ? await bookingService.create(account, parseProfileInput(bookingInput, body), key)
            : await bookingService.join(account, parseProfileInput(joinClassInput, body).code, key,
              () => enforceRateLimit(response, limitJoin(clientIp(request), user.id)));
          return json(response, result.status, result.body);
        }

        const bookingPath = /^\/api\/v1\/bookings\/([^/]+)(\/cancel)?$/.exec(path);
        if (bookingPath && (bookingPath[2] ? method === "POST" : method === "GET")) {
          const { user, session } = await requireSession(request, adapter);
          const id = parseProfileInput(entityId, bookingPath[1]);
          if (method === "GET") {
            const reservation = await bookStore.getOwned(user.id, id);
            if (!reservation) throw new ApiError("BOOKING_NOT_FOUND");
            return json(response, 200, reservation.booking);
          }
          if (request.headers.authorization === undefined) requireCsrf(request, sessionCsrfToken(session.sessionToken));
          const key = parseProfileInput(idempotencyKey, request.headers["idempotency-key"]);
          const result = await bookingService.cancel(user.id, id, key);
          return json(response, result.status, result.body);
        }
      }

      const competeRoute = identifyCompete(method, path);
      if (compete && competeRoute) {
        const { user, session } = await requireSession(request, adapter);
        if (method !== "GET") {
          if (request.headers.authorization === undefined) requireCsrf(request, sessionCsrfToken(session.sessionToken));
          else rejectForeignOrigin(request);
          enforceRateLimit(response, limitCompete(clientIp(request), user.id));
        }
        const account = await getAccount(user.id);
        const action = await parseAction(competeRoute, url, request, user.id, authSecret, () => readJson(request));
        const result = await compete.execute(account, action);
        if (result.location) response.setHeader("Location", result.location);
        if (result.status === 204) return void response.writeHead(204).end();
        return json(response, result.status, result.body);
      }

      for (const route of connectRoutes) {
        const match = method === route.method && route.path.exec(path);
        if (!match) continue;
        const { user, session } = await requireSession(request, adapter);
        const actor = await getAccount(user.id);
        if (method !== "GET") {
          if (request.headers.authorization === undefined) requireCsrf(request, sessionCsrfToken(session.sessionToken));
          else rejectForeignOrigin(request);
        }
        const result = await route.run({ request, response, url, actor, readJson: () => readJson(request) }, match[1] ?? "");
        if (result.location) response.setHeader("Location", result.location);
        if (result.status === 204) return void response.writeHead(204).end();
        return json(response, result.status, result.body);
      }

      for (const route of routes) {
        const match = method === route.method && route.path.exec(path);
        if (!match) continue;
        const { user, session } = await requireSession(request, adapter);
        const actor = await getAccount(user.id);
        requireRole(actor.roles, "player");
        if (method !== "GET") {
          if (request.headers.authorization === undefined) requireCsrf(request, sessionCsrfToken(session.sessionToken));
          else rejectForeignOrigin(request);
        }
        const result = await route.run({ request, response, url, actor, readJson: () => readJson(request) }, match[1] ?? "");
        if (result.location) response.setHeader("Location", result.location);
        if (result.status === 204) return void response.writeHead(204).end();
        return json(response, result.status, result.body);
      }
      throw new ApiError("NOT_FOUND");
    } catch (error) {
      const failure = error instanceof ApiError ? error : error instanceof EmailAlreadyExists
        ? new ApiError("EMAIL_IN_USE") : new ApiError("INTERNAL_ERROR");
      if (failure.status === 500) {
        const message = path?.startsWith("/api/v1/public-courts") ? "Public Courts request failed"
          : error instanceof Error ? error.message : "Unknown error";
        console.error("Unexpected API error", { method, path, requestId, message });
      }
      json(response, failure.status, { error: { code: failure.code, message: failure.message, details: {}, requestId } });
    }
  });
  if ("stop" in coaching && coaching.stop) server.on("close", coaching.stop);
  return server;
}
