BEGIN;

CREATE TABLE app.clubs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  external_provider text,
  external_club_id text,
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
  UNIQUE (id, club_id, court_id, starts_at, ends_at)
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
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'cancelled')),
  subtotal_cents integer NOT NULL DEFAULT 0 CHECK (subtotal_cents >= 0),
  platform_fee_cents integer NOT NULL DEFAULT 0 CHECK (platform_fee_cents >= 0),
  total_cents integer NOT NULL DEFAULT 0 CHECK (total_cents >= 0),
  currency text NOT NULL DEFAULT 'usd' CHECK (currency ~ '^[a-z]{3}$'),
  split_payment_enabled boolean NOT NULL DEFAULT false,
  confirmation_code text UNIQUE,
  cancelled_at timestamptz,
  cancellation_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  FOREIGN KEY (availability_id, club_id, court_id, starts_at, ends_at)
    REFERENCES app.court_availability(id, club_id, court_id, starts_at, ends_at),
  FOREIGN KEY (hold_id, availability_id, player_id) REFERENCES app.court_holds(id, availability_id, player_id)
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
  CHECK (court_id IS NULL OR club_id IS NOT NULL),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  FOREIGN KEY (club_id, court_id) REFERENCES app.courts(club_id, id),
  UNIQUE (id, coach_id, player_id)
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
  recurrence_rule text,
  max_players integer NOT NULL CHECK (max_players > 0),
  price_cents integer NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
  currency text NOT NULL DEFAULT 'usd' CHECK (currency ~ '^[a-z]{3}$'),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'cancelled')),
  is_public boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  CHECK (court_id IS NULL OR club_id IS NOT NULL),
  FOREIGN KEY (club_id, court_id) REFERENCES app.courts(club_id, id),
  UNIQUE (id, coach_id)
);

CREATE TABLE app.class_rosters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id uuid NOT NULL REFERENCES app.coach_classes(id) ON DELETE CASCADE,
  player_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'enrolled', 'cancelled')),
  enrolled_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'enrolled' OR enrolled_at IS NOT NULL),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  UNIQUE (class_id, player_id)
);

CREATE TABLE app.class_waitlists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id uuid NOT NULL REFERENCES app.coach_classes(id) ON DELETE CASCADE,
  player_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  position integer CHECK (position > 0),
  status text NOT NULL DEFAULT 'waiting'
    CHECK (status IN ('waiting', 'offered', 'accepted', 'expired', 'cancelled')),
  offered_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at IS NULL OR (offered_at IS NOT NULL AND expires_at > offered_at)),
  UNIQUE (class_id, player_id)
);

CREATE TABLE app.subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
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
    OR (current_period_start IS NOT NULL AND current_period_end > current_period_start))
);

CREATE TABLE app.payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payer_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  booking_id uuid REFERENCES app.court_bookings(id) ON DELETE SET NULL,
  lesson_id uuid REFERENCES app.coach_lessons(id) ON DELETE SET NULL,
  class_id uuid REFERENCES app.coach_classes(id) ON DELETE SET NULL,
  subscription_id uuid REFERENCES app.subscriptions(id) ON DELETE SET NULL,
  amount_cents integer NOT NULL CHECK (amount_cents >= 0),
  platform_fee_cents integer NOT NULL DEFAULT 0 CHECK (platform_fee_cents >= 0),
  stripe_fee_cents integer NOT NULL DEFAULT 0 CHECK (stripe_fee_cents >= 0),
  currency text NOT NULL DEFAULT 'usd' CHECK (currency ~ '^[a-z]{3}$'),
  status text NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed', 'refunded', 'cancelled')),
  stripe_payment_intent_id text UNIQUE,
  stripe_checkout_session_id text UNIQUE,
  stripe_charge_id text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(booking_id, lesson_id, class_id, subscription_id) <= 1),
  UNIQUE (id, payer_id, currency)
);

CREATE TABLE app.refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL,
  payer_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  currency text NOT NULL DEFAULT 'usd',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed', 'canceled')),
  reason text,
  stripe_refund_id text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (payment_id, payer_id, currency) REFERENCES app.payments(id, payer_id, currency) ON DELETE CASCADE
);

CREATE TABLE app.payouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  coach_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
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
  FOREIGN KEY (class_id, coach_id) REFERENCES app.coach_classes(id, coach_id) ON DELETE CASCADE,
  FOREIGN KEY (class_id, player_id) REFERENCES app.class_rosters(class_id, player_id) ON DELETE CASCADE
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

