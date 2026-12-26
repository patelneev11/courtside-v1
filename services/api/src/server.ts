import { randomUUID } from "node:crypto";
import { createDeepLinkClubAdapter } from "@courtside/integrations";
import { Pool } from "pg";
import { createApiServer } from "./app.js";
import { MemoryBookStore } from "./db/book-store.js";
import { MemoryAuthStore } from "./db/memory-store.js";
import { PostgresAuthStore } from "./db/postgres-store.js";
import { createBookingClubFixture, createDelayedBookingFixture } from "./integrations/booking-fixture.js";

const {
  AUTH_URL, AUTH_SECRET, AUTH_DATABASE_URL, APP_DATABASE_URL, SERVICE_DATABASE_URL, PORT = "3001",
  BOOKING_SANDBOX, STRIPE_WEBHOOK_SECRET, STRIPE_WEBHOOK_ACCOUNT,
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

function postgresStore() {
  if (!AUTH_DATABASE_URL || !APP_DATABASE_URL || !SERVICE_DATABASE_URL) {
    throw new Error("Set AUTH_DATABASE_URL, APP_DATABASE_URL and SERVICE_DATABASE_URL before starting the API.");
  }
  const auth = createPool(AUTH_DATABASE_URL);
  const app = createPool(APP_DATABASE_URL);
  const service = createPool(SERVICE_DATABASE_URL);
  pools.push(auth, app, service);
  return new PostgresAuthStore(auth, app, service);
}

if (BOOKING_SANDBOX === "true") {
  const id = randomUUID();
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
  const server = createApiServer({
    store: new MemoryAuthStore(), origin, authSecret: AUTH_SECRET,
    booking: {
      store: new MemoryBookStore({ clubs: [{
        ...club, id, name: "Sandbox Tennis Club", adapter,
        courtNames: Object.fromEntries(slotRefs.map((ref) => [ref, "Court 1"])),
        courtIds: Object.fromEntries(slotRefs.map((ref) => [ref, "sandbox-court"])),
      }, {
        ...club, id: externalId, name: "External Courts", externalBookingUrl,
        adapter: createDeepLinkClubAdapter({ clubId: externalId, deepLinkUrl: externalBookingUrl }),
      }] }),
      stripe: createDelayedBookingFixture(), webhookSecret: STRIPE_WEBHOOK_SECRET!, webhookAccount: STRIPE_WEBHOOK_ACCOUNT,
    },
  });
  server.listen(Number(PORT), "127.0.0.1");
} else {
  const server = createApiServer({
    store: postgresStore(), origin, authSecret: AUTH_SECRET, trustProxy: process.env.TRUST_PROXY === "true",
  });
  server.listen(Number(PORT));
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => server.close(() => void Promise.all(pools.map((pool) => pool.end()))));
  }
}
