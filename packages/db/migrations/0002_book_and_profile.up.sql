BEGIN;

CREATE SCHEMA IF NOT EXISTS courtside_booking_extensions;
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA courtside_booking_extensions;

ALTER TABLE app.users ADD COLUMN age_screened_at timestamptz;

GRANT INSERT (user_id, display_name, self_reported_utr, self_reported_ntrp, courtside_rating,
  rating_confidence, dominant_hand, backhand_style, preferred_surface, home_city, home_state,
  home_zip, home_radius_miles) ON app.player_profiles TO courtside_service;
CREATE POLICY player_profiles_service_insert ON app.player_profiles FOR INSERT TO courtside_service
  WITH CHECK (EXISTS (
    SELECT FROM app.user_roles WHERE user_id = player_profiles.user_id AND role = 'player'
  ));

CREATE TABLE app.clubs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  external_provider text,
  external_club_id text,
  external_booking_url text,
  adapter_config jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(adapter_config) = 'object'),
  address text NOT NULL,
  city text NOT NULL,
  state text NOT NULL,
  zip text NOT NULL,
  latitude numeric(9,6) CHECK (latitude BETWEEN -90 AND 90),
  longitude numeric(9,6) CHECK (longitude BETWEEN -180 AND 180),
  timezone text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  is_public boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((external_provider IS NULL) = (external_club_id IS NULL)),
  UNIQUE (external_provider, external_club_id)
);

CREATE TABLE app.courts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id uuid NOT NULL REFERENCES app.clubs(id),
  name text NOT NULL,
  surface text NOT NULL CHECK (surface IN ('hard', 'clay', 'grass')),
  is_indoor boolean NOT NULL DEFAULT false,
  has_lights boolean NOT NULL DEFAULT false,
  external_court_id text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (club_id, external_court_id),
  UNIQUE (club_id, id)
);

CREATE TABLE app.coach_openings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  coach_id uuid NOT NULL REFERENCES app.coach_profiles(user_id) ON DELETE RESTRICT,
  club_id uuid REFERENCES app.clubs(id) ON DELETE RESTRICT,
  court_id uuid,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  rate_cents integer NOT NULL CHECK (rate_cents >= 0),
  currency text NOT NULL DEFAULT 'usd' CHECK (currency ~ '^[a-z]{3}$'),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'booked', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at AND ends_at - starts_at <= interval '8 hours'),
  CHECK (court_id IS NULL OR club_id IS NOT NULL),
  FOREIGN KEY (club_id, court_id) REFERENCES app.courts(club_id, id) ON DELETE RESTRICT,
  EXCLUDE USING gist (coach_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&)
    WHERE (status IN ('open', 'booked'))
);

CREATE TABLE app.court_availability (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  court_id uuid NOT NULL,
  club_id uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  price_cents integer NOT NULL CHECK (price_cents >= 0),
  currency text NOT NULL DEFAULT 'usd' CHECK (currency ~ '^[a-z]{3}$'),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'held', 'booked', 'blocked')),
  external_slot_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  FOREIGN KEY (club_id, court_id) REFERENCES app.courts(club_id, id),
  UNIQUE (court_id, external_slot_id),
  UNIQUE (id, club_id, court_id, starts_at, ends_at),
  EXCLUDE USING gist (court_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&)
);

CREATE TABLE app.court_holds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  availability_id uuid NOT NULL,
  court_id uuid NOT NULL,
  club_id uuid NOT NULL,
  player_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'converted', 'released', 'expired')),
  expires_at timestamptz NOT NULL,
  external_hold_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  CHECK (expires_at <= starts_at),
  FOREIGN KEY (availability_id, club_id, court_id, starts_at, ends_at)
    REFERENCES app.court_availability(id, club_id, court_id, starts_at, ends_at),
  UNIQUE (id, availability_id, player_id),
  UNIQUE (court_id, external_hold_id)
);

CREATE TABLE app.court_bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  club_id uuid NOT NULL,
  court_id uuid NOT NULL,
  availability_id uuid NOT NULL,
  hold_id uuid UNIQUE,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'confirmed', 'cancellation_pending', 'cancelled', 'failed')),
  expires_at timestamptz,
  subtotal_cents integer NOT NULL DEFAULT 0 CHECK (subtotal_cents >= 0),
  platform_fee_cents integer NOT NULL DEFAULT 0 CHECK (platform_fee_cents >= 0),
  total_cents integer NOT NULL DEFAULT 0 CHECK (total_cents >= 0),
  currency text NOT NULL DEFAULT 'usd' CHECK (currency ~ '^[a-z]{3}$'),
  split_payment_enabled boolean NOT NULL DEFAULT false,
  confirmation_code text UNIQUE,
  provider_booking_ref text,
  provider_sync_status text NOT NULL DEFAULT 'not_required'
    CHECK (provider_sync_status IN ('not_required', 'pending', 'synced', 'failed')),
  provider_synced_at timestamptz,
  cancelled_at timestamptz,
  cancellation_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  CHECK (status <> 'pending' OR expires_at IS NOT NULL),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  UNIQUE (id, player_id),
  UNIQUE (id, split_payment_enabled),
  FOREIGN KEY (availability_id, club_id, court_id, starts_at, ends_at)
    REFERENCES app.court_availability(id, club_id, court_id, starts_at, ends_at),
  FOREIGN KEY (hold_id, availability_id, player_id) REFERENCES app.court_holds(id, availability_id, player_id),
  EXCLUDE USING gist (court_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&)
    WHERE (status IN ('pending', 'confirmed', 'cancellation_pending'))
);

CREATE TABLE app.coach_lessons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  coach_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  player_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  club_id uuid REFERENCES app.clubs(id),
  court_id uuid,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested', 'confirmed', 'completed', 'cancelled')),
  rate_cents integer NOT NULL DEFAULT 0 CHECK (rate_cents >= 0),
  platform_fee_cents integer NOT NULL DEFAULT 0 CHECK (platform_fee_cents >= 0),
  total_cents integer NOT NULL DEFAULT 0 CHECK (total_cents >= 0),
  currency text NOT NULL DEFAULT 'usd' CHECK (currency ~ '^[a-z]{3}$'),
  notes text,
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  CHECK (coach_id <> player_id),
  CHECK (court_id IS NULL OR club_id IS NOT NULL),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  FOREIGN KEY (club_id, court_id) REFERENCES app.courts(club_id, id),
  UNIQUE (id, coach_id, player_id),
  UNIQUE (id, player_id),
  EXCLUDE USING gist (coach_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&)
    WHERE (status = 'confirmed'),
  EXCLUDE USING gist (court_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&)
    WHERE (status = 'confirmed' AND court_id IS NOT NULL)
);

CREATE TABLE app.coach_classes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  coach_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  club_id uuid REFERENCES app.clubs(id),
  court_id uuid,
  title text NOT NULL,
  description text,
  class_code text NOT NULL UNIQUE DEFAULT gen_random_uuid()::text,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  recurrence_rule text CHECK (recurrence_rule IS NULL),
  max_players integer NOT NULL CHECK (max_players > 0),
  age_eligibility text NOT NULL DEFAULT 'adult' CHECK (age_eligibility IN ('adult', 'junior', 'all_ages')),
  price_cents integer NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
  currency text NOT NULL DEFAULT 'usd' CHECK (currency ~ '^[a-z]{3}$'),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'cancelled')),
  is_public boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  CHECK (ends_at - starts_at <= interval '8 hours'),
  CHECK (court_id IS NULL OR club_id IS NOT NULL),
  FOREIGN KEY (club_id, court_id) REFERENCES app.courts(club_id, id),
  UNIQUE (id, coach_id)
);

CREATE TABLE app.class_rosters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id uuid NOT NULL REFERENCES app.coach_classes(id) ON DELETE CASCADE,
  player_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'enrolled', 'attended', 'cancelled')),
  enrolled_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status NOT IN ('enrolled', 'attended') OR enrolled_at IS NOT NULL),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL))
);

CREATE TABLE app.class_waitlists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id uuid NOT NULL REFERENCES app.coach_classes(id) ON DELETE CASCADE,
  player_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  position integer CHECK (position > 0),
  status text NOT NULL DEFAULT 'waiting'
    CHECK (status IN ('waiting', 'offered', 'promoted', 'expired', 'cancelled')),
  offered_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at IS NULL OR (offered_at IS NOT NULL AND expires_at > offered_at)),
  UNIQUE (class_id, player_id)
);

