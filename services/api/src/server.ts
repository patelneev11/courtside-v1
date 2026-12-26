import { Pool } from "pg";
import { createApiServer } from "./app.js";
import { PostgresAuthStore } from "./db/postgres-store.js";

const { AUTH_SECRET, AUTH_URL, DATABASE_URL, PORT = "3001" } = process.env;
if (!AUTH_SECRET || !AUTH_URL || !DATABASE_URL) {
  throw new Error("Set AUTH_SECRET, AUTH_URL, and DATABASE_URL before starting the API.");
}

const origin = new URL(AUTH_URL).origin;
const pool = new Pool({ connectionString: DATABASE_URL });
pool.on("error", (error) => {
  console.error("Unexpected idle PostgreSQL client error:", error.message);
});
const server = createApiServer({ store: new PostgresAuthStore(pool), origin, secret: AUTH_SECRET });
server.listen(Number(PORT));

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => server.close(() => void pool.end()));
}
