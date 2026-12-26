import { Pool } from "pg";
import { z } from "zod";
import { PostgresCompeteStore } from "./postgres-store.js";

const connectionString = process.env.COMPETE_DATABASE_URL;
const [divisionId, week] = z.tuple([z.uuid(), z.coerce.number().int().min(1).max(8)]).parse(process.argv.slice(2));
if (!connectionString) throw new Error("Set COMPETE_DATABASE_URL before generating weekly pairings.");
const pool = new Pool({ connectionString, connectionTimeoutMillis: 2000, statement_timeout: 4000 });
try {
  const created = await new PostgresCompeteStore(pool).generateWeeklyPairings(divisionId, week);
  console.log(`Created ${created} league matches.`);
} finally {
  await pool.end();
}