CREATE INDEX court_availability_club_time_idx ON app.court_availability (club_id, starts_at, ends_at);
CREATE INDEX court_availability_open_court_time_idx ON app.court_availability (court_id, starts_at)
  WHERE status = 'open';
CREATE INDEX court_holds_club_time_idx ON app.court_holds (club_id, starts_at, ends_at);
CREATE INDEX court_holds_player_idx ON app.court_holds (player_id);
CREATE INDEX court_holds_active_expiry_idx ON app.court_holds (expires_at) WHERE status = 'active';
CREATE UNIQUE INDEX court_holds_active_slot_idx ON app.court_holds (availability_id)
  WHERE status = 'active';
CREATE INDEX court_bookings_player_time_idx ON app.court_bookings (player_id, starts_at);
CREATE INDEX court_bookings_court_time_idx ON app.court_bookings (court_id, starts_at, ends_at);
CREATE UNIQUE INDEX court_bookings_live_slot_idx ON app.court_bookings (availability_id)
  WHERE status IN ('pending', 'confirmed');
CREATE INDEX coach_lessons_coach_time_idx ON app.coach_lessons (coach_id, starts_at);
CREATE INDEX coach_lessons_player_time_idx ON app.coach_lessons (player_id, starts_at);
CREATE INDEX coach_classes_coach_time_idx ON app.coach_classes (coach_id, starts_at);
CREATE INDEX coach_classes_club_time_idx ON app.coach_classes (club_id, starts_at);
CREATE INDEX class_rosters_player_class_idx ON app.class_rosters (player_id, class_id);
CREATE INDEX class_waitlists_player_class_idx ON app.class_waitlists (player_id, class_id);
CREATE INDEX subscriptions_user_status_idx ON app.subscriptions (user_id, status);
CREATE INDEX payments_payer_status_idx ON app.payments (payer_id, status);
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
    'clubs', 'courts', 'court_availability', 'court_holds', 'court_bookings', 'coach_lessons',
    'coach_classes', 'class_rosters', 'class_waitlists', 'subscriptions', 'payments', 'refunds',
    'payouts', 'coach_reviews', 'player_bag_items'
  ] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', relation);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON app.%I
      FOR EACH ROW EXECUTE FUNCTION app.set_updated_at()', relation || '_set_updated_at', relation);
  END LOOP;
END;
$$;

GRANT SELECT (id, name, address, city, state, zip, latitude, longitude, timezone, is_active,
  is_public, created_at, updated_at) ON app.clubs TO courtside_app;
GRANT SELECT (id, club_id, name, surface, is_indoor, has_lights, is_active, created_at, updated_at)
  ON app.courts TO courtside_app;
GRANT SELECT (id, court_id, club_id, starts_at, ends_at, price_cents, currency, status,
  created_at, updated_at) ON app.court_availability TO courtside_app;
GRANT SELECT (id, availability_id, court_id, club_id, player_id, starts_at, ends_at, status,
  expires_at, created_at, updated_at) ON app.court_holds TO courtside_app;
GRANT SELECT (id, player_id, club_id, court_id, availability_id, hold_id, starts_at, ends_at, status,
    subtotal_cents, platform_fee_cents, total_cents, currency, split_payment_enabled,
    confirmation_code, cancelled_at, cancellation_reason, created_at, updated_at),
  INSERT (player_id, club_id, court_id, availability_id, starts_at, ends_at, split_payment_enabled),
  UPDATE (status, cancelled_at, cancellation_reason)
  ON app.court_bookings TO courtside_app;
GRANT SELECT (id, coach_id, player_id, club_id, court_id, starts_at, ends_at, status, rate_cents,
    platform_fee_cents, total_cents, currency, notes, cancelled_at, created_at, updated_at),
  INSERT (coach_id, player_id, club_id, court_id, starts_at, ends_at, notes),
  UPDATE (status, cancelled_at) ON app.coach_lessons TO courtside_app;
GRANT SELECT (id, coach_id, club_id, court_id, title, description, starts_at, ends_at,
    recurrence_rule, max_players, price_cents, currency, status, is_public, created_at, updated_at),
  INSERT (coach_id, club_id, court_id, title, description, starts_at, ends_at,
    recurrence_rule, max_players, price_cents, currency, status, is_public),
  UPDATE (club_id, court_id, title, description, starts_at, ends_at,
    recurrence_rule, max_players, price_cents, currency, status, is_public)
  ON app.coach_classes TO courtside_app;
GRANT SELECT (id, class_id, player_id, status, enrolled_at, cancelled_at, created_at, updated_at),
  INSERT (class_id, player_id), UPDATE (status, cancelled_at)
  ON app.class_rosters TO courtside_app;
