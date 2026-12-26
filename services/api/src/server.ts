import { Pool } from "pg";
import { createApiServer } from "./app.js";
import { PostgresAuthStore } from "./db/postgres-store.js";

const { AUTH_URL, AUTH_SECRET, AUTH_DATABASE_URL, APP_DATABASE_URL, PORT = "3001" } = process.env;
if (!AUTH_URL || !AUTH_SECRET || !AUTH_DATABASE_URL || !APP_DATABASE_URL) {
  throw new Error("Set AUTH_URL, AUTH_SECRET, AUTH_DATABASE_URL, and APP_DATABASE_URL before starting the API.");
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
const authPool = createPool(AUTH_DATABASE_URL);
const appPool = createPool(APP_DATABASE_URL);
const server = createApiServer({
  store: new PostgresAuthStore(authPool, appPool), origin, authSecret: AUTH_SECRET, trustProxy: process.env.TRUST_PROXY === "true",
});
server.listen(Number(PORT));

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => server.close(() => void Promise.all([authPool.end(), appPool.end()])));
}
