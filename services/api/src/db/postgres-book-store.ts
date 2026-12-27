import { createDeepLinkClubAdapter, type ClubAdapter, type ClubSlot } from "@courtside/integrations";
import type { Pool, PoolClient } from "pg";
import type { Booking } from "../client/generated.js";
import { createBookingClubFixture, delayedFixturePaymentAction } from "../integrations/booking-fixture.js";
import { ApiError } from "../schemas/auth.js";
import { eventKey, type BookingClass, type BookRecord, type BookStore, type ConfiguredClub, type Replay, type StripeEventIdentity } from "./book-store.js";
import { serviceConnection, serviceTransaction } from "./service-transaction.js";

type ClubRow = Pick<ConfiguredClub["club"], "id" | "name" | "city" | "state" | "timezone"> & {
  external_booking_url: string | null;
};
type SlotRow = {
  id: string; starts_at: Date; ends_at: Date; price_cents: number; currency: string; court_name: string; court_id: string;
};
type ClassRow = {
  id: string; coach_id: string; title: string; starts_at: Date; ends_at: Date; timezone: string;
  currency: string; price_cents: number; max_players: number; age_eligibility: string; is_public: boolean; class_code?: string;
};
type ClassVenue = { name: string; address: string; city: string; state: string };
type BookingRow = {
  id: string; player_id: string; item: Booking["item"]; status: string; starts_at: Date; ends_at: Date; timezone: string;
  subtotal: number; fee: number; total: number; currency: string; created_at: Date; updated_at: Date;
  payment_state: Booking["paymentState"] | "pending" | null; failure_reason: Booking["failureReason"];
  retryable: boolean | null; payment_id: string | null;
  sync_status: string | null; booking_ref: string | null; hold_ref: string | null;
};

const clubColumns = "id, name, city, state, timezone, external_booking_url";
const classColumns = `c.id, c.coach_id, c.title, c.starts_at, c.ends_at, c.currency, c.price_cents, c.max_players,
  c.age_eligibility, c.is_public, coalesce(l.timezone, 'UTC') AS timezone`;
const ownedIds = `SELECT id, player_id FROM app.court_bookings
  UNION ALL SELECT id, player_id FROM app.coach_lessons
  UNION ALL SELECT id, player_id FROM app.class_rosters`;
const rowsByBooking = `
  SELECT b.id, b.player_id, jsonb_build_object('kind', 'court', 'clubId', b.club_id, 'slotRef', b.availability_id) AS item,
    b.status, b.starts_at, b.ends_at, c.timezone, b.subtotal_cents AS subtotal, b.platform_fee_cents AS fee,
    b.total_cents AS total, b.currency, b.created_at, b.updated_at, b.provider_sync_status AS sync_status,
    b.provider_booking_ref AS booking_ref,
    CASE WHEN h.status = 'converted' AND b.provider_booking_ref IS NULL THEN h.external_hold_id END AS hold_ref
  FROM app.court_bookings b JOIN app.clubs c ON c.id = b.club_id LEFT JOIN app.court_holds h ON h.id = b.hold_id
  UNION ALL
  SELECT l.id, l.player_id, jsonb_build_object('kind', 'lesson', 'coachUserId', l.coach_id,
    'startsAt', l.starts_at, 'endsAt', l.ends_at),
    l.status, l.starts_at, l.ends_at, coalesce(c.timezone, 'UTC'), l.rate_cents, l.platform_fee_cents, l.total_cents,
    l.currency, l.created_at, l.updated_at, NULL, NULL, NULL
  FROM app.coach_lessons l LEFT JOIN app.clubs c ON c.id = l.club_id
  UNION ALL
  SELECT r.id, r.player_id, jsonb_build_object('kind', 'class', 'classId', c.id),
    r.status, c.starts_at, c.ends_at, coalesce(l.timezone, 'UTC'), c.price_cents, 0, c.price_cents,
    c.currency, r.created_at, r.updated_at, NULL, NULL, NULL
  FROM app.class_rosters r JOIN app.coach_classes c ON c.id = r.class_id LEFT JOIN app.clubs l ON l.id = c.club_id`;
