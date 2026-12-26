import { Pool } from "pg";
import { z } from "zod";
import { createStripeEnrollmentPayments } from "./enrollment-stripe.js";
import { PostgresCompeteStore } from "./postgres-store.js";

const connectionString = process.env.SERVICE_DATABASE_URL;
const [divisionId, week] = z.tuple([z.uuid(), z.coerce.number().int().min(1).max(8)]).parse(process.argv.slice(2));
if (!connectionString) throw new Error("Set SERVICE_DATABASE_URL before generating weekly pairings.");
const testKey = process.env.STRIPE_SECRET_KEY;
const payments = testKey ? createStripeEnrollmentPayments(testKey) : undefined;
const pool = new Pool({ connectionString, connectionTimeoutMillis: 2000, statement_timeout: 4000 });
try {
  const created = await PostgresCompeteStore.generateWeeklyPairings(pool, divisionId, week, payments);
  console.log(`Created ${created} league matches.`);
} finally {
  await pool.end();
}
