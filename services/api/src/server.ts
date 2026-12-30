import { randomUUID } from "node:crypto";
import { createDeepLinkClubAdapter } from "@courtside/integrations";
import { createApiServer } from "./app.js";
import { createSandboxCoachConnectService } from "./coach-connect-routes.js";
import { MemoryBookStore } from "./db/book-store.js";
import { createClipVideoStorage } from "./db/clip-video-storage.js";
import { MemoryAuthStore } from "./db/memory-store.js";
import { SANDBOX_COACH_TERMS } from "./db/postgres-coach-runner.js";
import {
  createBookingClubFixture, createDelayedBookingFixture, createInstantBookingFixture,
} from "./integrations/booking-fixture.js";
import { createCvWorkerProvider } from "./integrations/cv-worker-provider.js";
import { createLocalCvProvider } from "./integrations/local-cv-provider.js";
import { createPostgresApiServer, parseCorsOrigins } from "./postgres-server.js";

const {
  AUTH_URL, AUTH_SECRET, AUTH_DATABASE_URL, APP_DATABASE_URL, SERVICE_DATABASE_URL, PORT = "3001",
  CORS_ORIGINS, BOOKING_SANDBOX, BOOKING_SANDBOX_AUTO_CONFIRM, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_WEBHOOK_ACCOUNT,
  E2E_MINOR_COACH_TOKEN, E2E_INTEGRATED_CLUB_ID, E2E_UNAVAILABLE_CLUB_ID,
  AI_COACH_CV_WORKER_URL, AI_COACH_CV_WORKER_TOKEN, AI_COACH_CV_WORKER_ALLOWED_HOSTS,
} = process.env;
if (!AUTH_URL || !AUTH_SECRET) {
  throw new Error("Set AUTH_URL and AUTH_SECRET before starting the API.");
}

const origin = new URL(AUTH_URL).origin;
const anyPostgresUrl = Boolean(AUTH_DATABASE_URL || APP_DATABASE_URL || SERVICE_DATABASE_URL);
if (BOOKING_SANDBOX === "true") {
  if (anyPostgresUrl) {
    throw new Error("Cannot combine BOOKING_SANDBOX=true with PostgreSQL database URLs; unset BOOKING_SANDBOX to run against PostgreSQL.");
  }
  const autoConfirm = BOOKING_SANDBOX_AUTO_CONFIRM === "true" || !STRIPE_WEBHOOK_SECRET;
  const id = E2E_INTEGRATED_CLUB_ID ?? randomUUID();
  const start = new Date(Date.now() + 24 * 60 * 60 * 1000);
  start.setUTCMinutes(0, 0, 0);
  const timezone = "America/Chicago";
  const slotRefs = ["sandbox-court-1", "sandbox-court-2"];
  const hour = 60 * 60 * 1000;
  const adapter = createBookingClubFixture({ clubId: id, slots: slotRefs.map((slotRef, index) => ({
    slotRef, startAt: new Date(start.getTime() + index * hour).toISOString(),
    endAt: new Date(start.getTime() + (index + 1) * hour).toISOString(),
    clubTimeZone: timezone, quote: { currency: "USD", amountMinor: 5000 },
  })) });
  const externalId = randomUUID();
  const externalBookingUrl = "https://booking.example.test/courts";
  const club = { city: "Austin", state: "TX", timezone, approved: true };
  const auth = new MemoryAuthStore();
  if (E2E_MINOR_COACH_TOKEN) {
    const minor = await auth.register({
      email: "minor-coach@example.test", role: "coach", name: null, isMinor: true, passwordHash: "",
    });
    await auth.createSession({
      userId: minor.id, sessionToken: E2E_MINOR_COACH_TOKEN, expires: new Date(Date.now() + hour),
    });
  }
  const unavailableId = E2E_UNAVAILABLE_CLUB_ID;
  const clipVideo = createClipVideoStorage(origin, AUTH_SECRET);
  const provider = AI_COACH_CV_WORKER_URL
    ? createCvWorkerProvider({ workerUrl: AI_COACH_CV_WORKER_URL, token: AI_COACH_CV_WORKER_TOKEN,
      allowedHosts: AI_COACH_CV_WORKER_ALLOWED_HOSTS, clipVideo })
    : createLocalCvProvider(clipVideo);
  const server = createApiServer({
    store: auth, origin, allowedOrigins: parseCorsOrigins(CORS_ORIGINS, origin, true), authSecret: AUTH_SECRET,
    coachConnect: createSandboxCoachConnectService(origin),
    coach: { termsFor: () => SANDBOX_COACH_TERMS, provider },
    clipVideo,
    googleOAuthSandbox: true,
    booking: {
      store: new MemoryBookStore({ clubs: [{
        ...club, id, name: "Sandbox Tennis Club", adapter,
        courtNames: Object.fromEntries(slotRefs.map((ref) => [ref, "Court 1"])),
        courtIds: Object.fromEntries(slotRefs.map((ref) => [ref, "sandbox-court"])),
      }, {
        ...club, id: externalId, name: "External Courts", externalBookingUrl,
        adapter: createDeepLinkClubAdapter({ clubId: externalId, deepLinkUrl: externalBookingUrl }),
      }, ...(unavailableId ? [{
        ...club, id: unavailableId, name: "Unavailable Tennis Club",
        adapter: {
          ...createBookingClubFixture({ clubId: unavailableId, slots: [] }),
          async getAvailability() { throw new Error("Sandbox club provider unavailable"); },
        },
      }] : [])] }),
      stripe: autoConfirm ? createInstantBookingFixture() : createDelayedBookingFixture(),
      webhookSecret: STRIPE_WEBHOOK_SECRET, webhookAccount: STRIPE_WEBHOOK_ACCOUNT,
    },
  });
  server.listen(Number(PORT), "127.0.0.1");
} else {
  if (!AUTH_DATABASE_URL || !APP_DATABASE_URL || !SERVICE_DATABASE_URL) {
    throw new Error("Set AUTH_DATABASE_URL, APP_DATABASE_URL and SERVICE_DATABASE_URL before starting the API.");
  }
  const instance = createPostgresApiServer({
    authUrl: AUTH_URL,
    authSecret: AUTH_SECRET,
    authDatabaseUrl: AUTH_DATABASE_URL,
    appDatabaseUrl: APP_DATABASE_URL,
    serviceDatabaseUrl: SERVICE_DATABASE_URL,
    corsOrigins: CORS_ORIGINS,
    trustProxy: process.env.TRUST_PROXY === "true",
    stripeSecretKey: STRIPE_SECRET_KEY,
    stripeWebhookSecret: STRIPE_WEBHOOK_SECRET,
    stripeWebhookAccount: STRIPE_WEBHOOK_ACCOUNT,
  });
  instance.server.listen(Number(PORT), instance.localSandbox ? "127.0.0.1" : undefined);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => void instance.close());
  }
}
