import { Pool } from "pg";
import { createApiServer } from "./app.js";
import type { CoachOptions } from "./ai-coach-routes.js";
import { createSandboxCoachConnectService } from "./coach-connect-routes.js";
import { createSandboxEnrollmentPayments, createStripeEnrollmentPayments } from "./compete/enrollment-stripe.js";
import { PostgresCompeteStore } from "./compete/postgres-store.js";
import { createClipVideoStorage } from "./db/clip-video-storage.js";
import { PostgresActivityStore } from "./db/postgres-activity-store.js";
import { PostgresBookStore } from "./db/postgres-book-store.js";
import { PostgresChallengeStore } from "./db/postgres-challenge-store.js";
import {
  PostgresCoachRunner, SANDBOX_COACH_TERMS, SANDBOX_COACH_TOKEN_LIMITS,
  type PostgresCoachRunnerOptions,
} from "./db/postgres-coach-runner.js";
import { PostgresCoachStore } from "./db/postgres-coach-store.js";
import { PostgresPhaseReceipts } from "./db/postgres-phase-receipts.js";
import { postgresPublicCourtCompetition, PostgresPublicCourtStore } from "./db/postgres-public-court-store.js";
import { PostgresAuthStore } from "./db/postgres-store.js";
import { createDelayedBookingFixture, createInstantBookingFixture } from "./integrations/booking-fixture.js";
import { createCvWorkerProvider } from "./integrations/cv-worker-provider.js";
import { createLocalCvProvider } from "./integrations/local-cv-provider.js";
import { ApiError } from "./schemas/auth.js";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

function localDevOrigins(origin: string) {
  const { protocol, hostname } = new URL(origin);
  return [
    `${protocol}//${hostname}:3000`,
    "http://localhost:8081",
    "http://127.0.0.1:8081",
  ];
}

export function isLoopbackOrigin(origin: string) {
  return LOOPBACK_HOSTS.has(new URL(origin).hostname);
}

export function parseCorsOrigins(raw: string | undefined, origin: string, localSandbox: boolean) {
  const canonicalOrigin = new URL(origin).origin;
  if (!raw?.trim()) {
    return localSandbox ? [...new Set([canonicalOrigin, ...localDevOrigins(canonicalOrigin)])] : [canonicalOrigin];
  }
  const origins = [canonicalOrigin];
  for (const entry of raw.split(",").map((value) => value.trim()).filter(Boolean)) {
    const parsed = new URL(entry);
    if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname))) {
      throw new Error(`Invalid CORS_ORIGINS entry "${entry}": use https:// or a loopback http:// origin.`);
    }
    origins.push(parsed.origin);
  }
  return [...new Set(origins)];
}

export function createPool(connectionString: string) {
  const pool = new Pool({
    connectionString, connectionTimeoutMillis: 2_000, statement_timeout: 4_000, query_timeout: 5_000,
  });
  pool.on("error", (error) => {
    console.error("Unexpected idle PostgreSQL client error:", error.message);
  });
  return pool;
}

export type PostgresServerConfig = {
  authUrl: string;
  authSecret: string;
  authDatabaseUrl: string;
  appDatabaseUrl: string;
  serviceDatabaseUrl: string;
  corsOrigins?: string;
  trustProxy?: boolean;
  stripeSecretKey?: string;
  stripeWebhookSecret?: string;
  stripeWebhookAccount?: string;
  coachTermsFor?: CoachOptions["termsFor"];
  coachRunnerOptions?: PostgresCoachRunnerOptions;
};