CREATE TABLE app.subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  audience text NOT NULL CHECK (audience IN ('player', 'coach')),
  tier text NOT NULL,
  billing_interval text CHECK (billing_interval IN ('month', 'year')),
  status text NOT NULL CHECK (status IN ('incomplete', 'trialing', 'active', 'past_due', 'cancelled')),
  trial_ends_at timestamptz,
  current_period_start timestamptz,
  current_period_end timestamptz,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  stripe_customer_id text,
  stripe_subscription_id text UNIQUE,
  stripe_price_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((audience = 'player' AND tier IN ('qualis', 'masters', 'grand_slam'))
    OR (audience = 'coach' AND tier IN ('starter_coach', 'tour_pro_coach'))),
  CHECK (current_period_end IS NULL
    OR (current_period_start IS NOT NULL AND current_period_end > current_period_start)),
  UNIQUE (id, user_id)
);

CREATE TABLE app.payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payer_id uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  booking_id uuid,
  booking_split boolean CHECK (booking_split IS TRUE OR booking_split IS NULL),
  booking_owner_id uuid GENERATED ALWAYS AS (
    CASE WHEN booking_split IS NULL THEN payer_id END
  ) STORED,
  lesson_id uuid,
  class_id uuid REFERENCES app.coach_classes(id) ON DELETE RESTRICT,
  subscription_id uuid,
  amount_cents integer NOT NULL CHECK (amount_cents >= 0),
  platform_fee_cents integer NOT NULL DEFAULT 0 CHECK (platform_fee_cents >= 0),
  stripe_fee_cents integer NOT NULL DEFAULT 0 CHECK (stripe_fee_cents >= 0),
  currency text NOT NULL DEFAULT 'usd' CHECK (currency ~ '^[a-z]{3}$'),
  status text NOT NULL CHECK (status IN (
    'pending', 'not_required', 'requires_action', 'processing', 'succeeded', 'failed', 'refunded', 'canceled'
  )),
  failure_reason text CHECK (failure_reason IN ('payment_declined', 'card_expired',
    'payment_requires_action_timeout', 'provider_rejected', 'hold_expired', 'internal_error')),
  retryable boolean NOT NULL DEFAULT false,
  stripe_payment_intent_id text UNIQUE,
  stripe_checkout_session_id text UNIQUE,
  stripe_charge_id text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(booking_id, lesson_id, class_id, subscription_id) = 1),
  FOREIGN KEY (booking_id, booking_owner_id) REFERENCES app.court_bookings(id, player_id) ON DELETE RESTRICT,
  FOREIGN KEY (booking_id, booking_split) REFERENCES app.court_bookings(id, split_payment_enabled) ON DELETE RESTRICT,
  FOREIGN KEY (lesson_id, payer_id) REFERENCES app.coach_lessons(id, player_id) ON DELETE RESTRICT,
  FOREIGN KEY (subscription_id, payer_id) REFERENCES app.subscriptions(id, user_id) ON DELETE RESTRICT,
  UNIQUE (id, payer_id, currency)
);

CREATE TABLE app.refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL,
  payer_id uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  currency text NOT NULL DEFAULT 'usd',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed', 'canceled')),
  reason text,
  stripe_refund_id text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (payment_id, payer_id, currency) REFERENCES app.payments(id, payer_id, currency) ON DELETE RESTRICT
);

CREATE TABLE app.payouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  coach_id uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  amount_cents integer NOT NULL CHECK (amount_cents >= 0),
  platform_commission_cents integer NOT NULL DEFAULT 0 CHECK (platform_commission_cents >= 0),
  currency text NOT NULL DEFAULT 'usd' CHECK (currency ~ '^[a-z]{3}$'),
  status text NOT NULL CHECK (status IN ('pending', 'paid', 'failed', 'cancelled')),
  stripe_connect_account_id text NOT NULL,
  stripe_transfer_id text UNIQUE,
  stripe_payout_id text UNIQUE,
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (period_end > period_start)
);

CREATE TABLE app.coach_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  coach_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  player_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  lesson_id uuid,
  class_id uuid,
  rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment text,
  is_verified boolean NOT NULL DEFAULT true,
  is_public boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(lesson_id, class_id) = 1),
  CHECK (coach_id <> player_id),
  CHECK (NOT is_public OR is_verified),
  FOREIGN KEY (lesson_id, coach_id, player_id) REFERENCES app.coach_lessons(id, coach_id, player_id)
    ON DELETE CASCADE,
  FOREIGN KEY (class_id, coach_id) REFERENCES app.coach_classes(id, coach_id) ON DELETE CASCADE
);

CREATE TABLE app.player_bag_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app.player_profiles(user_id) ON DELETE CASCADE,
  item_type text NOT NULL,
  brand text NOT NULL,
  model text NOT NULL,
  string_setup text,
  string_tension_lbs numeric(5,2) CHECK (string_tension_lbs > 0),
  is_primary boolean NOT NULL DEFAULT false,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.reservation_guards (
  resource_type text NOT NULL CHECK (resource_type IN ('court', 'coach', 'class', 'booking', 'payment')),
  resource_id uuid NOT NULL,
  PRIMARY KEY (resource_type, resource_id)
);

CREATE TABLE app.idempotency_keys (
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  operation text NOT NULL CHECK (operation <> ''),
  key text NOT NULL CHECK (length(key) BETWEEN 1 AND 255),
  request_fingerprint text NOT NULL CHECK (request_fingerprint <> ''),
  response_status integer CHECK (response_status BETWEEN 200 AND 599),
  response_body jsonb,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, operation, key),
  CHECK ((completed_at IS NULL AND response_status IS NULL AND response_body IS NULL)
    OR (completed_at IS NOT NULL AND completed_at >= created_at AND response_status IS NOT NULL AND response_body IS NOT NULL))
);

