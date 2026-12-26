import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { z } from "zod";
import type { AccountRecord } from "../db/types.js";
import { ApiError } from "../schemas/auth.js";

const uuid = z.uuid().transform((id) => id.toLowerCase());
const noNul = z.string().min(1).refine((value) => !value.includes("\0"));
const time = z.iso.datetime({ offset: true }).transform((value) => new Date(value).toISOString());
const schedule = z.strictObject({ startsAt: time, endsAt: time, bookingId: uuid.optional() })
  .refine(({ startsAt, endsAt }) => startsAt < endsAt);
const accept = z.strictObject({ proposalId: uuid });
const set = z.strictObject({ playerAGames: z.int().nonnegative(), playerBGames: z.int().nonnegative() });
const score = z.strictObject({ sets: z.array(set).min(1).max(5) });
const safetyTarget = z.strictObject({ kind: z.enum(["profile", "feed_post", "gauntlet_run", "match"]), id: uuid });
const report = z.strictObject({
  target: z.union([safetyTarget, z.strictObject({ kind: z.literal("feed_comment"), id: uuid })]),
  reason: z.enum(["harassment", "unsafe_conduct", "inappropriate_content", "other"]),
  details: z.string().min(1).max(2000).refine((value) => !value.includes("\0")).optional(),
});
const pageQuery = z.strictObject({
  cursor: z.string().min(1).max(512).optional(),
  limit: z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(100)).optional(),
});
const leagueQuery = pageQuery.extend({ city: noNul.optional(), state: noNul.optional() });

export type SetScore = z.infer<typeof set>;
export type SafetyTarget = z.infer<typeof report>["target"];
export type Page = { offset: number; limit: number; cursor: (offset: number) => string };
export type Result = { status: number; body: unknown; location?: string };
const routes = [
  ["GET", /^\/play$/, "play"],
  ["GET", /^\/leagues$/, "leagues"],
  ["GET", /^\/leagues\/([^/]+)\/divisions$/, "divisions"],
  ["GET", /^\/leagues\/([^/]+)\/divisions\/([^/]+)\/standings$/, "standings"],
  ["POST", /^\/leagues\/([^/]+)\/enrollments$/, "enroll"],
  ["GET", /^\/leagues\/([^/]+)\/enrollments\/([^/]+)$/, "enrollment"],
  ["GET", /^\/matches$/, "matches"],
  ["GET", /^\/matches\/([^/]+)$/, "match"],
  ["POST", /^\/matches\/([^/]+)\/schedule$/, "propose", schedule],
  ["POST", /^\/matches\/([^/]+)\/schedule\/accept$/, "accept", accept],
  ["POST", /^\/matches\/([^/]+)\/score-reports$/, "score", score],
  ["GET", /^\/gauntlet\/runs$/, "runs"],
  ["POST", /^\/gauntlet\/runs$/, "startRun"],
  ["GET", /^\/gauntlet\/runs\/([^/]+)$/, "run"],
  ["POST", /^\/gauntlet\/runs\/([^/]+)\/cancel$/, "cancelRun"],
  ["GET", /^\/profiles\/player\/me\/rating-history$/, "history"],
  ["GET", /^\/safety\/blocks$/, "blocks"],
  ["POST", /^\/safety\/blocks$/, "block", safetyTarget],
  ["DELETE", /^\/safety\/blocks\/([^/]+)$/, "unblock"],
  ["POST", /^\/safety\/reports$/, "report", report],
] as const;
type Route = typeof routes[number];
type Operation<R extends Route = Route> = R extends Route ? {
  name: R[2];
  input: R extends readonly [string, RegExp, string, infer S extends z.ZodType] ? z.output<S> : undefined;
} : never;
export type Action = Operation & {
  ids: string[]; page: Page; city?: string; state?: string;
  idempotency?: { key: string; scope: string; fingerprint: string };
};
export interface CompeteStore {
  execute(account: AccountRecord, action: Action): Promise<Result>;
}

const paginated = new Set(["leagues", "divisions", "standings", "matches", "runs", "history", "blocks"]);
export const adultOnly = new Set(["standings", "enroll", "enrollment", "matches", "match", "propose", "accept", "score", "runs", "startRun", "run", "cancelRun"]);

export function identifyCompete(method: string | undefined, path: string) {
  if (!path.startsWith("/api/v1/")) return;
  for (const route of routes) {
    if (route[0] !== method) continue;
    const match = route[1].exec(path.slice(7));
    if (match) return { route, params: match.slice(1) };
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new ApiError("VALIDATION_ERROR");
  return result.data;
}

export async function parseAction(
  { route, params }: NonNullable<ReturnType<typeof identifyCompete>>,
  url: URL, request: IncomingMessage, actor: string, secret: string, readJson: () => Promise<unknown>,
): Promise<Action> {
  const [method, , name, schema] = route;
  const ids = params.map((param) => parse(uuid, param));
  const query = Object.fromEntries(url.searchParams);
  if ([...url.searchParams].length !== Object.keys(query).length) throw new ApiError("VALIDATION_ERROR");
  const { city, state, cursor, limit = 20 } = parse(
    name === "leagues" ? leagueQuery : paginated.has(name) ? pageQuery : z.strictObject({}),
    query,
  ) as z.infer<typeof leagueQuery>;
  const sign = (offset: number) => createHmac("sha256", secret)
    .update(JSON.stringify([actor, name, ids, city, state, offset])).digest("base64url");
  let offset = 0;
  if (cursor !== undefined) {
    const match = /^(\d{1,12})\.([\w-]{43})$/.exec(cursor);
    if (!match || !timingSafeEqual(Buffer.from(match[2]), Buffer.from(sign(Number(match[1]))))) {
      throw new ApiError("VALIDATION_ERROR");
    }
    offset = Number(match[1]);
  }
  const page = { limit, offset, cursor: (next: number) => `${next}.${sign(next)}` };
  const input = schema ? parse<Action["input"]>(schema, await readJson()) : undefined;
  if (!schema && method !== "GET" && (request.headers["transfer-encoding"] || Number(request.headers["content-length"] ?? 0) > 0)) {
    parse(z.strictObject({}), await readJson());
  }
  let idempotency: Action["idempotency"];
  if (method !== "GET") {
    const key = parse(z.string().min(1).max(255), request.headers["idempotency-key"]);
    const target = input && "kind" in input ? [input.kind, input.id]
      : input && "target" in input ? [input.target.kind, input.target.id] : ids;
    idempotency = {
      key, scope: [name, ...target].join(":"),
      fingerprint: createHash("sha256").update(JSON.stringify(input ?? null)).digest("hex"),
    };
  }
  return { name, input, ids, page, city, state, idempotency } as Action;
}

export function paginate<T>(items: T[], page: Page) {
  return {
    items: items.slice(page.offset, page.offset + page.limit),
    nextCursor: page.offset + page.limit < items.length ? page.cursor(page.offset + page.limit) : null,
  };
}
