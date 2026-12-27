BEGIN;

SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000001';

DO $$
DECLARE
  fixture record;
  actual integer;
BEGIN
  FOR fixture IN SELECT * FROM (VALUES
    ('upcoming court slots', 'SELECT 1 FROM app.court_availability WHERE status = ''open''
      AND club_id = ''20000000-0000-4000-8000-000000000002'' AND (starts_at AT TIME ZONE ''America/Chicago'')::date - (now() AT TIME ZONE ''America/Chicago'')::date
      BETWEEN 1 AND 13', 91),
    ('new club court slots', 'SELECT 1 FROM app.court_availability WHERE status = ''open''
      AND club_id::text LIKE ''44000000-%'' AND (starts_at AT TIME ZONE ''America/Chicago'')::date - (now() AT TIME ZONE ''America/Chicago'')::date
      BETWEEN 1 AND 13', 364),
    ('public demo coaches', 'SELECT 1 FROM app.coach_directory', 3),
    ('upcoming coach openings', 'SELECT 1 FROM app.coach_openings WHERE status = ''open''
      AND coach_id = ''00000000-0000-4000-8000-000000000003'' AND (starts_at AT TIME ZONE ''America/Chicago'')::date - (now() AT TIME ZONE ''America/Chicago'')::date
      BETWEEN 1 AND 13', 26),
    ('new coach openings', 'SELECT 1 FROM app.coach_openings WHERE status = ''open''
      AND coach_id::text LIKE ''%0000000002_'' AND (starts_at AT TIME ZONE ''America/Chicago'')::date - (now() AT TIME ZONE ''America/Chicago'')::date
      BETWEEN 1 AND 13', 52),
    ('new leagues', 'SELECT 1 FROM app.leagues WHERE id::text LIKE ''49000000-%'' AND is_public', 2),
    ('new divisions', 'SELECT 1 FROM app.divisions WHERE id::text LIKE ''51000000-%''', 4),
    ('open enrollment season', 'SELECT 1 FROM app.seasons WHERE id::text LIKE ''50000000-%''
      AND status = ''enrolling'' AND starts_on > current_date', 1),
    ('open league match this week', 'SELECT 1 FROM app.matches m JOIN app.weekly_pairings p ON p.id = m.pairing_id
      WHERE m.status = ''unscheduled'' AND m.id::text LIKE ''47000000-%''
      AND p.window_starts_at <= now() AND p.window_ends_at > now()', 1),
    ('upcoming gauntlet posts', 'SELECT 1 FROM app.gauntlet_posts WHERE id::text LIKE ''54000000-%''
      AND status = ''open'' AND starts_at > now()', 2),
    ('joinable public classes', 'SELECT 1 FROM app.coach_classes WHERE id::text LIKE ''45000000-%''
      AND is_public AND status = ''published'' AND starts_at > now()', 4),
    ('upcoming class for Taylor', 'SELECT 1 FROM app.class_rosters r JOIN app.coach_classes c ON c.id = r.class_id
      WHERE r.player_id = app.current_user_id() AND r.status = ''enrolled'' AND c.id::text LIKE ''45000000-%''
      AND c.starts_at > now()', 1),
    ('upcoming court booking', 'SELECT 1 FROM app.court_bookings WHERE status = ''confirmed''
      AND confirmation_code LIKE ''demo-%'' AND starts_at > now()', 1),
    ('upcoming lesson', 'SELECT 1 FROM app.coach_lessons WHERE status = ''confirmed'' AND starts_at > now()
      AND notes LIKE ''Demo lesson:%''', 1),
    ('recent sessions', 'SELECT 1 FROM app.session_logs WHERE id::text LIKE ''41200000-%''', 4),
    ('public demo posts', 'SELECT 1 FROM app.feed_posts WHERE id::text LIKE ''41300000-%''
      AND visibility = ''public''', 5),
    ('open match', 'SELECT 1 FROM app.matches WHERE id = ''47000000-0000-4000-8000-000000000002''', 1)
  ) AS expected(name, query, rows)
  LOOP
    EXECUTE format('SELECT count(*) FROM (%s) q', fixture.query) INTO actual;
    IF actual <> fixture.rows THEN
      RAISE EXCEPTION 'Expected % %, got %', fixture.rows, fixture.name, actual;
    END IF;
  END LOOP;
END;
$$;

ROLLBACK;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM app.clip_analyses a
    JOIN app.clips c ON c.id = a.clip_id
    JOIN app.consent_records v ON v.id = c.consent_id AND v.revoked_at IS NULL
      AND v.policy_version = 'ai-coach-clip:v1'
    WHERE (a.hud->>'durationMs')::integer = c.duration_ms
  ) THEN
    RAISE EXCEPTION 'Morgan has no viewable AI Coach analysis';
  END IF;
END;
$$;

DO $$
BEGIN
  IF (SELECT count(*) FROM app.users WHERE password_hash LIKE 'scrypt:%') <> 12 THEN
    RAISE EXCEPTION 'Expected twelve demo accounts with a password';
  END IF;
  IF (SELECT count(DISTINCT password_hash) FROM app.users) <> 12
      OR (SELECT count(DISTINCT split_part(password_hash, ':', 2)) FROM app.users) <> 12 THEN
    RAISE EXCEPTION 'Demo accounts must not share a password salt or hash';
  END IF;
  IF (SELECT count(*) FROM app.gauntlet_runs r JOIN app.partner_preferences p ON p.player_id = r.player_id
      WHERE r.status = 'matching' AND p.is_active AND p.city = 'Arlington Heights') <> 2 THEN
    RAISE EXCEPTION 'Taylor has no Gauntlet opponents waiting';
  END IF;
END;
$$;
DO $$
BEGIN
  IF (now() AT TIME ZONE 'America/Chicago')::time < '19:00' AND (
    SELECT count(DISTINCT a.club_id) FROM app.court_availability a JOIN app.clubs c ON c.id = a.club_id
    WHERE c.is_public AND c.external_booking_url IS NULL AND a.status = 'open' AND a.starts_at > now()
      AND (a.starts_at AT TIME ZONE 'America/Chicago')::date = (now() AT TIME ZONE 'America/Chicago')::date) <> 3 THEN
    RAISE EXCEPTION 'A bookable club has no open court time today';
  END IF;
  IF EXISTS (SELECT FROM app.standings WHERE division_id = '51000000-0000-4000-8000-000000000004'
      AND points <> wins) THEN
    RAISE EXCEPTION 'Singles standings award one point per win';
  END IF;
  IF EXISTS (
    SELECT FROM app.matches m
    JOIN app.rating_history w ON w.match_id = m.id AND w.player_id = m.winner_id
    JOIN app.rating_history l ON l.match_id = m.id AND l.player_id <> m.winner_id
    WHERE m.id IN ('47000000-0000-4000-8000-000000000001', '47000000-0000-4000-8000-000000000011',
        '47000000-0000-4000-8000-000000000012')
      AND abs(w.rating_after - w.rating_before
        - 32 * (1 - 1 / (1 + 10 ^ ((l.rating_before - w.rating_before) / 400)))) > 0.01
  ) THEN
    RAISE EXCEPTION 'Seeded ratings do not follow the Elo formula';
  END IF;
END;
$$;

DO $$
BEGIN
  IF EXISTS (
    SELECT FROM (SELECT id FROM app.court_availability UNION ALL SELECT id FROM app.coach_openings
      UNION ALL SELECT id FROM app.court_bookings UNION ALL SELECT id FROM app.coach_lessons) ids
    WHERE id::text !~ '^.{14}4.{4}[89ab]'
  ) THEN
    RAISE EXCEPTION 'The API rejects ids that are not RFC 4122 UUIDs';
  END IF;
END;
$$;
\echo 'PASS: demo accounts and upcoming demo data are visible under row-level security'