CREATE TABLE app.payment_events (
  stripe_event_id text PRIMARY KEY,
  event_type text NOT NULL,
  payment_id uuid REFERENCES app.payments(id) ON DELETE RESTRICT,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.booking_confirmation_outbox (
  court_booking_id uuid REFERENCES app.court_bookings(id) ON DELETE CASCADE,
  lesson_id uuid REFERENCES app.coach_lessons(id) ON DELETE CASCADE,
  roster_id uuid REFERENCES app.class_rosters(id) ON DELETE CASCADE,
  booking_id uuid GENERATED ALWAYS AS (coalesce(court_booking_id, lesson_id, roster_id)) STORED,
  channel text NOT NULL CHECK (channel IN ('push', 'email')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'skipped', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (booking_id, channel),
  CHECK (num_nonnulls(court_booking_id, lesson_id, roster_id) = 1)
);

CREATE INDEX court_availability_club_time_idx ON app.court_availability (club_id, starts_at, ends_at);
CREATE INDEX court_availability_open_court_time_idx ON app.court_availability (court_id, starts_at)
  WHERE status IN ('open', 'held');
CREATE INDEX court_holds_club_time_idx ON app.court_holds (club_id, starts_at, ends_at);
CREATE INDEX court_holds_player_idx ON app.court_holds (player_id);
CREATE INDEX court_holds_active_expiry_idx ON app.court_holds (expires_at) WHERE status = 'active';
CREATE UNIQUE INDEX court_holds_active_slot_idx ON app.court_holds (availability_id)
  WHERE status = 'active';
CREATE INDEX court_bookings_player_time_idx ON app.court_bookings (player_id, starts_at);
CREATE INDEX court_bookings_court_time_idx ON app.court_bookings (court_id, starts_at, ends_at);
CREATE UNIQUE INDEX court_bookings_live_slot_idx ON app.court_bookings (availability_id)
  WHERE status IN ('pending', 'confirmed', 'cancellation_pending');
CREATE INDEX coach_lessons_coach_time_idx ON app.coach_lessons (coach_id, starts_at);
CREATE INDEX coach_openings_open_coach_time_idx ON app.coach_openings (coach_id, starts_at)
  WHERE status = 'open';
CREATE INDEX coach_lessons_player_time_idx ON app.coach_lessons (player_id, starts_at);
CREATE INDEX coach_classes_coach_time_idx ON app.coach_classes (coach_id, starts_at);
CREATE INDEX coach_classes_club_time_idx ON app.coach_classes (club_id, starts_at);
CREATE UNIQUE INDEX class_rosters_active_player_idx ON app.class_rosters (class_id, player_id)
  WHERE status <> 'cancelled';
CREATE INDEX class_rosters_player_class_idx ON app.class_rosters (player_id, class_id);
CREATE INDEX class_waitlists_player_class_idx ON app.class_waitlists (player_id, class_id);
CREATE INDEX subscriptions_user_status_idx ON app.subscriptions (user_id, status);
CREATE INDEX payments_payer_status_idx ON app.payments (payer_id, status);
CREATE UNIQUE INDEX payments_succeeded_booking_idx ON app.payments (booking_id, payer_id)
  WHERE status = 'succeeded';
CREATE UNIQUE INDEX payments_succeeded_lesson_idx ON app.payments (lesson_id) WHERE status = 'succeeded';
CREATE UNIQUE INDEX payments_succeeded_class_player_idx ON app.payments (class_id, payer_id) WHERE status = 'succeeded';
CREATE INDEX idempotency_keys_completed_idx ON app.idempotency_keys (completed_at) WHERE completed_at IS NOT NULL;
CREATE INDEX booking_confirmation_pending_idx ON app.booking_confirmation_outbox (created_at) WHERE status = 'pending';
CREATE INDEX refunds_payment_idx ON app.refunds (payment_id);
CREATE INDEX refunds_payer_status_idx ON app.refunds (payer_id, status);
CREATE INDEX payouts_coach_status_idx ON app.payouts (coach_id, status);
CREATE INDEX coach_reviews_coach_recent_idx ON app.coach_reviews (coach_id, created_at DESC);
CREATE INDEX coach_reviews_player_idx ON app.coach_reviews (player_id);
CREATE UNIQUE INDEX coach_reviews_lesson_player_idx ON app.coach_reviews (lesson_id, player_id)
  WHERE lesson_id IS NOT NULL;
CREATE UNIQUE INDEX coach_reviews_class_player_idx ON app.coach_reviews (class_id, player_id)
  WHERE class_id IS NOT NULL;
CREATE INDEX player_bag_items_user_idx ON app.player_bag_items (user_id);

DO $$
DECLARE
  relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY[
    'clubs', 'courts', 'coach_openings', 'court_availability', 'court_holds', 'court_bookings', 'coach_lessons',
    'coach_classes', 'class_rosters', 'class_waitlists', 'subscriptions', 'payments', 'refunds',
    'payouts', 'coach_reviews', 'player_bag_items', 'idempotency_keys', 'payment_events',
    'booking_confirmation_outbox'
  ] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', relation);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON app.%I
      FOR EACH ROW EXECUTE FUNCTION app.set_updated_at()', relation || '_set_updated_at', relation);
  END LOOP;
END;
$$;

ALTER TABLE app.reservation_guards ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.reservation_guards FORCE ROW LEVEL SECURITY;
CREATE POLICY reservation_guards_internal ON app.reservation_guards FOR ALL TO CURRENT_USER
  USING (true) WITH CHECK (true);

CREATE FUNCTION app.lock_booking_resource(kind text, resource uuid) RETURNS void
LANGUAGE sql
SET search_path = pg_catalog
AS $$
  INSERT INTO app.reservation_guards AS g (resource_type, resource_id)
  VALUES (kind, resource)
  -- Write a row version without changing the guard's logical contents.
  ON CONFLICT (resource_type, resource_id) DO UPDATE SET resource_id = g.resource_id;
$$;

CREATE POLICY court_bookings_internal_read ON app.court_bookings FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY court_holds_internal_read ON app.court_holds FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY coach_lessons_internal_read ON app.coach_lessons FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY coach_classes_internal_read ON app.coach_classes FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY class_rosters_internal_read ON app.class_rosters FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY clubs_internal_read ON app.clubs FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY courts_internal_read ON app.courts FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY payments_internal_read ON app.payments FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY refunds_internal_read ON app.refunds FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY users_read_for_booking_checks ON app.users FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY court_bookings_read_for_payment_check ON app.court_bookings FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY court_holds_internal_expire ON app.court_holds FOR UPDATE TO CURRENT_USER
  USING (status = 'active' AND expires_at <= clock_timestamp()) WITH CHECK (status = 'expired');
CREATE POLICY court_bookings_internal_expire ON app.court_bookings FOR UPDATE TO CURRENT_USER
  USING (status = 'pending' AND expires_at <= clock_timestamp()) WITH CHECK (status = 'failed');
CREATE POLICY booking_confirmation_internal_enqueue ON app.booking_confirmation_outbox
  FOR INSERT TO CURRENT_USER WITH CHECK (true);
CREATE POLICY booking_confirmation_internal_deduplicate ON app.booking_confirmation_outbox
  FOR SELECT TO CURRENT_USER USING (true);

CREATE FUNCTION app.enforce_booking_reservation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  reserving boolean;
  reservation_time tstzrange;
  coach uuid;
  as_of timestamptz;
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'court_holds' THEN reserving := NEW.status = 'active';
    WHEN 'court_bookings' THEN reserving := NEW.status IN ('pending', 'confirmed', 'cancellation_pending');
    WHEN 'coach_lessons' THEN reserving := NEW.status = 'confirmed'; coach := NEW.coach_id;
    WHEN 'coach_classes' THEN reserving := NEW.status = 'published'; coach := NEW.coach_id;
  END CASE;
  IF NOT reserving THEN
    RETURN NEW;
  END IF;
  IF NEW.court_id IS NOT NULL THEN
    PERFORM app.lock_booking_resource('court', NEW.court_id);
  END IF;
  IF coach IS NOT NULL THEN
    PERFORM app.lock_booking_resource('coach', coach);
  END IF;
  as_of := clock_timestamp();

  IF TG_TABLE_NAME = 'court_holds' AND NEW.status = 'active' THEN
    IF NEW.expires_at <= as_of THEN
      RAISE EXCEPTION 'An active hold must expire in the future' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF TG_TABLE_NAME = 'court_bookings' AND NEW.status = 'pending' THEN
    IF NEW.expires_at IS NULL OR NEW.expires_at <= as_of OR NEW.expires_at > NEW.starts_at THEN
      RAISE EXCEPTION 'A pending booking must expire after now and no later than the slot start'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF TG_TABLE_NAME = 'court_bookings' AND TG_OP = 'UPDATE' THEN
    IF OLD.status = 'pending' AND OLD.expires_at <= as_of THEN
      RAISE EXCEPTION 'An expired pending booking cannot be confirmed' USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF NEW.court_id IS NOT NULL THEN
    UPDATE app.court_holds SET status = 'expired'
    WHERE court_id = NEW.court_id AND status = 'active' AND expires_at <= as_of
      AND (TG_TABLE_NAME <> 'court_holds' OR id <> NEW.id);
    UPDATE app.court_bookings SET status = 'failed'
    WHERE court_id = NEW.court_id AND status = 'pending' AND expires_at <= as_of
      AND (TG_TABLE_NAME <> 'court_bookings' OR id <> NEW.id);
  END IF;
  reservation_time := tstzrange(NEW.starts_at, NEW.ends_at, '[)');

  IF EXISTS (
    SELECT FROM app.court_holds h
    WHERE h.court_id = NEW.court_id AND h.status = 'active' AND h.expires_at > as_of
      AND (TG_TABLE_NAME <> 'court_holds' OR h.id <> NEW.id)
      AND tstzrange(h.starts_at, h.ends_at, '[)') && reservation_time
  ) OR EXISTS (
    SELECT FROM app.court_bookings b
    WHERE b.court_id = NEW.court_id AND b.status IN ('pending', 'confirmed', 'cancellation_pending')
      AND (TG_TABLE_NAME <> 'court_bookings' OR b.id <> NEW.id)
      AND tstzrange(b.starts_at, b.ends_at, '[)') && reservation_time
  ) OR EXISTS (
    SELECT FROM app.coach_lessons l
    WHERE (l.court_id = NEW.court_id OR l.coach_id = coach) AND l.status = 'confirmed'
      AND (TG_TABLE_NAME <> 'coach_lessons' OR l.id <> NEW.id)
      AND tstzrange(l.starts_at, l.ends_at, '[)') && reservation_time
  ) OR EXISTS (
    SELECT FROM app.coach_classes c
    WHERE (c.court_id = NEW.court_id OR c.coach_id = coach) AND c.status = 'published'
      AND (TG_TABLE_NAME <> 'coach_classes' OR c.id <> NEW.id)
      AND tstzrange(c.starts_at, c.ends_at, '[)') && reservation_time
  ) THEN
    RAISE EXCEPTION 'Court or coach already reserved in this time window' USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER court_holds_reservation BEFORE INSERT OR UPDATE OF court_id, starts_at, ends_at, status, expires_at
  ON app.court_holds FOR EACH ROW EXECUTE FUNCTION app.enforce_booking_reservation();
CREATE TRIGGER court_bookings_reservation BEFORE INSERT OR UPDATE OF court_id, starts_at, ends_at, status, expires_at
  ON app.court_bookings FOR EACH ROW EXECUTE FUNCTION app.enforce_booking_reservation();
CREATE TRIGGER coach_lessons_reservation BEFORE INSERT OR UPDATE OF coach_id, court_id, starts_at, ends_at, status
  ON app.coach_lessons FOR EACH ROW EXECUTE FUNCTION app.enforce_booking_reservation();
CREATE TRIGGER coach_classes_reservation BEFORE INSERT OR UPDATE OF coach_id, court_id, starts_at, ends_at, status
  ON app.coach_classes FOR EACH ROW EXECUTE FUNCTION app.enforce_booking_reservation();

CREATE FUNCTION app.enforce_refund_total() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  refundable_amount integer;
BEGIN
  PERFORM app.lock_booking_resource('payment', NEW.payment_id);
  SELECT amount_cents INTO refundable_amount FROM app.payments
  WHERE id = NEW.payment_id AND status IN ('succeeded', 'refunded');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Refunds require a successful payment' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IN ('failed', 'canceled') THEN
    RETURN NEW;
  END IF;
  IF NEW.amount_cents + (
    SELECT coalesce(sum(amount_cents), 0) FROM app.refunds
    WHERE payment_id = NEW.payment_id AND id <> NEW.id AND status NOT IN ('failed', 'canceled')
  ) > refundable_amount THEN
    RAISE EXCEPTION 'Refund total exceeds the payment amount' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER refunds_enforce_total BEFORE INSERT OR UPDATE OF payment_id, amount_cents, status
  ON app.refunds FOR EACH ROW EXECUTE FUNCTION app.enforce_refund_total();

CREATE FUNCTION app.enforce_split_payment_total() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  target_booking uuid;
  booking_total integer;
BEGIN
  IF TG_TABLE_NAME = 'payments' THEN
    target_booking := NEW.booking_id;
    IF target_booking IS NULL OR NEW.status IN ('failed', 'canceled') THEN
      RETURN NULL;
    END IF;
  ELSE
    target_booking := NEW.id;
  END IF;
  PERFORM app.lock_booking_resource('booking', target_booking);
  SELECT total_cents INTO booking_total FROM app.court_bookings
  WHERE id = target_booking AND split_payment_enabled;
  IF FOUND AND (
    SELECT coalesce(sum(amount_cents), 0) FROM app.payments
    WHERE booking_id = target_booking AND status NOT IN ('failed', 'canceled')
  ) > booking_total THEN
    RAISE EXCEPTION 'Split payments exceed the booking total' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER payments_enforce_split_total AFTER INSERT OR UPDATE OF booking_id, amount_cents, status
  ON app.payments FOR EACH ROW EXECUTE FUNCTION app.enforce_split_payment_total();
CREATE TRIGGER court_bookings_enforce_split_total AFTER UPDATE OF split_payment_enabled, total_cents
  ON app.court_bookings FOR EACH ROW EXECUTE FUNCTION app.enforce_split_payment_total();

CREATE FUNCTION app.enqueue_booking_confirmation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.status = TG_ARGV[0] AND (TG_OP = 'INSERT' OR OLD.status <> NEW.status) THEN
    INSERT INTO app.booking_confirmation_outbox (court_booking_id, lesson_id, roster_id, channel)
    SELECT CASE WHEN TG_TABLE_NAME = 'court_bookings' THEN NEW.id END,
      CASE WHEN TG_TABLE_NAME = 'coach_lessons' THEN NEW.id END,
      CASE WHEN TG_TABLE_NAME = 'class_rosters' THEN NEW.id END,
      channel
    FROM (VALUES ('push'), ('email')) AS channels(channel)
    ON CONFLICT (booking_id, channel) DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER court_bookings_enqueue_confirmation AFTER INSERT OR UPDATE OF status
  ON app.court_bookings FOR EACH ROW EXECUTE FUNCTION app.enqueue_booking_confirmation('confirmed');
CREATE TRIGGER coach_lessons_enqueue_confirmation AFTER INSERT OR UPDATE OF status
  ON app.coach_lessons FOR EACH ROW EXECUTE FUNCTION app.enqueue_booking_confirmation('confirmed');
CREATE TRIGGER class_rosters_enqueue_confirmation AFTER INSERT OR UPDATE OF status
  ON app.class_rosters FOR EACH ROW EXECUTE FUNCTION app.enqueue_booking_confirmation('enrolled');

REVOKE ALL ON FUNCTION app.lock_booking_resource(text, uuid), app.enforce_booking_reservation(),
  app.enforce_refund_total(), app.enforce_split_payment_total(), app.enqueue_booking_confirmation() FROM PUBLIC;

GRANT SELECT (id, is_minor, age_screened_at), UPDATE (is_minor, age_screened_at)
  ON app.users TO courtside_service;
CREATE POLICY users_service_age_read ON app.users FOR SELECT TO courtside_service USING (true);
CREATE POLICY users_service_age_update ON app.users FOR UPDATE TO courtside_service
  USING (true) WITH CHECK (true);

CREATE FUNCTION app.is_screened_adult(user_id uuid) RETURNS boolean
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (SELECT FROM app.users WHERE id = user_id AND NOT is_minor AND age_screened_at IS NOT NULL);
$$;

CREATE FUNCTION app.enforce_booking_age() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_TABLE_NAME = 'coach_lessons' THEN
    IF NEW.status IN ('requested', 'confirmed', 'completed')
      AND NOT (app.is_screened_adult(NEW.player_id) AND app.is_screened_adult(NEW.coach_id)) THEN
      RAISE EXCEPTION 'One-on-one lessons require two screened adults' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF NEW.status <> 'draft' AND NOT app.is_screened_adult(NEW.coach_id)
    AND NOT (TG_OP = 'UPDATE' AND NEW.status = 'cancelled' AND NEW.coach_id = OLD.coach_id) THEN
    RAISE EXCEPTION 'Non-draft classes require a screened adult coach' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER coach_lessons_age BEFORE INSERT OR UPDATE OF coach_id, player_id, status
  ON app.coach_lessons FOR EACH ROW EXECUTE FUNCTION app.enforce_booking_age();
CREATE TRIGGER coach_classes_age BEFORE INSERT OR UPDATE OF coach_id, status
  ON app.coach_classes FOR EACH ROW EXECUTE FUNCTION app.enforce_booking_age();

CREATE FUNCTION app.guard_class_venue_update() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  same_reservation boolean := (NEW.status, NEW.club_id, NEW.court_id, NEW.starts_at, NEW.ends_at)
    IS NOT DISTINCT FROM (OLD.status, OLD.club_id, OLD.court_id, OLD.starts_at, OLD.ends_at);
BEGIN
  IF NEW.status = 'published' AND NEW.court_id IS NOT NULL AND NOT same_reservation THEN
    RAISE EXCEPTION 'Only the service can publish or reschedule a class with a court'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status = 'cancelled'
    AND (NEW.club_id, NEW.court_id) IS NOT DISTINCT FROM (OLD.club_id, OLD.court_id) THEN
    RETURN NEW;
  END IF;
  IF (NEW.club_id IS NOT NULL AND NOT EXISTS (
    SELECT FROM app.clubs c WHERE c.id = NEW.club_id AND c.is_active
      AND (c.is_public OR (NEW.status = 'published' AND same_reservation))
  )) OR (NEW.court_id IS NOT NULL AND NOT EXISTS (
    SELECT FROM app.courts c WHERE (c.club_id, c.id) = (NEW.club_id, NEW.court_id) AND c.is_active
  )) THEN
    RAISE EXCEPTION 'Class venue is not available' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER coach_classes_guard_venue_update BEFORE UPDATE ON app.coach_classes
  FOR EACH ROW WHEN (
    pg_has_role(CURRENT_USER, 'courtside_app', 'USAGE')
    AND NOT pg_has_role(CURRENT_USER, 'courtside_service', 'USAGE')
  ) EXECUTE FUNCTION app.guard_class_venue_update();

REVOKE ALL ON FUNCTION app.guard_class_venue_update() FROM PUBLIC;

CREATE FUNCTION app.enforce_class_participation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  target app.coach_classes%ROWTYPE;
BEGIN
  IF TG_TABLE_NAME = 'coach_classes' THEN
    PERFORM app.lock_booking_resource('class', NEW.id);
    IF NEW.max_players < (
      SELECT count(*) FROM app.class_rosters WHERE class_id = NEW.id AND status IN ('enrolled', 'attended')
    ) THEN
      RAISE EXCEPTION 'Class capacity is below its roster size' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status IN ('cancelled', 'expired') THEN
    RETURN NEW;
  END IF;
  IF NEW.class_id IS NULL OR NEW.player_id IS NULL THEN
    RAISE EXCEPTION 'Class or participant is ineligible for enrollment' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.lock_booking_resource('class', NEW.class_id);
  SELECT * INTO target FROM app.coach_classes WHERE id = NEW.class_id;
  IF NOT FOUND OR target.status <> 'published' OR (
    NOT app.is_screened_adult(target.coach_id)
    AND NOT (TG_TABLE_NAME = 'class_rosters' AND TG_OP = 'UPDATE'
      AND OLD.status = 'enrolled' AND NEW.status = 'attended'
      AND (OLD.class_id, OLD.player_id) = (NEW.class_id, NEW.player_id))
  ) OR (
    target.club_id IS NOT NULL AND NOT EXISTS (SELECT FROM app.clubs WHERE id = target.club_id AND is_active)
  ) OR (
    target.court_id IS NOT NULL AND NOT EXISTS (SELECT FROM app.courts WHERE id = target.court_id AND is_active)
  ) OR NOT EXISTS (
    SELECT FROM app.users WHERE id = NEW.player_id AND age_screened_at IS NOT NULL
      AND (target.age_eligibility = 'all_ages' OR is_minor = (target.age_eligibility = 'junior'))
  ) THEN
    RAISE EXCEPTION 'Class or participant is ineligible for enrollment' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF TG_TABLE_NAME = 'class_rosters' AND NEW.status IN ('enrolled', 'attended') THEN
    IF NEW.status = 'attended' AND target.ends_at > clock_timestamp() THEN
      RAISE EXCEPTION 'Attendance cannot be recorded before class ends' USING ERRCODE = 'check_violation';
    END IF;
    IF target.max_players <= (
      SELECT count(*) FROM app.class_rosters
      WHERE class_id = NEW.class_id AND id <> NEW.id AND status IN ('enrolled', 'attended')
    ) THEN
      RAISE EXCEPTION 'Class is at capacity' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER coach_classes_capacity BEFORE UPDATE OF max_players, status, age_eligibility, club_id, court_id
  ON app.coach_classes FOR EACH ROW EXECUTE FUNCTION app.enforce_class_participation();
CREATE TRIGGER class_rosters_participation AFTER INSERT OR UPDATE OF class_id, player_id, status
  ON app.class_rosters FOR EACH ROW EXECUTE FUNCTION app.enforce_class_participation();
CREATE TRIGGER class_waitlists_participation AFTER INSERT OR UPDATE OF class_id, player_id, status
  ON app.class_waitlists FOR EACH ROW EXECUTE FUNCTION app.enforce_class_participation();

CREATE FUNCTION app.stamp_booking_cancellation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  cancel_time timestamptz := clock_timestamp();
  starts timestamptz;
BEGIN
  IF TG_TABLE_NAME = 'court_bookings' THEN
    IF NEW.status = 'cancellation_pending'
      AND (TG_OP = 'INSERT' OR OLD.status <> 'cancellation_pending') AND cancel_time >= NEW.starts_at THEN
      RAISE EXCEPTION 'Cancellation is not allowed after the start' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.status = 'cancelled' AND OLD.status <> 'cancelled' THEN
    IF TG_TABLE_NAME = 'class_rosters' THEN
      SELECT starts_at INTO starts FROM app.coach_classes WHERE id = NEW.class_id;
    ELSE
      starts := NEW.starts_at;
    END IF;
    IF cancel_time >= starts
      AND NOT (TG_TABLE_NAME = 'court_bookings' AND OLD.status = 'cancellation_pending') THEN
      RAISE EXCEPTION 'Cancellation is not allowed after the start' USING ERRCODE = 'check_violation';
    END IF;
    NEW.cancelled_at := cancel_time;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER court_bookings_stamp_cancellation BEFORE INSERT OR UPDATE OF status
  ON app.court_bookings FOR EACH ROW EXECUTE FUNCTION app.stamp_booking_cancellation();
CREATE TRIGGER coach_lessons_stamp_cancellation BEFORE UPDATE OF status
  ON app.coach_lessons FOR EACH ROW EXECUTE FUNCTION app.stamp_booking_cancellation();
CREATE TRIGGER class_rosters_stamp_cancellation BEFORE UPDATE OF status
  ON app.class_rosters FOR EACH ROW EXECUTE FUNCTION app.stamp_booking_cancellation();

CREATE FUNCTION app.enforce_review_verification() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.is_verified AND NOT (
    EXISTS (
      SELECT FROM app.coach_lessons
      WHERE id = NEW.lesson_id AND coach_id = NEW.coach_id AND player_id = NEW.player_id
        AND status = 'completed' AND ends_at <= statement_timestamp()
    ) OR EXISTS (
      SELECT FROM app.coach_classes c JOIN app.class_rosters r ON r.class_id = c.id
      WHERE c.id = NEW.class_id AND c.coach_id = NEW.coach_id AND r.player_id = NEW.player_id
        AND r.status = 'attended' AND c.ends_at <= statement_timestamp()
    )
  ) THEN
    RAISE EXCEPTION 'A verified review requires lesson completion or class attendance' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER coach_reviews_verify BEFORE INSERT OR UPDATE OF is_verified, lesson_id, class_id,
  coach_id, player_id ON app.coach_reviews FOR EACH ROW EXECUTE FUNCTION app.enforce_review_verification();

REVOKE ALL ON FUNCTION app.is_screened_adult(uuid), app.enforce_booking_age(),
  app.enforce_class_participation(), app.stamp_booking_cancellation(), app.enforce_review_verification() FROM PUBLIC;

CREATE FUNCTION app.current_user_is_screened_adult() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT app.is_screened_adult(app.current_user_id());
$$;

REVOKE ALL ON FUNCTION app.current_user_is_screened_adult() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.current_user_is_screened_adult() TO courtside_app;

CREATE FUNCTION app.keep_financial_provider_ids() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  identifier text;
BEGIN
  FOREACH identifier IN ARRAY TG_ARGV LOOP
    IF to_jsonb(OLD) ->> identifier IS NOT NULL
      AND (to_jsonb(OLD) ->> identifier) IS DISTINCT FROM (to_jsonb(NEW) ->> identifier) THEN
      RAISE EXCEPTION 'An assigned provider ID cannot be changed' USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app.keep_financial_provider_ids() FROM PUBLIC;
CREATE TRIGGER payments_keep_provider_ids BEFORE UPDATE OF stripe_payment_intent_id,
  stripe_checkout_session_id, stripe_charge_id ON app.payments FOR EACH ROW
  EXECUTE FUNCTION app.keep_financial_provider_ids('stripe_payment_intent_id', 'stripe_checkout_session_id', 'stripe_charge_id');
CREATE TRIGGER refunds_keep_provider_id BEFORE UPDATE OF stripe_refund_id ON app.refunds
  FOR EACH ROW EXECUTE FUNCTION app.keep_financial_provider_ids('stripe_refund_id');
CREATE TRIGGER payouts_keep_provider_ids BEFORE UPDATE OF stripe_transfer_id, stripe_payout_id ON app.payouts
  FOR EACH ROW EXECUTE FUNCTION app.keep_financial_provider_ids('stripe_transfer_id', 'stripe_payout_id');

CREATE FUNCTION app.set_booking_payment_payer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  SELECT CASE WHEN player_id <> NEW.payer_id THEN true END INTO NEW.booking_split
  FROM app.court_bookings WHERE id = NEW.booking_id;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app.set_booking_payment_payer() FROM PUBLIC;
CREATE TRIGGER payments_set_booking_payer BEFORE INSERT OR UPDATE OF booking_id, payer_id, booking_split
  ON app.payments FOR EACH ROW EXECUTE FUNCTION app.set_booking_payment_payer();

GRANT SELECT (id, name, external_booking_url, address, city, state, zip, latitude, longitude, timezone, is_active,
  is_public, created_at, updated_at) ON app.clubs TO courtside_app;
GRANT SELECT (id, club_id, name, surface, is_indoor, has_lights, is_active, created_at, updated_at)
  ON app.courts TO courtside_app;
GRANT SELECT, INSERT (coach_id, club_id, starts_at, ends_at, rate_cents, currency),
  UPDATE (club_id, starts_at, ends_at, rate_cents, currency, status)
  ON app.coach_openings TO courtside_app;
GRANT SELECT (id, court_id, club_id, starts_at, ends_at, price_cents, currency, status,
  created_at, updated_at) ON app.court_availability TO courtside_app;
GRANT SELECT (id, availability_id, court_id, club_id, player_id, starts_at, ends_at, status,
  expires_at, created_at, updated_at) ON app.court_holds TO courtside_app;
GRANT SELECT (id, player_id, club_id, court_id, availability_id, hold_id, starts_at, ends_at, status,
    subtotal_cents, platform_fee_cents, total_cents, currency, split_payment_enabled,
    confirmation_code, provider_sync_status, expires_at, cancelled_at, cancellation_reason, created_at, updated_at),
  UPDATE (status, cancellation_reason)
  ON app.court_bookings TO courtside_app;
GRANT SELECT (id, coach_id, player_id, club_id, court_id, starts_at, ends_at, status, rate_cents,
    platform_fee_cents, total_cents, currency, notes, cancelled_at, created_at, updated_at),
  INSERT (coach_id, player_id, club_id, court_id, starts_at, ends_at, notes),
  UPDATE (status) ON app.coach_lessons TO courtside_app;
GRANT SELECT (id, coach_id, club_id, court_id, title, description, starts_at, ends_at,
    recurrence_rule, max_players, age_eligibility, price_cents, currency, status, is_public, created_at, updated_at),
  INSERT (coach_id, club_id, court_id, title, description, starts_at, ends_at,
    recurrence_rule, max_players, price_cents, currency, status, is_public),
  UPDATE (club_id, court_id, title, description, starts_at, ends_at,
    recurrence_rule, max_players, price_cents, currency, status, is_public)
  ON app.coach_classes TO courtside_app;
GRANT SELECT (id, class_id, player_id, status, enrolled_at, cancelled_at, created_at, updated_at),
  INSERT (class_id, player_id), UPDATE (status)
  ON app.class_rosters TO courtside_app;
GRANT SELECT (id, class_id, player_id, position, status, offered_at, expires_at, created_at, updated_at),
  INSERT (class_id, player_id), UPDATE (status, position, offered_at, expires_at)
  ON app.class_waitlists TO courtside_app;
GRANT SELECT (id, user_id, audience, tier, billing_interval, status, trial_ends_at,
    current_period_start, current_period_end, cancel_at_period_end, created_at, updated_at)
  ON app.subscriptions TO courtside_app;
GRANT SELECT (id, payer_id, booking_id, lesson_id, class_id, subscription_id, amount_cents,
    platform_fee_cents, currency, status, failure_reason, retryable, created_at, updated_at)
  ON app.payments TO courtside_app;
GRANT SELECT (id, payment_id, payer_id, amount_cents, currency, status, reason, created_at, updated_at)
  ON app.refunds TO courtside_app;
GRANT SELECT (id, coach_id, amount_cents, platform_commission_cents, currency, status,
  period_start, period_end, paid_at, created_at, updated_at) ON app.payouts TO courtside_app;
GRANT SELECT (id, coach_id, rating, comment, is_verified, is_public, created_at, updated_at),
  INSERT (coach_id, player_id, lesson_id, class_id, rating, comment), UPDATE (rating, comment)
  ON app.coach_reviews TO courtside_app;
GRANT SELECT (id, user_id, item_type, brand, model, string_setup, string_tension_lbs,
    is_primary, notes, created_at, updated_at),
  INSERT (user_id, item_type, brand, model, string_setup, string_tension_lbs, is_primary, notes),
  UPDATE (item_type, brand, model, string_setup, string_tension_lbs,
    is_primary, notes), DELETE ON app.player_bag_items TO courtside_app;

CREATE POLICY clubs_read_public ON app.clubs FOR SELECT TO courtside_app, CURRENT_USER
  USING (is_active AND is_public AND app.current_user_id() IS NOT NULL);
CREATE POLICY courts_read_public ON app.courts FOR SELECT TO courtside_app, CURRENT_USER
  USING (is_active AND EXISTS (SELECT FROM app.clubs WHERE id = courts.club_id));
CREATE POLICY coach_openings_read_public ON app.coach_openings FOR SELECT TO courtside_app
  USING (
    status = 'open' AND EXISTS (SELECT FROM app.coach_directory WHERE user_id = coach_id)
    AND (club_id IS NULL OR EXISTS (SELECT FROM app.clubs WHERE id = coach_openings.club_id))
    AND (court_id IS NULL OR EXISTS (SELECT FROM app.courts WHERE id = coach_openings.court_id))
  );
CREATE POLICY coach_openings_read_own ON app.coach_openings FOR SELECT TO courtside_app
  USING (coach_id = app.current_user_id() AND EXISTS (
    SELECT FROM app.user_roles WHERE user_id = coach_id AND role = 'coach'
  ));
CREATE POLICY coach_openings_insert_own ON app.coach_openings FOR INSERT TO courtside_app
  WITH CHECK (
    coach_id = app.current_user_id() AND court_id IS NULL AND status = 'open'
    AND (club_id IS NULL OR EXISTS (SELECT FROM app.clubs WHERE id = coach_openings.club_id))
    AND EXISTS (SELECT FROM app.user_roles WHERE user_id = coach_id AND role = 'coach')
  );
CREATE POLICY coach_openings_update_own ON app.coach_openings FOR UPDATE TO courtside_app
  USING (coach_id = app.current_user_id() AND court_id IS NULL AND status = 'open')
  WITH CHECK (
    coach_id = app.current_user_id() AND court_id IS NULL AND status IN ('open', 'cancelled')
    AND (status = 'cancelled' OR club_id IS NULL OR EXISTS (
      SELECT FROM app.clubs WHERE id = coach_openings.club_id
    ))
    AND EXISTS (SELECT FROM app.user_roles WHERE user_id = coach_id AND role = 'coach')
  );
CREATE POLICY court_availability_read_for_slot_check ON app.court_availability FOR SELECT TO CURRENT_USER
  USING (status IN ('open', 'held'));
CREATE POLICY court_holds_read_for_slot_check ON app.court_holds FOR SELECT TO CURRENT_USER
  USING (status = 'active');
CREATE POLICY court_bookings_read_for_slot_check ON app.court_bookings FOR SELECT TO CURRENT_USER
  USING (status IN ('pending', 'confirmed', 'cancellation_pending'));

CREATE FUNCTION app.is_public_slot_open(slot_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT app.current_user_id() IS NOT NULL AND EXISTS (
    SELECT FROM app.court_availability a
    JOIN app.courts c ON c.id = a.court_id
    JOIN app.clubs v ON v.id = a.club_id
    WHERE a.id = slot_id AND a.status IN ('open', 'held') AND a.starts_at > statement_timestamp()
      AND c.is_active AND v.is_active AND v.is_public
      AND NOT EXISTS (
        SELECT FROM app.court_holds h WHERE h.availability_id = a.id AND h.status = 'active'
          AND h.expires_at > statement_timestamp()
      )
      AND NOT EXISTS (
        SELECT FROM app.court_bookings b WHERE b.availability_id = a.id AND (
          b.status IN ('confirmed', 'cancellation_pending')
          OR (b.status = 'pending' AND b.expires_at > statement_timestamp())
        )
      )
      AND NOT EXISTS (
        SELECT FROM app.coach_lessons l WHERE l.court_id = a.court_id AND l.status = 'confirmed'
          AND tstzrange(l.starts_at, l.ends_at, '[)') && tstzrange(a.starts_at, a.ends_at, '[)')
      )
      AND NOT EXISTS (
        SELECT FROM app.coach_classes c WHERE c.court_id = a.court_id AND c.status = 'published'
          AND tstzrange(c.starts_at, c.ends_at, '[)') && tstzrange(a.starts_at, a.ends_at, '[)')
      )
  );
$$;

REVOKE ALL ON FUNCTION app.is_public_slot_open(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.is_public_slot_open(uuid) TO courtside_app;

CREATE POLICY court_availability_read_open ON app.court_availability FOR SELECT TO courtside_app
  USING (status IN ('open', 'held') AND app.is_public_slot_open(id));

CREATE POLICY court_holds_read_own ON app.court_holds FOR SELECT TO courtside_app
  USING (player_id = app.current_user_id());

CREATE POLICY court_bookings_read_own ON app.court_bookings FOR SELECT TO courtside_app
  USING (player_id = app.current_user_id());
CREATE POLICY court_bookings_cancel_own ON app.court_bookings FOR UPDATE TO courtside_app
  USING (player_id = app.current_user_id() AND status IN ('pending', 'confirmed'))
  WITH CHECK (player_id = app.current_user_id() AND status = 'cancelled');

CREATE POLICY coach_lessons_read_participants ON app.coach_lessons FOR SELECT TO courtside_app
  USING (player_id = app.current_user_id() OR (
    coach_id = app.current_user_id()
    AND EXISTS (SELECT FROM app.user_roles WHERE user_id = coach_id AND role = 'coach')
  ));
CREATE POLICY coach_lessons_request_own ON app.coach_lessons FOR INSERT TO courtside_app
  WITH CHECK (
    player_id = app.current_user_id() AND status = 'requested'
    AND app.current_user_is_screened_adult()
    AND EXISTS (SELECT FROM app.player_profiles WHERE user_id = player_id)
    AND EXISTS (SELECT FROM app.user_roles WHERE user_id = player_id AND role = 'player')
    AND EXISTS (SELECT FROM app.coach_directory WHERE user_id = coach_id)
    AND (club_id IS NULL OR EXISTS (SELECT FROM app.clubs WHERE id = coach_lessons.club_id))
    AND (court_id IS NULL OR EXISTS (
      SELECT FROM app.courts c WHERE (c.club_id, c.id) = (coach_lessons.club_id, court_id)
    ))
  );
CREATE POLICY coach_lessons_cancel_participants ON app.coach_lessons FOR UPDATE TO courtside_app
  USING (status IN ('requested', 'confirmed') AND (player_id = app.current_user_id() OR (
    coach_id = app.current_user_id()
    AND EXISTS (SELECT FROM app.user_roles WHERE user_id = coach_id AND role = 'coach')
  )))
  WITH CHECK (status = 'cancelled' AND (player_id = app.current_user_id() OR (
    coach_id = app.current_user_id()
    AND EXISTS (SELECT FROM app.user_roles WHERE user_id = coach_id AND role = 'coach')
  )));

CREATE POLICY class_rosters_read_for_membership_check ON app.class_rosters FOR SELECT TO CURRENT_USER
  USING (player_id = app.current_user_id());
CREATE POLICY class_waitlists_read_for_membership_check ON app.class_waitlists FOR SELECT TO CURRENT_USER
  USING (player_id = app.current_user_id());

CREATE FUNCTION app.has_class_membership(target_class_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (
    SELECT FROM app.class_rosters WHERE class_id = target_class_id AND player_id = app.current_user_id()
      AND status IN ('enrolled', 'attended')
  ) OR EXISTS (
    SELECT FROM app.class_waitlists WHERE class_id = target_class_id AND player_id = app.current_user_id()
      AND status IN ('waiting', 'offered', 'promoted')
      AND (status <> 'offered' OR expires_at IS NULL OR expires_at > statement_timestamp())
  );
$$;

REVOKE ALL ON FUNCTION app.has_class_membership(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.has_class_membership(uuid) TO courtside_app;

CREATE POLICY coach_classes_read_visible ON app.coach_classes FOR SELECT TO courtside_app
  USING (
    (coach_id = app.current_user_id() AND EXISTS (
      SELECT FROM app.user_roles WHERE user_id = coach_id AND role = 'coach'
    ))
    OR app.has_class_membership(id)
    OR (
    app.current_user_id() IS NOT NULL AND status = 'published' AND is_public
    AND EXISTS (SELECT FROM app.coach_directory WHERE user_id = coach_id)
    AND (club_id IS NULL OR EXISTS (SELECT FROM app.clubs WHERE id = coach_classes.club_id))
    AND (court_id IS NULL OR EXISTS (
      SELECT FROM app.courts WHERE id = coach_classes.court_id
    ))
  ));
CREATE POLICY coach_classes_insert_own ON app.coach_classes FOR INSERT TO courtside_app
  WITH CHECK (
    coach_id = app.current_user_id()
    AND EXISTS (SELECT FROM app.coach_profiles WHERE user_id = coach_id)
    AND EXISTS (SELECT FROM app.user_roles WHERE user_id = coach_id AND role = 'coach')
    AND (status <> 'published' OR court_id IS NULL)
    AND (NOT is_public OR EXISTS (SELECT FROM app.users WHERE id = coach_id AND NOT is_minor))
    AND (club_id IS NULL OR EXISTS (SELECT FROM app.clubs WHERE id = coach_classes.club_id))
    AND (court_id IS NULL OR EXISTS (
      SELECT FROM app.courts c WHERE (c.club_id, c.id) = (coach_classes.club_id, court_id)
    ))
  );
CREATE POLICY coach_classes_update_own ON app.coach_classes FOR UPDATE TO courtside_app
  USING (coach_id = app.current_user_id())
  WITH CHECK (
    coach_id = app.current_user_id()
    AND EXISTS (SELECT FROM app.coach_profiles WHERE user_id = coach_id)
    AND EXISTS (SELECT FROM app.user_roles WHERE user_id = coach_id AND role = 'coach')
    AND (status = 'cancelled' OR NOT is_public OR EXISTS (SELECT FROM app.users WHERE id = coach_id AND NOT is_minor))
  );

CREATE POLICY class_rosters_read_participants ON app.class_rosters FOR SELECT TO courtside_app
  USING (player_id = app.current_user_id() OR EXISTS (
    SELECT FROM app.coach_classes WHERE id = class_id AND coach_id = app.current_user_id()
      AND EXISTS (SELECT FROM app.user_roles WHERE user_id = coach_id AND role = 'coach')
  ));
CREATE POLICY class_rosters_request_own ON app.class_rosters FOR INSERT TO courtside_app
  WITH CHECK (
    player_id = app.current_user_id() AND status = 'pending'
    AND EXISTS (SELECT FROM app.player_profiles WHERE user_id = player_id)
    AND EXISTS (SELECT FROM app.user_roles WHERE user_id = player_id AND role = 'player')
    AND EXISTS (
      SELECT FROM app.coach_classes c WHERE c.id = class_id AND c.status = 'published' AND c.is_public
        AND (c.club_id IS NULL OR EXISTS (SELECT FROM app.clubs WHERE id = c.club_id AND is_active))
        AND (c.court_id IS NULL OR EXISTS (SELECT FROM app.courts WHERE id = c.court_id AND is_active))
    )
  );
CREATE POLICY class_rosters_cancel_participants ON app.class_rosters FOR UPDATE TO courtside_app
  USING (status IN ('pending', 'enrolled') AND (player_id = app.current_user_id() OR EXISTS (
    SELECT FROM app.coach_classes WHERE id = class_id AND coach_id = app.current_user_id()
      AND EXISTS (SELECT FROM app.user_roles WHERE user_id = coach_id AND role = 'coach')
  )))
  WITH CHECK (status = 'cancelled' AND (player_id = app.current_user_id() OR EXISTS (
    SELECT FROM app.coach_classes WHERE id = class_id AND coach_id = app.current_user_id()
      AND EXISTS (SELECT FROM app.user_roles WHERE user_id = coach_id AND role = 'coach')
  )));

CREATE POLICY class_waitlists_read_participants ON app.class_waitlists FOR SELECT TO courtside_app
  USING (player_id = app.current_user_id() OR EXISTS (
    SELECT FROM app.coach_classes WHERE id = class_id AND coach_id = app.current_user_id()
      AND EXISTS (SELECT FROM app.user_roles WHERE user_id = coach_id AND role = 'coach')
  ));
CREATE POLICY class_waitlists_join_own ON app.class_waitlists FOR INSERT TO courtside_app
  WITH CHECK (
    player_id = app.current_user_id() AND status = 'waiting'
    AND EXISTS (SELECT FROM app.player_profiles WHERE user_id = player_id)
    AND EXISTS (SELECT FROM app.user_roles WHERE user_id = player_id AND role = 'player')
    AND EXISTS (
      SELECT FROM app.coach_classes c WHERE c.id = class_id AND c.status = 'published' AND c.is_public
        AND (c.club_id IS NULL OR EXISTS (SELECT FROM app.clubs WHERE id = c.club_id AND is_active))
        AND (c.court_id IS NULL OR EXISTS (SELECT FROM app.courts WHERE id = c.court_id AND is_active))
    )
  );
CREATE POLICY class_waitlists_update_coach ON app.class_waitlists FOR UPDATE TO courtside_app
  USING (status <> 'promoted' AND EXISTS (
    SELECT FROM app.coach_classes WHERE id = class_id AND coach_id = app.current_user_id()
      AND EXISTS (SELECT FROM app.user_roles WHERE user_id = coach_id AND role = 'coach')
  ))
  WITH CHECK (status <> 'promoted' AND EXISTS (
    SELECT FROM app.coach_classes WHERE id = class_id AND coach_id = app.current_user_id()
      AND EXISTS (SELECT FROM app.user_roles WHERE user_id = coach_id AND role = 'coach')
  ));

CREATE POLICY subscriptions_read_own ON app.subscriptions FOR SELECT TO courtside_app
  USING (user_id = app.current_user_id());
CREATE POLICY payments_read_own ON app.payments FOR SELECT TO courtside_app
  USING (payer_id = app.current_user_id());
CREATE POLICY refunds_read_own ON app.refunds FOR SELECT TO courtside_app
  USING (payer_id = app.current_user_id());
CREATE POLICY payouts_read_own ON app.payouts FOR SELECT TO courtside_app
  USING (coach_id = app.current_user_id());

CREATE POLICY coach_reviews_read_visible ON app.coach_reviews FOR SELECT TO courtside_app
  USING (app.current_user_id() = player_id OR (
    app.current_user_id() IS NOT NULL AND is_public
    AND (app.current_user_id() = coach_id OR EXISTS (
      SELECT FROM app.coach_directory WHERE user_id = coach_id
    ))
  ));
CREATE POLICY coach_reviews_insert_own ON app.coach_reviews FOR INSERT TO courtside_app
  WITH CHECK (
    player_id = app.current_user_id() AND is_verified AND NOT is_public
    AND EXISTS (SELECT FROM app.user_roles WHERE user_id = player_id AND role = 'player')
    AND (
      EXISTS (
        SELECT FROM app.coach_lessons l
        WHERE l.id = lesson_id AND l.coach_id = coach_reviews.coach_id
          AND l.player_id = coach_reviews.player_id AND l.status = 'completed' AND l.ends_at <= now()
      )
      OR EXISTS (
        SELECT FROM app.coach_classes c JOIN app.class_rosters r ON r.class_id = c.id
        WHERE c.id = coach_reviews.class_id AND c.coach_id = coach_reviews.coach_id
          AND r.player_id = coach_reviews.player_id AND r.status = 'attended'
          AND c.status = 'published' AND c.ends_at <= now()
      )
    )
  );
CREATE POLICY coach_reviews_update_own_draft ON app.coach_reviews FOR UPDATE TO courtside_app
  USING (player_id = app.current_user_id() AND NOT is_public)
  WITH CHECK (player_id = app.current_user_id() AND NOT is_public);

CREATE POLICY player_bag_items_own ON app.player_bag_items FOR ALL TO courtside_app
  USING (user_id = app.current_user_id())
  WITH CHECK (user_id = app.current_user_id());

GRANT SELECT, INSERT, UPDATE ON app.clubs, app.courts, app.coach_openings, app.court_availability, app.court_holds,
  app.court_bookings, app.coach_lessons, app.coach_classes, app.class_rosters, app.class_waitlists,
  app.coach_reviews TO courtside_service;
GRANT SELECT, INSERT, UPDATE (tier, billing_interval, status, trial_ends_at, current_period_start,
  current_period_end, cancel_at_period_end, stripe_price_id) ON app.subscriptions TO courtside_service;
GRANT SELECT, INSERT, UPDATE (status, failure_reason, retryable, stripe_payment_intent_id,
  stripe_checkout_session_id, stripe_charge_id) ON app.payments TO courtside_service;
GRANT SELECT, INSERT, UPDATE (status, stripe_refund_id) ON app.refunds TO courtside_service;
GRANT SELECT, INSERT, UPDATE (status, paid_at, stripe_transfer_id, stripe_payout_id)
  ON app.payouts TO courtside_service;
GRANT SELECT, INSERT, UPDATE (response_status, response_body, completed_at), DELETE
  ON app.idempotency_keys TO courtside_service;
GRANT SELECT, INSERT, UPDATE (payment_id, processed_at) ON app.payment_events TO courtside_service;
GRANT SELECT, UPDATE (status, attempts) ON app.booking_confirmation_outbox TO courtside_service;
CREATE POLICY idempotency_keys_service_prune ON app.idempotency_keys FOR DELETE TO courtside_service
  USING (completed_at <= statement_timestamp() - interval '24 hours');
CREATE POLICY idempotency_keys_service_read ON app.idempotency_keys FOR SELECT TO courtside_service USING (true);
CREATE POLICY idempotency_keys_service_insert ON app.idempotency_keys FOR INSERT TO courtside_service
  WITH CHECK (completed_at IS NULL);
CREATE POLICY idempotency_keys_service_complete ON app.idempotency_keys FOR UPDATE TO courtside_service
  USING (completed_at IS NULL) WITH CHECK (completed_at IS NOT NULL);
CREATE POLICY booking_confirmation_service_read ON app.booking_confirmation_outbox
  FOR SELECT TO courtside_service USING (true);
CREATE POLICY booking_confirmation_service_update ON app.booking_confirmation_outbox
  FOR UPDATE TO courtside_service USING (true) WITH CHECK (true);

DO $$
DECLARE
  relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY[
    'clubs', 'courts', 'coach_openings', 'court_availability', 'court_holds', 'court_bookings', 'coach_lessons',
    'coach_classes', 'class_rosters', 'class_waitlists', 'subscriptions', 'payments', 'refunds',
    'payouts', 'coach_reviews', 'payment_events'
  ] LOOP
    EXECUTE format('CREATE POLICY %I ON app.%I FOR SELECT TO courtside_service USING (true)',
      relation || '_service_read', relation);
    EXECUTE format('CREATE POLICY %I ON app.%I FOR INSERT TO courtside_service WITH CHECK (true)',
      relation || '_service_insert', relation);
    EXECUTE format('CREATE POLICY %I ON app.%I FOR UPDATE TO courtside_service USING (true) WITH CHECK (true)',
      relation || '_service_update', relation);
  END LOOP;
END;
$$;

COMMIT;
