import { randomUUID } from "node:crypto";
import { createDeepLinkClubAdapter } from "@courtside/integrations";
import { Pool } from "pg";
import { createApiServer } from "./app.js";
import { createStripeEnrollmentPayments } from "./compete/enrollment-stripe.js";
import { PostgresCompeteStore } from "./compete/postgres-store.js";
import { MemoryBookStore } from "./db/book-store.js";
import { MemoryAuthStore } from "./db/memory-store.js";
import { PostgresActivityStore } from "./db/postgres-activity-store.js";
import { PostgresBookStore } from "./db/postgres-book-store.js";
import { PostgresCoachStore } from "./db/postgres-coach-store.js";
import { PostgresPhaseReceipts } from "./db/postgres-phase-receipts.js";
import { PostgresAuthStore } from "./db/postgres-store.js";
import { createBookingClubFixture, createDelayedBookingFixture } from "./integrations/booking-fixture.js";
import { ApiError } from "./schemas/auth.js";

const {
  AUTH_URL, AUTH_SECRET, AUTH_DATABASE_URL, APP_DATABASE_URL, SERVICE_DATABASE_URL, PORT = "3001",
  BOOKING_SANDBOX, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_WEBHOOK_ACCOUNT,
  E2E_MINOR_COACH_TOKEN, E2E_INTEGRATED_CLUB_ID, E2E_UNAVAILABLE_CLUB_ID,
} = process.env;
if (!AUTH_URL || !AUTH_SECRET) {
  throw new Error("Set AUTH_URL and AUTH_SECRET before starting the API.");
}

const origin = new URL(AUTH_URL).origin;
function createPool(connectionString: string) {
  const pool = new Pool({
    connectionString, connectionTimeoutMillis: 2_000, statement_timeout: 4_000, query_timeout: 5_000,
  });
  pool.on("error", (error) => {
    console.error("Unexpected idle PostgreSQL client error:", error.message);
  });
  return pool;
}
const pools: Pool[] = [];
if (BOOKING_SANDBOX === "true" && !STRIPE_WEBHOOK_SECRET) throw new Error("Set STRIPE_WEBHOOK_SECRET for the booking sandbox.");

function postgresStores(sandbox: boolean) {
  if (!AUTH_DATABASE_URL || !APP_DATABASE_URL || !SERVICE_DATABASE_URL) {
    throw new Error("Set AUTH_DATABASE_URL, APP_DATABASE_URL and SERVICE_DATABASE_URL before starting the API.");
  }
  const enrollmentPayments = sandbox && STRIPE_SECRET_KEY ? createStripeEnrollmentPayments(STRIPE_SECRET_KEY) : undefined;
  const auth = createPool(AUTH_DATABASE_URL);
  const app = createPool(APP_DATABASE_URL);
  const service = createPool(SERVICE_DATABASE_URL);
  pools.push(auth, app, service);
  return {
    store: new PostgresAuthStore(auth, app, service), bookStore: new PostgresBookStore(app, service, sandbox),
    compete: new PostgresCompeteStore(app, service, enrollmentPayments),
    activity: new PostgresActivityStore(app, service), phaseReceipts: new PostgresPhaseReceipts(service),
    postgresCoach: new PostgresCoachStore(app, service),
  };
}

if (BOOKING_SANDBOX === "true") {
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
  const server = createApiServer({
    store: auth, origin, authSecret: AUTH_SECRET,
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
      stripe: createDelayedBookingFixture(), webhookSecret: STRIPE_WEBHOOK_SECRET!, webhookAccount: STRIPE_WEBHOOK_ACCOUNT,
    },
  });
  server.listen(Number(PORT), "127.0.0.1");
} else {
  const localSandbox = ["127.0.0.1", "localhost", "[::1]"].includes(new URL(origin).hostname);
  const { store, bookStore, compete, activity, phaseReceipts, postgresCoach } = postgresStores(localSandbox);
  const stripe = createDelayedBookingFixture();
  function paymentUnavailable(): never { throw new ApiError("BOOKING_PROVIDER_UNAVAILABLE"); }
  const server = createApiServer({
    store, compete, origin, authSecret: AUTH_SECRET, trustProxy: process.env.TRUST_PROXY === "true",
    activity, phaseReceipts, postgresCoach,
    booking: {
      store: bookStore,
      paymentsEnabled: localSandbox,
      stripe: localSandbox ? stripe : {
        ...stripe, createBookingPaymentIntent: paymentUnavailable, capturePaymentIntent: paymentUnavailable,
        cancelPaymentIntent: paymentUnavailable, refundPayment: paymentUnavailable,
      },
      webhookSecret: localSandbox ? STRIPE_WEBHOOK_SECRET : undefined,
      webhookAccount: STRIPE_WEBHOOK_ACCOUNT,
    },
  });
  server.listen(Number(PORT), localSandbox ? "127.0.0.1" : undefined);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => server.close(() => void Promise.all(pools.map((pool) => pool.end()))));
  }
}