GRANT SELECT (id, class_id, player_id, position, status, offered_at, expires_at, created_at, updated_at),
  INSERT (class_id, player_id), UPDATE (status, position, offered_at, expires_at)
  ON app.class_waitlists TO courtside_app;
GRANT SELECT (id, user_id, audience, tier, billing_interval, status, trial_ends_at,
    current_period_start, current_period_end, cancel_at_period_end, created_at, updated_at)
  ON app.subscriptions TO courtside_app;
GRANT SELECT (id, payer_id, booking_id, lesson_id, class_id, subscription_id, amount_cents,
    platform_fee_cents, currency, status, created_at, updated_at)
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
CREATE POLICY court_availability_read_for_slot_check ON app.court_availability FOR SELECT TO CURRENT_USER
  USING (status = 'open');
CREATE POLICY court_holds_read_for_slot_check ON app.court_holds FOR SELECT TO CURRENT_USER
  USING (status = 'active');
CREATE POLICY court_bookings_read_for_slot_check ON app.court_bookings FOR SELECT TO CURRENT_USER
  USING (status IN ('pending', 'confirmed'));

CREATE FUNCTION app.is_public_slot_open(slot_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT app.current_user_id() IS NOT NULL AND EXISTS (
    SELECT FROM app.court_availability a
    JOIN app.courts c ON c.id = a.court_id
    JOIN app.clubs v ON v.id = a.club_id
    WHERE a.id = slot_id AND a.status = 'open' AND c.is_active AND v.is_active AND v.is_public
      AND NOT EXISTS (
        SELECT FROM app.court_holds h WHERE h.availability_id = a.id AND h.status = 'active'
      )
      AND NOT EXISTS (
        SELECT FROM app.court_bookings b WHERE b.availability_id = a.id AND b.status IN ('pending', 'confirmed')
      )
  );
$$;

REVOKE ALL ON FUNCTION app.is_public_slot_open(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.is_public_slot_open(uuid) TO courtside_app;

CREATE POLICY court_availability_read_open ON app.court_availability FOR SELECT TO courtside_app
  USING (status = 'open' AND app.is_public_slot_open(id));

CREATE POLICY court_holds_read_own ON app.court_holds FOR SELECT TO courtside_app
  USING (player_id = app.current_user_id());

CREATE POLICY court_bookings_read_own ON app.court_bookings FOR SELECT TO courtside_app
  USING (player_id = app.current_user_id());
CREATE POLICY court_bookings_insert_own ON app.court_bookings FOR INSERT TO courtside_app
  WITH CHECK (player_id = app.current_user_id() AND status = 'pending'
    AND EXISTS (SELECT FROM app.player_profiles WHERE user_id = player_id)
    AND EXISTS (SELECT FROM app.user_roles WHERE user_id = player_id AND role = 'player')
    AND EXISTS (
      SELECT FROM app.court_availability a
      WHERE (a.id, a.club_id, a.court_id, a.starts_at, a.ends_at) =
        (availability_id, court_bookings.club_id, court_bookings.court_id,
          court_bookings.starts_at, court_bookings.ends_at)
    )
  );
CREATE POLICY court_bookings_cancel_own ON app.court_bookings FOR UPDATE TO courtside_app
  USING (player_id = app.current_user_id() AND status IN ('pending', 'confirmed'))
  WITH CHECK (player_id = app.current_user_id() AND status = 'cancelled');

CREATE POLICY coach_lessons_read_participants ON app.coach_lessons FOR SELECT TO courtside_app
  USING (app.current_user_id() IN (player_id, coach_id));
CREATE POLICY coach_lessons_request_own ON app.coach_lessons FOR INSERT TO courtside_app
  WITH CHECK (
    player_id = app.current_user_id() AND status = 'requested'
    AND EXISTS (SELECT FROM app.player_profiles WHERE user_id = player_id)
    AND EXISTS (SELECT FROM app.user_roles WHERE user_id = player_id AND role = 'player')
    AND EXISTS (SELECT FROM app.coach_directory WHERE user_id = coach_id)
    AND (club_id IS NULL OR EXISTS (SELECT FROM app.clubs WHERE id = coach_lessons.club_id))
    AND (court_id IS NULL OR EXISTS (
      SELECT FROM app.courts c WHERE (c.club_id, c.id) = (coach_lessons.club_id, court_id)
    ))
  );
CREATE POLICY coach_lessons_cancel_participants ON app.coach_lessons FOR UPDATE TO courtside_app
  USING (app.current_user_id() IN (player_id, coach_id) AND status IN ('requested', 'confirmed'))
  WITH CHECK (app.current_user_id() IN (player_id, coach_id) AND status = 'cancelled');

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
  ) OR EXISTS (
    SELECT FROM app.class_waitlists WHERE class_id = target_class_id AND player_id = app.current_user_id()
  );
$$;

REVOKE ALL ON FUNCTION app.has_class_membership(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.has_class_membership(uuid) TO courtside_app;

CREATE POLICY coach_classes_read_visible ON app.coach_classes FOR SELECT TO courtside_app
  USING (
    coach_id = app.current_user_id()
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
    AND (NOT is_public OR EXISTS (SELECT FROM app.users WHERE id = coach_id AND NOT is_minor))
    AND (status = 'cancelled' OR (
      (club_id IS NULL OR EXISTS (SELECT FROM app.clubs WHERE id = coach_classes.club_id))
      AND (court_id IS NULL OR EXISTS (
        SELECT FROM app.courts c WHERE (c.club_id, c.id) = (coach_classes.club_id, court_id)
      ))
    ))
  );

CREATE POLICY class_rosters_read_participants ON app.class_rosters FOR SELECT TO courtside_app
  USING (player_id = app.current_user_id() OR EXISTS (
    SELECT FROM app.coach_classes WHERE id = class_id AND coach_id = app.current_user_id()
  ));
CREATE POLICY class_rosters_request_own ON app.class_rosters FOR INSERT TO courtside_app
  WITH CHECK (
    player_id = app.current_user_id() AND status = 'pending'
    AND EXISTS (SELECT FROM app.player_profiles WHERE user_id = player_id)
    AND EXISTS (SELECT FROM app.user_roles WHERE user_id = player_id AND role = 'player')
    AND EXISTS (SELECT FROM app.coach_classes WHERE id = class_id AND status = 'published' AND is_public)
  );
CREATE POLICY class_rosters_cancel_participants ON app.class_rosters FOR UPDATE TO courtside_app
  USING (status IN ('pending', 'enrolled') AND (player_id = app.current_user_id() OR EXISTS (
    SELECT FROM app.coach_classes WHERE id = class_id AND coach_id = app.current_user_id()
  )))
  WITH CHECK (status = 'cancelled' AND (player_id = app.current_user_id() OR EXISTS (
    SELECT FROM app.coach_classes WHERE id = class_id AND coach_id = app.current_user_id()
  )));

CREATE POLICY class_waitlists_read_participants ON app.class_waitlists FOR SELECT TO courtside_app
  USING (player_id = app.current_user_id() OR EXISTS (
    SELECT FROM app.coach_classes WHERE id = class_id AND coach_id = app.current_user_id()
  ));
CREATE POLICY class_waitlists_join_own ON app.class_waitlists FOR INSERT TO courtside_app
  WITH CHECK (
    player_id = app.current_user_id() AND status = 'waiting'
    AND EXISTS (SELECT FROM app.player_profiles WHERE user_id = player_id)
    AND EXISTS (SELECT FROM app.user_roles WHERE user_id = player_id AND role = 'player')
    AND EXISTS (SELECT FROM app.coach_classes WHERE id = class_id AND status = 'published' AND is_public)
  );
CREATE POLICY class_waitlists_update_coach ON app.class_waitlists FOR UPDATE TO courtside_app
  USING (EXISTS (
    SELECT FROM app.coach_classes WHERE id = class_id AND coach_id = app.current_user_id()
  ))
  WITH CHECK (EXISTS (
    SELECT FROM app.coach_classes WHERE id = class_id AND coach_id = app.current_user_id()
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
  USING (app.current_user_id() IN (player_id, coach_id) OR (
    app.current_user_id() IS NOT NULL AND is_public
    AND EXISTS (SELECT FROM app.coach_directory WHERE user_id = coach_id)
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
          AND r.player_id = coach_reviews.player_id AND r.status = 'enrolled'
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

GRANT SELECT, INSERT, UPDATE ON app.clubs, app.courts, app.court_availability, app.court_holds,
  app.court_bookings, app.coach_lessons, app.coach_classes, app.class_rosters, app.class_waitlists,
  app.subscriptions, app.payments, app.refunds, app.payouts, app.coach_reviews TO courtside_service;

DO $$
DECLARE
  relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY[
    'clubs', 'courts', 'court_availability', 'court_holds', 'court_bookings', 'coach_lessons',
    'coach_classes', 'class_rosters', 'class_waitlists', 'subscriptions', 'payments', 'refunds',
    'payouts', 'coach_reviews'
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