const bookingSelect = `SELECT b.*, coalesce(p.amount_cents - p.platform_fee_cents, b.subtotal) AS subtotal,
    coalesce(p.amount_cents, b.total) AS total, coalesce(p.platform_fee_cents, b.fee) AS fee,
    coalesce(p.currency, b.currency) AS currency, p.status AS payment_state,
    p.failure_reason, p.retryable, p.stripe_payment_intent_id AS payment_id
  FROM (${rowsByBooking}) b LEFT JOIN app.payments p ON p.id = b.id`;

function slot(row: SlotRow, timezone: string): ClubSlot {
  return {
    slotRef: row.id, startAt: row.starts_at.toISOString(), endAt: row.ends_at.toISOString(),
    clubTimeZone: timezone, quote: { currency: row.currency.toUpperCase(), amountMinor: row.price_cents },
  };
}

function classSession(row: ClassRow): BookingClass {
  return {
    id: row.id, coachUserId: row.coach_id, name: row.title, startsAt: row.starts_at.toISOString(),
    endsAt: row.ends_at.toISOString(), timezone: row.timezone, currency: row.currency.toUpperCase(),
    priceCents: row.price_cents, capacity: row.max_players, discoverable: row.is_public, code: row.class_code,
    allowsMinors: row.age_eligibility !== "adult", minorsOnly: row.age_eligibility === "junior",
  };
}

function bookingRecord(row: BookingRow): BookRecord {
  let status: Booking["status"];
  switch (row.status) {
    case "enrolled": case "attended": case "completed": case "confirmed": status = "confirmed"; break;
    case "cancellation_pending": status = row.failure_reason ? "failed" : "cancellation_pending"; break;
    case "cancelled": status = row.item.kind !== "court" && row.retryable && row.failure_reason ? "failed" : "cancelled"; break;
    case "failed": status = "failed"; break;
    default: status = row.failure_reason && row.payment_state !== "requires_action" ? "failed" : "pending";
  }
  const pendingOperation = row.sync_status !== "pending" ? undefined : row.booking_ref || status === "cancellation_pending"
    ? "cancel" : row.hold_ref || row.payment_id ? "book" : "hold";
  return {
    ownerId: row.player_id, inventoryBlocked: status !== "cancelled" && (status !== "failed" || !row.retryable),
    resourceConfirmed: row.item.kind === "court" ? row.sync_status === "synced" : status === "pending" || status === "confirmed",
    paymentId: row.payment_id ?? undefined, holdRef: row.hold_ref ?? undefined, bookingRef: row.booking_ref ?? undefined,
    pendingClub: pendingOperation ? { operation: pendingOperation, requestId: `${row.id}:${pendingOperation}` } : undefined,
    booking: {
      id: row.id, item: row.item.kind === "lesson" ? {
        ...row.item, startsAt: row.starts_at.toISOString(), endsAt: row.ends_at.toISOString(),
      } : row.item,
      status, startsAt: row.starts_at.toISOString(), endsAt: row.ends_at.toISOString(), timezone: row.timezone,
      pricing: { currency: row.currency.toUpperCase(), subtotalCents: row.subtotal, feeCents: row.fee, totalCents: row.total },
      paymentState: row.payment_state === "pending" ? "processing" : row.payment_state ?? "not_required",
      failureReason: status === "cancelled" ? null : row.failure_reason, retryable: row.retryable ?? false, paymentAction: null,
      createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(),
    },
  };
}

