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
      AND club_id = ''20000000-0000-4000-8000-000000000002'' AND starts_at > now()
      AND starts_at < now() + interval ''14 days''', 39),
    ('new club court slots', 'SELECT 1 FROM app.court_availability WHERE status = ''open''
      AND club_id::text LIKE ''44000000-%'' AND starts_at > now()', 156),
    ('public demo coaches', 'SELECT 1 FROM app.coach_directory', 3),
    ('upcoming coach openings', 'SELECT 1 FROM app.coach_openings WHERE status = ''open''
      AND coach_id = ''00000000-0000-4000-8000-000000000003'' AND starts_at > now()
      AND starts_at < now() + interval ''14 days''', 26),
    ('new coach openings', 'SELECT 1 FROM app.coach_openings WHERE status = ''open''
      AND coach_id::text LIKE ''%0000000002_'' AND starts_at > now()', 52),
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
  IF (SELECT count(*) FROM app.gauntlet_runs r JOIN app.partner_preferences p ON p.player_id = r.player_id
      WHERE r.status = 'matching' AND p.is_active AND p.city = 'Arlington Heights') <> 2 THEN
    RAISE EXCEPTION 'Taylor has no Gauntlet opponents waiting';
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
