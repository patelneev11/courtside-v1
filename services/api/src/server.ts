import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { createApiServer } from "./app.js";
import { MemoryBookStore } from "./db/book-store.js";
import { MemoryAuthStore } from "./db/memory-store.js";
import { PostgresAuthStore } from "./db/postgres-store.js";
import { createSandboxClub, createSandboxStripe } from "./integrations/sandbox.js";

const {
  AUTH_URL, AUTH_SECRET, AUTH_DATABASE_URL, APP_DATABASE_URL, SERVICE_DATABASE_URL, PORT = "3001",
  BOOKING_SANDBOX, STRIPE_WEBHOOK_SECRET,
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
  if (!AUTH_DATABASE_URL || !APP_DATABASE_URL) {
    throw new Error("Set AUTH_DATABASE_URL and APP_DATABASE_URL before starting the API.");
  }
  const auth = createPool(AUTH_DATABASE_URL);
  const app = createPool(APP_DATABASE_URL);
  const service = SERVICE_DATABASE_URL ? createPool(SERVICE_DATABASE_URL) : undefined;
  pools.push(auth, app, ...(service ? [service] : []));
  return new PostgresAuthStore(auth, app, service);
}

if (BOOKING_SANDBOX === "true") {
  const id = randomUUID();
  const start = new Date(Date.now() + 24 * 60 * 60 * 1000);
  start.setUTCMinutes(0, 0, 0);
  const timezone = "America/Chicago";
  const adapter = createSandboxClub(id, [{
    slotRef: "sandbox-court-1", startAt: start.toISOString(), endAt: new Date(start.getTime() + 60 * 60 * 1000).toISOString(),
    clubTimeZone: timezone, quote: { currency: "USD", amountMinor: 5000 },
  }]);
  const server = createApiServer({
    store: new MemoryAuthStore(), origin, authSecret: AUTH_SECRET,
    booking: {
      store: new MemoryBookStore({ clubs: [{
        id, name: "Sandbox Tennis Club", city: "Austin", state: "TX", timezone, adapter, approved: true,
        courtNames: { "sandbox-court-1": "Court 1" },
      }] }),
      stripe: createSandboxStripe(), webhookSecret: STRIPE_WEBHOOK_SECRET!,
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
