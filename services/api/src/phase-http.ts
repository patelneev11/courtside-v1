import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { z } from "zod";
import type { PhaseReceipts, Reply } from "./db/activity-store.js";
import type { AccountRecord } from "./db/types.js";
import { ApiError } from "./schemas/auth.js";

export type Context = {
  request: IncomingMessage; response: ServerResponse; url: URL; actor: AccountRecord;
  readJson(): Promise<unknown>;
};
export type Route = {
  method: string; path: RegExp; run(context: Context, target: string): Reply | Promise<Reply>;
};
export const route = (method: string, path: string, run: Route["run"]): Route => ({
  method, path: new RegExp(`^/api/v1${path.replace(":id", "([^/]+)")}$`), run,
});
export const ok = (body: unknown): Reply => ({ status: 200, body });
export const noContent: Reply = { status: 204 };
export const created = (body: unknown, location?: string): Reply => ({ status: 201, body, location });

export function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ApiError("VALIDATION_ERROR");
  return parsed.data;
}

export function query(url: URL) {
  const params = new Map<string, string>();
  for (const [key, value] of url.searchParams) {
    if (params.has(key)) throw new ApiError("VALIDATION_ERROR");
    params.set(key, value);
  }
  return Object.fromEntries(params);
}

type MinorCode = "MINOR_SOCIAL_RESTRICTED" | "MINOR_LEADERBOARD_RESTRICTED" | "MINOR_AI_COACH_RESTRICTED";
export function screenedAdult(actor: AccountRecord) {
  return !actor.isMinor && actor.roles.includes("player") && actor.ageScreenedAt !== null;
}
export function requireAdult(actor: AccountRecord, minor: MinorCode) {
  if (actor.isMinor) throw new ApiError(minor);
  if (!screenedAdult(actor)) throw new ApiError("AGE_INELIGIBLE");
}

const receiptLifetimeMs = 24 * 60 * 60 * 1000;
export function mutations(store: PhaseReceipts, rateLimit: (actor: string) => number) {
  return async (
    ctx: Context, input: unknown, execute: (scope: string) => Reply | Promise<Reply>,
    options: { limited?: boolean; unkeyed?: boolean; authorize?: (replay?: Reply) => void | Promise<void>;
      referenceOnly?: boolean; restore?: (receipt: Reply) => Promise<Reply | undefined>; rateLimit?: (actor: string) => number } = {},
  ) => {
    const admit = () => {
      if (!options.limited) return;
      const retry = (options.rateLimit ?? rateLimit)(ctx.actor.id);
      if (retry) {
        ctx.response.setHeader("Retry-After", retry);
        throw new ApiError("RATE_LIMITED");
      }
    };
    if (options.unkeyed) {
      await options.authorize?.();
      admit();
      return execute("");
    }
    const key = ctx.request.headers["idempotency-key"];
    if (typeof key !== "string" || !key.length || key.length > 255) throw new ApiError("VALIDATION_ERROR");
    const now = Date.now();
    const scope = createHash("sha256").update(
      JSON.stringify([ctx.actor.id, ctx.request.method, ctx.url.pathname.toLowerCase(), key]),
    ).digest("hex");
    const fingerprint = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    const run = async () => {
      const pending = store.receipt(scope, now);
      const receipt = pending instanceof Promise ? await pending : pending;
      const authorized = options.authorize?.(receipt?.response);
      if (authorized) await authorized;
      if (receipt) {
        if (fingerprint !== receipt.fingerprint || (receipt.response?.expiresAt ?? Infinity) <= now) {
          throw new ApiError("IDEMPOTENCY_CONFLICT");
        }
        if (!receipt.response) throw new ApiError("IDEMPOTENCY_IN_PROGRESS");
        if (!options.restore || (options.referenceOnly && !store.atomic)) return receipt.response;
        const restored = await options.restore(receipt.response);
        if (restored) return restored;
        admit();
        return execute(scope);
      }
      admit();
      const reservation = store.saveReceipt(scope, { fingerprint, expiresAt: now + receiptLifetimeMs });
      if (reservation) await reservation;
      try {
        const response = await execute(scope);
        await store.saveReceipt(scope, {
          fingerprint, response: store.atomic && options.referenceOnly ? { ...response, body: undefined } : response,
          expiresAt: Date.now() + receiptLifetimeMs,
        });
        return response;
      } catch (error) {
        await store.clearReceipt(scope);
        throw error;
      }
    };
    return store.atomic ? store.atomic(ctx.actor.id, `phase:${ctx.request.method}:${ctx.url.pathname.toLowerCase()}`, scope, run) : run();
  };
}
export type Mutate = ReturnType<typeof mutations>;

export function paginator(secret: string) {
  const key = createHash("sha256").update("courtside-phase-pagination\0").update(secret).digest();
  return <T, K extends [number, ...unknown[]] = [number, string]>(
    rows: T[], sortKey: (row: T) => K, ordering: 1 | -1 | ((a: K, b: K) => number),
    binding: unknown[], page: { cursor?: string; limit: number },
  ) => {
    const aad = Buffer.from(JSON.stringify(binding));
    const compare = typeof ordering === "function" ? ordering
      : (a: K, b: K) => ordering * (a[0] - b[0]) || String(a[1]).localeCompare(String(b[1]));
    let after: K | undefined;
    if (page.cursor) {
      try {
        const raw = Buffer.from(page.cursor, "base64url");
        if (raw.length <= 28 || raw.toString("base64url") !== page.cursor) throw new Error();
        const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
        decipher.setAAD(aad);
        decipher.setAuthTag(raw.subarray(12, 28));
        after = JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString()) as K;
      } catch {
        throw new ApiError("VALIDATION_ERROR");
      }
    }
    rows.sort((a, b) => compare(sortKey(a), sortKey(b)));
    const keyAfter = after;
    const eligible = keyAfter ? rows.filter((row) => compare(sortKey(row), keyAfter) > 0) : rows;
    const items = eligible.slice(0, page.limit);
    if (eligible.length <= page.limit) return { items, nextCursor: null };
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(aad);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(sortKey(items.at(-1)!))), cipher.final()]);
    return { items, nextCursor: Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url") };
  };
}
export type Paginate = ReturnType<typeof paginator>;