async function transaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export class PostgresBookStore implements BookStore {
  private readonly bookingAdapters = new Map<string, ClubAdapter>();
  private readonly clubFixtures = new Map<string, { inventory: string; adapter: ClubAdapter }>();

  constructor(private readonly appPool: Pool, private readonly servicePool: Pool, private readonly sandbox = false) {}

  async ready() {
    const { rows: [row] } = await this.servicePool.query<{ available: boolean }>(
      "SELECT to_regclass('app.booking_confirmation_outbox') IS NOT NULL AS available",
    );
    return row.available;
  }

  atomic<T>(work: () => Promise<T>) {
    return transaction(this.servicePool, (client) => serviceTransaction.run({ pool: this.servicePool, client }, work));
  }

  private get service() { return serviceConnection(this.servicePool); }

  private asUser<T>(userId: string, work: (client: PoolClient) => Promise<T>) {
    return transaction(this.appPool, async (client) => {
      await client.query("SELECT set_config('app.current_user_id', $1, true)", [userId]);
      return work(client);
    });
  }

  private async club(row: ClubRow): Promise<ConfiguredClub> {
    const url = row.external_booking_url && URL.parse(row.external_booking_url);
    const externalBookingUrl = url && url.protocol === "https:" ? url.href : null;
    const slots = externalBookingUrl || !this.sandbox ? [] : (await this.service.query<SlotRow>(
      `SELECT a.id, a.starts_at, a.ends_at, a.price_cents, a.currency, c.name AS court_name, c.id AS court_id
       FROM app.court_availability a JOIN app.courts c ON c.id = a.court_id
       WHERE a.club_id = $1 AND c.is_active AND a.status = 'open' AND a.starts_at > now() ORDER BY a.id`,
      [row.id],
    )).rows;
    const courtNames = Object.fromEntries(slots.map((entry) => [entry.id, entry.court_name]));
    const courtIds = Object.fromEntries(slots.map((entry) => [entry.id, entry.court_id]));
    const { rows: [config] } = this.sandbox && !externalBookingUrl ? await this.service.query<{
      adapter_config: Record<string, unknown>;
    }>("SELECT adapter_config FROM app.clubs WHERE id = $1", [row.id]) : { rows: [] };
    const options = config?.adapter_config ?? {};
    const flag = (name: string) => typeof options[name] === "boolean" ? options[name] : undefined;
    const availabilityFault = options.availabilityFault;
    const inventory = JSON.stringify([externalBookingUrl, row.timezone, slots, options]);
    const cached = this.clubFixtures.get(row.id);
    const fixture = cached?.inventory === inventory ? cached.adapter
      : externalBookingUrl ? createDeepLinkClubAdapter({ clubId: row.id, deepLinkUrl: externalBookingUrl })
      : createBookingClubFixture({
        clubId: row.id, slots: slots.map((entry) => slot(entry, row.timezone)),
        availabilityFault: !this.sandbox ? "outage"
          : availabilityFault === "outage" || availabilityFault === "timeout" ? availabilityFault : undefined,
        capabilities: this.sandbox ? { holds: flag("holds"), cancellations: flag("cancellations"), webhooks: flag("webhooks") }
          : { holds: false, cancellations: false },
      });
    if (fixture !== cached?.adapter) this.clubFixtures.set(row.id, { inventory, adapter: fixture });
    const forBooking = (requestId: string, create = false) => {
      const key = `${row.id}:${requestId.split(":", 1)[0]}`;
      const existing = this.bookingAdapters.get(key);
      if (existing) return existing;
      if (create) this.bookingAdapters.set(key, fixture);
      return fixture;
    };
    const adapter: ClubAdapter = externalBookingUrl || !this.sandbox ? fixture : {
      ...fixture,
      hold: (ref, requestId) => forBooking(requestId, true).hold(ref, requestId),
      book: (ref, requestId) => forBooking(requestId, true).book(ref, requestId),
      cancel: (ref, requestId) => forBooking(requestId).cancel(ref, requestId),
      reconcileOperation: (ref) => ("requestId" in ref ? forBooking(ref.requestId) : fixture).reconcileOperation(ref),
    };
    const { id, name, city, state, timezone } = row;
    const { holds, cancellations, webhooks, bookable } = adapter.capabilities;
    return {
      club: {
        id, name, city, state, timezone, externalBookingUrl, bookingMode: bookable ? "integrated" : "external_link",
        capabilities: { supportsHold: holds, supportsCancel: cancellations, supportsWebhooks: webhooks },
      },
      adapter, courtNames, courtIds, prioritySlotRefs: Array.isArray(options.prioritySlotRefs)
        ? options.prioritySlotRefs.filter((ref) => typeof ref === "string") : [],
    };
  }

  async listClubs(userId: string) {
    const rows = await this.asUser(userId, async (client) =>
      (await client.query<ClubRow>(`SELECT ${clubColumns} FROM app.clubs`)).rows);
    return Promise.all(rows.map((row) => this.club(row)));
  }

  async getClub(id: string, userId?: string) {
    const query = `SELECT ${clubColumns} FROM app.clubs WHERE id = $1`;
    const { rows: [row] } = userId
      ? await this.asUser(userId, (client) => client.query<ClubRow>(query, [id]))
      : await this.service.query<ClubRow>(query, [id]);
    return row && this.club(row);
  }

  async listClasses(userId: string) {
    return this.asUser(userId, async (client) => (await client.query<ClassRow>(
      `SELECT ${classColumns} FROM app.coach_classes c LEFT JOIN app.clubs l ON l.id = c.club_id
       WHERE c.is_public AND c.status = 'published' AND c.starts_at > now()`,
    )).rows.map(classSession));
  }

  async listCoachClasses(coachId: string) {
    return this.asUser(coachId, async (client) => (await client.query<ClassRow & { venue: ClassVenue | null }>(
      `SELECT ${classColumns},
         CASE WHEN l.id IS NOT NULL THEN jsonb_build_object(
           'name', l.name, 'address', l.address, 'city', l.city, 'state', l.state
         ) END AS venue
       FROM app.coach_classes c LEFT JOIN app.clubs l ON l.id = c.club_id
       WHERE c.coach_id = $1 AND c.status = 'published'
       ORDER BY c.starts_at ASC, c.id ASC`, [coachId],
    )).rows.map((row) => {
      const full = classSession(row);
      return {
        session: {
          id: full.id, coachUserId: full.coachUserId, name: full.name, startsAt: full.startsAt, endsAt: full.endsAt,
          timezone: full.timezone, currency: full.currency, priceCents: full.priceCents,
          ...(row.venue ? { venue: row.venue } : {}),
        },
        visibility: (row.is_public ? "discoverable" : "invite_only") as "discoverable" | "invite_only",
      };
    }));
  }

  async getClass(id: string, userId: string) {
    const { rows: [row] } = await this.asUser(userId, (client) => client.query<ClassRow>(
      `SELECT ${classColumns} FROM app.coach_classes c LEFT JOIN app.clubs l ON l.id = c.club_id
       WHERE c.id = $1 AND c.is_public AND c.status = 'published' AND c.starts_at > now()`, [id],
    ));
    return row && classSession(row);
  }

  async getClassByCode(code: string) {
    const { rows: [row] } = await this.service.query<ClassRow>(
      `SELECT ${classColumns} FROM app.coach_classes c LEFT JOIN app.clubs l ON l.id = c.club_id
       WHERE c.class_code = $1 AND c.status = 'published' AND c.starts_at > now()`, [code],
    );
    return row && classSession(row);
  }

  rememberSlots() {}

  async getSlot(clubId: string, slotRef: string) {
    const { rows: [row] } = await this.service.query<SlotRow & { timezone: string }>(
      `SELECT a.id, a.starts_at, a.ends_at, a.price_cents, a.currency, l.timezone
       FROM app.court_availability a JOIN app.courts c ON c.id = a.court_id JOIN app.clubs l ON l.id = a.club_id
       WHERE a.id::text = $2 AND a.club_id = $1 AND c.is_active AND a.status = 'open' AND a.starts_at > now()`,
      [clubId, slotRef],
    );
    return row && slot(row, row.timezone);
  }

  private async owned(ownerId: string, id?: string) {
    const { rows } = await this.asUser(ownerId, (client) => client.query<{ id: string }>(
      `SELECT id FROM (${ownedIds}) b WHERE player_id = $1 AND ($2::uuid IS NULL OR id = $2)`, [ownerId, id],
    ));
    if (!rows.length) return [];
    const bookings = await this.service.query<BookingRow>(
      `${bookingSelect} WHERE b.player_id = $1 AND b.id = ANY($2::uuid[]) ORDER BY b.created_at, b.id`,
      [ownerId, rows.map((row) => row.id)],
    );
    return bookings.rows.map(bookingRecord);
  }

  listOwned(ownerId: string) { return this.owned(ownerId); }

  async getOwned(ownerId: string, bookingId: string) { return (await this.owned(ownerId, bookingId))[0]; }

  async getByPayment(paymentId: string) {
    const { rows: [row] } = await this.service.query<BookingRow>(
      `${bookingSelect} WHERE p.stripe_payment_intent_id = $1`, [paymentId],
    );
    return row && bookingRecord(row);
  }

  async hasUnlinkedPaymentInFlight() {
    const { rows: [{ locked }] } = await this.service.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_xact_lock(hashtextextended('booking:payment-create', 0)) AS locked",
    );
    return !locked;
  }

  async isCourtReserved(clubId: string, slotRef: string) {
    const { rows: [{ reserved }] } = await this.service.query<{ reserved: boolean }>(
      `SELECT EXISTS (SELECT FROM app.court_bookings WHERE club_id = $1 AND availability_id::text = $2 AND
         (status IN ('confirmed', 'cancellation_pending') OR (status = 'pending' AND expires_at > now()))) AS reserved`,
      [clubId, slotRef],
    );
    return reserved;
  }

  async reserve(record: BookRecord, capacity?: number) {
    const { ownerId, booking: { id, item, startsAt, endsAt, pricing } } = record;
    const { currency, subtotalCents, feeCents, totalCents } = pricing;
    if (totalCents) await this.service.query(
      "SELECT pg_advisory_xact_lock_shared(hashtextextended('booking:payment-create', 0))",
    );
    await this.service.query("SAVEPOINT booking_reservation");
    try {
      if (item.kind === "court") {
        const inserted = await this.service.query(
          `INSERT INTO app.court_bookings (id, player_id, club_id, court_id, availability_id, starts_at, ends_at,
             expires_at, subtotal_cents, platform_fee_cents, total_cents, currency)
           SELECT $1, $2, a.club_id, a.court_id, a.id, a.starts_at, a.ends_at,
             least(a.starts_at, clock_timestamp() + interval '30 minutes'), $5, $6, $7, $8
           FROM app.court_availability a JOIN app.courts c ON c.id = a.court_id
           WHERE a.id::text = $3 AND a.club_id = $4 AND a.starts_at > clock_timestamp()
             AND a.status = 'open' AND c.is_active AND a.price_cents = $5 AND a.currency = $8`,
          [id, ownerId, item.slotRef, item.clubId, subtotalCents, feeCents, totalCents, currency.toLowerCase()],
        );
        if (!inserted.rowCount) throw new ApiError("BOOKING_UNAVAILABLE");
      } else if (item.kind === "lesson") {
        await this.service.query("SELECT pg_advisory_xact_lock(hashtextextended('coach:' || $1, 0))", [item.coachUserId]);
        const { rowCount } = await this.service.query(
          `SELECT 1 FROM app.coach_lessons WHERE coach_id = $1 AND status IN ('requested', 'confirmed')
             AND starts_at < $3 AND ends_at > $2
           UNION ALL SELECT 1 FROM app.coach_classes WHERE coach_id = $1 AND status = 'published'
             AND starts_at < $3 AND ends_at > $2 LIMIT 1`, [item.coachUserId, startsAt, endsAt],
        );
        if (rowCount) throw new ApiError("BOOKING_CONFLICT");
        const inserted = await this.service.query(
          `INSERT INTO app.coach_lessons (id, player_id, coach_id, club_id, court_id, starts_at, ends_at,
             rate_cents, platform_fee_cents, total_cents, currency)
           SELECT $1, $2, coach_id, club_id, court_id, starts_at, ends_at, $6, $7, $8, $9
           FROM app.coach_openings WHERE coach_id = $3 AND starts_at = $4 AND ends_at = $5 AND status = 'open'
             AND starts_at > clock_timestamp() AND ($10::text IS NULL OR id::text = $10)
             AND rate_cents = $6 AND currency = $9`,
          [id, ownerId, item.coachUserId, startsAt, endsAt, subtotalCents, feeCents, totalCents, currency.toLowerCase(), item.slotRef],
        );
        if (!inserted.rowCount) throw new ApiError("BOOKING_UNAVAILABLE");
      } else {
        await this.service.query("SELECT pg_advisory_xact_lock(hashtextextended('class:' || $1, 0))", [item.classId]);
        const { rows } = await this.service.query<BookingRow>(
          `${bookingSelect} WHERE b.item->>'kind' = 'class' AND b.item->>'classId' = $1
             AND b.status IN ('pending', 'enrolled', 'attended')`, [item.classId],
        );
        const existing = rows.find((row) => row.player_id === ownerId);
        if (existing) {
          const current = bookingRecord(existing);
          if (current.booking.status === "failed") throw new ApiError("BOOKING_CONFLICT");
          await this.service.query("RELEASE SAVEPOINT booking_reservation");
          return { record: current, created: false };
        }
        if (capacity !== undefined && rows.length >= capacity) throw new ApiError("BOOKING_UNAVAILABLE");
        await this.service.query(
          "INSERT INTO app.class_rosters (id, class_id, player_id) VALUES ($1, $2, $3)", [id, item.classId, ownerId],
        );
      }
      await this.service.query("RELEASE SAVEPOINT booking_reservation");
      return { record, created: true };
    } catch (error) {
      await this.service.query("ROLLBACK TO SAVEPOINT booking_reservation");
      await this.service.query("RELEASE SAVEPOINT booking_reservation");
      if (error && typeof error === "object" && "code" in error && ["23P01", "23505"].includes(String(error.code))) {
        throw new ApiError("BOOKING_CONFLICT");
      }
      throw error;
    }
  }

  async save(record: BookRecord) {
    const { booking, ownerId, holdRef, bookingRef, pendingClub, resourceConfirmed } = record;
    const { id, item, pricing, paymentState, failureReason, retryable, status } = booking;
    if (item.kind === "court") {
      if (holdRef) {
        await this.service.query(
          `INSERT INTO app.court_holds (id, availability_id, court_id, club_id, player_id, starts_at, ends_at,
             status, expires_at, external_hold_id)
           SELECT id, availability_id, court_id, club_id, player_id, starts_at, ends_at, 'converted', expires_at, $2
           FROM app.court_bookings WHERE id = $1 ON CONFLICT (id) DO UPDATE SET status = 'converted', external_hold_id = $2`,
          [id, holdRef],
        );
      } else {
        await this.service.query("UPDATE app.court_holds SET status = $2 WHERE id = $1", [id, bookingRef ? "converted" : "released"]);
      }
      await this.service.query(
        `UPDATE app.court_bookings SET status = $2, provider_booking_ref = $3, provider_sync_status = $4,
           hold_id = coalesce(hold_id, (SELECT id FROM app.court_holds WHERE id = $1)) WHERE id = $1`,
        [id, status === "failed" && record.inventoryBlocked ? "cancellation_pending" : status, bookingRef ?? null,
          pendingClub ? "pending" : resourceConfirmed ? "synced" : "not_required"],
      );
    } else {
      const removed = status === "cancelled" || (status === "failed" && !record.inventoryBlocked);
      if (item.kind === "class") {
        await this.service.query(
          `UPDATE app.class_rosters SET status = $2,
             enrolled_at = CASE WHEN $2 = 'enrolled' THEN coalesce(enrolled_at, clock_timestamp()) ELSE enrolled_at END
           WHERE id = $1`,
          [id, removed ? "cancelled" : status === "confirmed" ? "enrolled" : "pending"],
        );
      } else {
        await this.service.query(
          "UPDATE app.coach_lessons SET status = $2 WHERE id = $1",
          [id, removed ? "cancelled" : status === "confirmed" ? "confirmed" : "requested"],
        );
        if (removed || status === "confirmed") await this.service.query(
          `UPDATE app.coach_openings SET status = $4 WHERE coach_id = $1 AND starts_at = $2 AND ends_at = $3
             AND status = $5`,
          [item.coachUserId, booking.startsAt, booking.endsAt, removed ? "open" : "booked", removed ? "booked" : "open"],
        );
      }
    }
    await this.service.query(
      `INSERT INTO app.payments (id, payer_id, booking_id, lesson_id, class_id, amount_cents, platform_fee_cents,
         currency, status, failure_reason, retryable, stripe_payment_intent_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (id) DO UPDATE SET status = $9, failure_reason = $10, retryable = $11, stripe_payment_intent_id = $12`,
      [id, ownerId, item.kind === "court" ? id : null, item.kind === "lesson" ? id : null,
        item.kind === "class" ? item.classId : null, pricing.totalCents, pricing.feeCents, pricing.currency.toLowerCase(),
        paymentState, status === "cancelled" ? null : failureReason, retryable, record.paymentId ?? null],
    );
    if (paymentState === "refunded" && pricing.totalCents) await this.service.query(
      `INSERT INTO app.refunds (id, payment_id, payer_id, amount_cents, currency, status, stripe_refund_id)
       VALUES ($1, $1, $2, $3, $4, 'succeeded', $5) ON CONFLICT (id) DO NOTHING`,
      [id, ownerId, pricing.totalCents, pricing.currency.toLowerCase(), record.refundId ?? null],
    );
  }

  private async tryLock(key: string) {
    const { rows: [{ locked }] } = await this.service.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS locked", [key],
    );
    return locked;
  }

  async startRequest(scope: string, fingerprint: string) {
    if (!await this.tryLock(`idempotency:${scope}`)) throw new ApiError("IDEMPOTENCY_IN_PROGRESS");
    const [userId, operation, key] = JSON.parse(scope) as [string, string, string];
    await this.service.query(
      `DELETE FROM app.idempotency_keys WHERE user_id = $1 AND operation = $2 AND key = $3
       AND completed_at <= statement_timestamp() - interval '24 hours'`, [userId, operation, key],
    );
    const { rows: [row] } = await this.service.query<{ request_fingerprint: string; response_body: Replay | null }>(
      "SELECT request_fingerprint, response_body FROM app.idempotency_keys WHERE user_id = $1 AND operation = $2 AND key = $3",
      [userId, operation, key],
    );
    if (!row) return undefined;
    if (row.request_fingerprint !== fingerprint) throw new ApiError("IDEMPOTENCY_CONFLICT");
    if (!row.response_body) throw new ApiError("IDEMPOTENCY_IN_PROGRESS");
    const replay = row.response_body;
    if (this.sandbox && "response" in replay && replay.response.status === 201 && replay.response.body.paymentState === "requires_action") {
      const booking = await this.getOwned(userId, replay.response.body.id);
      if (booking?.paymentId) {
        replay.response.body.paymentAction = delayedFixturePaymentAction(booking.paymentId);
      }
    }
    return replay;
  }

  async finishRequest(scope: string, fingerprint: string, replay: Replay) {
    const keys = JSON.parse(scope) as [string, string, string];
    const safe = "error" in replay ? replay : {
      response: { ...replay.response, body: { ...replay.response.body, paymentAction: null } },
    };
    const status = "error" in safe ? new ApiError(safe.error).status : safe.response.status;
    await this.service.query(
      "INSERT INTO app.idempotency_keys (user_id, operation, key, request_fingerprint) VALUES ($1, $2, $3, $4)",
      [...keys, fingerprint],
    );
    await this.service.query(
      `UPDATE app.idempotency_keys SET response_status = $4, response_body = $5, completed_at = clock_timestamp()
       WHERE user_id = $1 AND operation = $2 AND key = $3`, [...keys, status, JSON.stringify(safe)],
    );
  }

  forgetRequest() {}
  lockBooking(id: string) { return this.tryLock(`booking:${id}`); }
  unlockBooking() {}

  async startEvent(event: StripeEventIdentity) {
    const key = eventKey(event);
    if (!await this.tryLock(`stripe-event:${key}`)) throw new ApiError("WEBHOOK_UNAVAILABLE");
    const { rows } = await this.service.query(
      "SELECT 1 FROM app.payment_events WHERE stripe_event_id = $1 AND processed_at IS NOT NULL", [key],
    );
    return !rows.length;
  }

  async finishEvent(event: StripeEventIdentity, record?: BookRecord) {
    if (record) await this.save(record);
    await this.service.query(
      `INSERT INTO app.payment_events (stripe_event_id, event_type, payment_id, processed_at)
       VALUES ($1, $2, $3, clock_timestamp()) ON CONFLICT (stripe_event_id) DO UPDATE
       SET payment_id = excluded.payment_id, processed_at = excluded.processed_at`,
      [eventKey(event), event.type, record?.booking.id ?? null],
    );
  }

  retryEvent() {}
}
