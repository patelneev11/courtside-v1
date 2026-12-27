import { createStripeConnectExpressTestStub } from "@courtside/integrations";
import type { BookStore } from "./db/book-store.js";
import type { AccountRecord } from "./db/types.js";
import { created, ok, route, type Mutate } from "./phase-http.js";
import { ApiError } from "./schemas/auth.js";

export type CoachConnectStatus = {
  mode: "sandbox";
  onboardingState: "not_started" | "pending" | "complete";
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
};

export type CoachConnectOnboarding = {
  url: string;
  expiresAt: string;
};

export type CoachPayout = {
  id: string;
  currency: string;
  amountCents: number;
  status: "pending" | "in_transit" | "paid" | "failed" | "canceled";
  createdAt: string;
  estimatedArrivalAt: string | null;
};

export type CoachPayoutPage = {
  items: CoachPayout[];
  nextCursor: string | null;
};

export interface CoachConnectService {
  getStatus(coachId: string): Promise<CoachConnectStatus>;
  createOnboarding(coachId: string, idempotencyKey: string): Promise<CoachConnectOnboarding>;
  listPayouts(coachId: string, options: { cursor?: string; limit: number }): Promise<CoachPayoutPage>;
}

function mapOnboardingState(status: "not_started" | "in_progress" | "complete"): CoachConnectStatus["onboardingState"] {
  return status === "in_progress" ? "pending" : status;
}

export function createSandboxCoachConnectService(
  origin: string,
  testKey = "sk_test_courtside_connect_sandbox",
): CoachConnectService {
  const stub = createStripeConnectExpressTestStub(testKey);
  const accountByCoach = new Map<string, string>();
  const payoutsByCoach = new Map<string, CoachPayout[]>();
  const callbackOrigin = origin === "https://courtside.app" || origin === "https://app.courtside.app" || origin === "https://coach.courtside.app"
    ? origin
    : "https://coach.courtside.app";

  return {
    async getStatus(coachId) {
      const accountId = accountByCoach.get(coachId);
      if (!accountId) {
        return { mode: "sandbox", onboardingState: "not_started", chargesEnabled: false, payoutsEnabled: false };
      }
      const status = await stub.getAccountStatus(accountId, coachId);
      return {
        mode: "sandbox",
        onboardingState: mapOnboardingState(status.onboardingStatus),
        chargesEnabled: status.chargesEnabled,
        payoutsEnabled: status.payoutsEnabled,
      };
    },

    async createOnboarding(coachId, idempotencyKey) {
      let accountId = accountByCoach.get(coachId);
      if (!accountId) {
        const account = await stub.createExpressAccount(coachId, `courtside-connect-account:${coachId}`);
        accountId = account.id;
        accountByCoach.set(coachId, accountId);
      }
      const current = await stub.getAccountStatus(accountId, coachId);
      if (current.onboardingStatus === "not_started") {
        await stub.setTestAccountOnboardingStatus(accountId, "in_progress");
      }
      const link = await stub.createOnboardingLink(accountId, coachId, `courtside-connect-link:${coachId}:${idempotencyKey}`, {
        returnUrl: `${callbackOrigin}/coach/payouts?status=return`,
        refreshUrl: `${callbackOrigin}/coach/payouts?status=refresh`,
      });
      return { url: link.url, expiresAt: new Date(link.expiresAt * 1000).toISOString() };
    },

    async listPayouts(coachId, { cursor, limit }) {
      const all = payoutsByCoach.get(coachId) ?? [];
      const offset = cursor === undefined ? 0 : Number(cursor);
      if (!Number.isInteger(offset) || offset < 0 || (cursor !== undefined && String(offset) !== cursor)) {
        throw new ApiError("VALIDATION_ERROR");
      }
      const items = all.slice(offset, offset + limit);
      const nextCursor = offset + items.length < all.length ? String(offset + items.length) : null;
      return { items, nextCursor };
    },
  };
}

function parseLimit(raw: string | null) {
  if (raw === null) return 20;
  if (!/^\d+$/.test(raw)) throw new ApiError("VALIDATION_ERROR");
  const value = Number(raw);
  if (value < 1 || value > 100) throw new ApiError("VALIDATION_ERROR");
  return value;
}

function requireAdultCoach(
  actor: AccountRecord,
  minorCode: "MINOR_COACH_PAYOUT_RESTRICTED" | "MINOR_COACH_CLASS_RESTRICTED" = "MINOR_COACH_PAYOUT_RESTRICTED",
) {
  if (!actor.roles.includes("coach")) throw new ApiError("FORBIDDEN");
  if (actor.isMinor) throw new ApiError(minorCode);
  if (actor.ageScreenedAt === null) throw new ApiError("AGE_INELIGIBLE");
}

function paginate<T>(all: readonly T[], cursor: string | undefined, limit: number) {
  const offset = cursor === undefined ? 0 : Number(cursor);
  if (!Number.isInteger(offset) || offset < 0 || (cursor !== undefined && String(offset) !== cursor)) {
    throw new ApiError("VALIDATION_ERROR");
  }
  const items = all.slice(offset, offset + limit);
  const nextCursor = offset + items.length < all.length ? String(offset + items.length) : null;
  return { items, nextCursor };
}

export function coachConnectRoutes(service: CoachConnectService | undefined, mutate: Mutate, bookStore?: BookStore) {
  return [
    route("GET", "/coaches/me/classes", async (ctx) => {
      requireAdultCoach(ctx.actor, "MINOR_COACH_CLASS_RESTRICTED");
      const limit = parseLimit(ctx.url.searchParams.get("limit"));
      const cursor = ctx.url.searchParams.get("cursor") ?? undefined;
      const classes = bookStore?.listCoachClasses ? await bookStore.listCoachClasses(ctx.actor.id) : [];
      return ok(paginate(classes, cursor, limit));
    }),
    route("GET", "/coaches/me/connect", async (ctx) => {
      requireAdultCoach(ctx.actor);
      if (!service) throw new ApiError("BOOKING_PROVIDER_UNAVAILABLE");
      return ok(await service.getStatus(ctx.actor.id));
    }),
    route("POST", "/coaches/me/connect/onboarding", (ctx) => mutate(ctx, null, async () => {
      if (!service) throw new ApiError("BOOKING_PROVIDER_UNAVAILABLE");
      const rawKey = ctx.request.headers["idempotency-key"];
      const key = typeof rawKey === "string" ? rawKey.trim() : "";
      return created(await service.createOnboarding(ctx.actor.id, key));
    }, { limited: true, authorize: () => requireAdultCoach(ctx.actor) })),
    route("GET", "/coaches/me/payouts", async (ctx) => {
      requireAdultCoach(ctx.actor);
      if (!service) throw new ApiError("BOOKING_PROVIDER_UNAVAILABLE");
      const limit = parseLimit(ctx.url.searchParams.get("limit"));
      const cursor = ctx.url.searchParams.get("cursor") ?? undefined;
      return ok(await service.listPayouts(ctx.actor.id, { cursor, limit }));
    }),
  ];
}