export function createPostgresApiServer(config: PostgresServerConfig) {
  const origin = new URL(config.authUrl).origin;
  const localSandbox = isLoopbackOrigin(origin);
  const allowedOrigins = parseCorsOrigins(config.corsOrigins, origin, localSandbox);
  const termsFor = config.coachTermsFor ?? (localSandbox ? () => SANDBOX_COACH_TERMS : undefined);
  const clipVideo = termsFor || config.coachRunnerOptions
    ? config.coachRunnerOptions?.clipVideo ?? createClipVideoStorage(origin, config.authSecret)
    : undefined;
  const auth = createPool(config.authDatabaseUrl);
  const app = createPool(config.appDatabaseUrl);
  const service = createPool(config.serviceDatabaseUrl);
  const pools = [auth, app, service];
  const enrollmentPayments = !localSandbox
    ? undefined
    : config.stripeSecretKey
      ? createStripeEnrollmentPayments(config.stripeSecretKey)
      : createSandboxEnrollmentPayments();
  const coachConnect = localSandbox ? createSandboxCoachConnectService(origin) : undefined;
  const store = new PostgresAuthStore(auth, app, service);
  const bookStore = new PostgresBookStore(app, service, localSandbox);
  const compete = new PostgresCompeteStore(app, service, enrollmentPayments);
  const activity = new PostgresActivityStore(app, service, auth);
  const challenges = new PostgresChallengeStore(app, service);
  const phaseReceipts = new PostgresPhaseReceipts(service);
  const coachStore = new PostgresCoachStore(
    app,
    service,
    "v1",
    `${origin}/api/v1/ai-coach/clips/uploads`,
  );
  const { AI_COACH_CV_WORKER_URL, AI_COACH_CV_WORKER_TOKEN, AI_COACH_CV_WORKER_ALLOWED_HOSTS } = process.env;
  const coachRunner = clipVideo ? new PostgresCoachRunner(service, {
    tokenLimits: SANDBOX_COACH_TOKEN_LIMITS,
    ...config.coachRunnerOptions,
    provider: config.coachRunnerOptions?.provider ?? (AI_COACH_CV_WORKER_URL
      ? createCvWorkerProvider({ workerUrl: AI_COACH_CV_WORKER_URL, token: AI_COACH_CV_WORKER_TOKEN,
        allowedHosts: AI_COACH_CV_WORKER_ALLOWED_HOSTS, clipVideo })
      : createLocalCvProvider(clipVideo)),
    clipVideo,
  }) : undefined;
  const stripe = localSandbox && !config.stripeWebhookSecret
    ? createInstantBookingFixture(async (id) => {
      const record = await bookStore.getByPayment(id);
      if (record?.booking.paymentState !== "succeeded") return undefined;
      return {
        bookingId: record.booking.id,
        customerId: `cus_${record.ownerId.replaceAll("-", "")}`,
        currency: record.booking.pricing.currency,
        amountMinor: record.booking.pricing.totalCents,
      };
    })
    : createDelayedBookingFixture();
  function paymentUnavailable(): never { throw new ApiError("BOOKING_PROVIDER_UNAVAILABLE"); }

  const server = createApiServer({
    store,
    compete,
    origin,
    allowedOrigins,
    authSecret: config.authSecret,
    trustProxy: config.trustProxy ?? false,
    activity,
    challenges,
    phaseReceipts,
    publicCourts: {
      store: new PostgresPublicCourtStore(app, service),
      receipts: new PostgresPhaseReceipts(service, app),
      competition: postgresPublicCourtCompetition(app, config.authSecret),
    },
    postgresCoach: coachStore,
    postgresCoachRunner: coachRunner,
    coachConnect,
    clipVideo,
    coach: termsFor ? { termsFor } : undefined,
    booking: {
      store: bookStore,
      paymentsEnabled: localSandbox,
      stripe: localSandbox ? stripe : {
        ...stripe,
        createBookingPaymentIntent: paymentUnavailable,
        capturePaymentIntent: paymentUnavailable,
        cancelPaymentIntent: paymentUnavailable,
        refundPayment: paymentUnavailable,
      },
      webhookSecret: localSandbox ? config.stripeWebhookSecret : undefined,
      webhookAccount: config.stripeWebhookAccount,
    },
  });

  async function close() {
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    await coachRunner?.stop();
    await Promise.all(pools.map((pool) => pool.end()));
  }

  return { server, localSandbox, allowedOrigins, pools, coachStore, coachRunner, close };
}
