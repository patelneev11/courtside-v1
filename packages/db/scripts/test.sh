#!/usr/bin/env bash
set -euo pipefail

db_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

if [[ -n ${DATABASE_URL:-} ]]; then
  run_sql() {
    psql -X -q -v ON_ERROR_STOP=1 --dbname="$DATABASE_URL" "$@"
  }
else
  container=$(docker run --rm -d --network none -e POSTGRES_HOST_AUTH_METHOD=trust postgres:16-alpine)
  trap 'docker stop "$container" >/dev/null' EXIT

  ready=false
  for ((attempt = 0; attempt < 30; attempt++)); do
    if docker exec "$container" pg_isready -h 127.0.0.1 -U postgres -d postgres -q; then
      ready=true
      break
    fi
    sleep 1
  done
  if [[ $ready != true ]]; then
    docker logs "$container" >&2
    exit 1
  fi

  run_sql() {
    docker exec -i "$container" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres "$@"
  }
fi

echo 'Applying 0001_core_schema.up.sql'
run_sql < "$db_dir/migrations/0001_core_schema.up.sql"
echo 'Applying 0002_book_and_profile.up.sql'
run_sql < "$db_dir/migrations/0002_book_and_profile.up.sql"
schema_snapshot() {
  run_sql -At -c "
    SELECT 'relation', n.nspname, c.relname, c.relkind, c.relacl::text, c.relrowsecurity, c.relforcerowsecurity
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname LIKE 'app%' ORDER BY 2, 3;
    SELECT 'column', attrelid::regclass::text, attname, attacl::text FROM pg_attribute
      JOIN pg_class c ON c.oid = attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname LIKE 'app%' AND attnum > 0 AND NOT attisdropped ORDER BY 2, 3;
    SELECT 'policy', tablename, policyname, permissive, roles, cmd, qual, with_check FROM pg_policies
      WHERE schemaname = 'app' ORDER BY 2, 3;
    SELECT 'trigger', tgrelid::regclass, tgname FROM pg_trigger WHERE NOT tgisinternal ORDER BY 2, 3;
    SELECT 'function', p.oid::regprocedure, p.proacl::text FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname LIKE 'app%' ORDER BY 2;
    SELECT 'schema', nspname, nspacl::text FROM pg_namespace WHERE nspname LIKE 'app%' ORDER BY 2;"
}
before_0003=$(schema_snapshot)
echo 'Applying 0003_compete_social_ai.up.sql'
run_sql < "$db_dir/migrations/0003_compete_social_ai.up.sql"
store_schema_snapshot() {
  schema_snapshot
  run_sql -At -c "SELECT conrelid::regclass::text, conname, convalidated, pg_get_constraintdef(oid)
    FROM pg_constraint WHERE connamespace = 'app'::regnamespace ORDER BY 1, 2;"
}
echo 'Loading pilot fixtures twice'
for pass in 1 2; do
  run_sql < "$db_dir/seeds/0001_pilot_city_seed.sql"
  run_sql < "$db_dir/seeds/0002_pilot_city_book_seed.sql"
  run_sql < "$db_dir/seeds/0003_pilot_city_compete_social_ai_seed.sql"
done
echo 'Testing row-level security'
run_sql < "$db_dir/tests/rls.sql"
run_sql < "$db_dir/tests/rls_0002.sql"
run_sql < "$db_dir/tests/rls_0003.sql"
before_0004=$(store_schema_snapshot)
echo 'Applying 0004_phase4_5_store_fixes.up.sql'
run_sql < "$db_dir/migrations/0004_phase4_5_store_fixes.up.sql"
after_0004=$(store_schema_snapshot)
echo 'Testing 0004 row-level security'
run_sql < "$db_dir/tests/rls_0004.sql"
elo_schema_snapshot() {
  run_sql -At -c "
    SELECT attrelid::regclass, attname, format_type(atttypid, atttypmod), attnotnull, pg_get_expr(adbin, adrelid)
    FROM pg_attribute LEFT JOIN pg_attrdef ON adrelid = attrelid AND adnum = attnum
    WHERE (attrelid, attname) IN (
      ('app.player_profiles'::regclass, 'courtside_rating'),
      ('app.partner_preferences'::regclass, 'courtside_rating'),
      ('app.rating_history'::regclass, 'rating_before'),
      ('app.rating_history'::regclass, 'rating_after')
    ) ORDER BY attrelid::regclass::text, attname;"
}
elo_index_snapshot() {
  run_sql -At -c "
    SELECT pg_get_indexdef(indexrelid), indisvalid
    FROM pg_index WHERE indrelid IN ('app.player_profiles'::regclass,
      'app.partner_preferences'::regclass, 'app.rating_history'::regclass) ORDER BY 1;"
}
before_0005=$(elo_schema_snapshot)
before_0005_indexes=$(elo_index_snapshot)
echo 'Applying 0005_widen_elo_columns.up.sql'
run_sql < "$db_dir/migrations/0005_widen_elo_columns.up.sql"
after_0005=$(elo_schema_snapshot)
if [[ $(printf '%s\n' "$after_0005" | wc -l) -ne 4 ||
      $(printf '%s\n' "$after_0005" | cut -d '|' -f3-4 | sort -u) != 'double precision|t' ]] ||
    ! diff <(echo "$before_0005_indexes") <(elo_index_snapshot); then
  echo 'FAIL: 0005 did not preserve NOT NULL and indexes while widening all four Elo columns' >&2
  exit 1
fi
echo 'Testing 0005 Elo precision and row-level security'
run_sql < "$db_dir/tests/rls_0005.sql"
leaderboard_video_schema_snapshot() {
  store_schema_snapshot
  run_sql -At -c "
    SELECT c.relname, c.reloptions, pg_get_viewdef(c.oid)
    FROM pg_class c WHERE c.relnamespace = 'app'::regnamespace AND c.relkind = 'v' ORDER BY 1;
    SELECT pg_get_indexdef(indexrelid), indisvalid
    FROM pg_index WHERE indrelid IN (to_regclass('app.leaderboard_point_ledger'),
      to_regclass('app.clip_analysis_frames'), to_regclass('app.public_parks'),
      to_regclass('app.public_park_courts'), to_regclass('app.public_court_checkins'),
      to_regclass('app.public_court_sessions'), to_regclass('app.public_court_participants'),
      to_regclass('app.public_court_matchmaking_opt_ins')) ORDER BY 1;
    SELECT pg_get_functiondef('app.purge_clip(uuid)'::regprocedure);"
}
before_0006=$(leaderboard_video_schema_snapshot)
echo 'Applying 0006_leaderboards_and_ai_video.up.sql'
run_sql < "$db_dir/migrations/0006_leaderboards_and_ai_video.up.sql"
after_0006=$(leaderboard_video_schema_snapshot)
echo 'Checking verified Chicago public parks seed idempotency'
run_sql < "$db_dir/seeds/0005_chicago_public_parks_seed.sql"
public_directory_snapshot() {
  run_sql -At -c "SELECT to_jsonb(c) FROM app.public_court_cities c ORDER BY slug;
    SELECT to_jsonb(p) FROM app.public_parks p ORDER BY slug;
    SELECT to_jsonb(c) FROM app.public_park_courts c ORDER BY park_id, court_number;"
}
public_directory=$(public_directory_snapshot)
run_sql < "$db_dir/seeds/0005_chicago_public_parks_seed.sql"
if ! diff <(echo "$public_directory") <(public_directory_snapshot); then
  echo 'FAIL: Chicago public parks seed changed the directory on reload' >&2
  exit 1
fi
check_chicago_directory() {
  if [[ $(run_sql -At -c "
    SELECT count(*) FROM app.public_parks WHERE city_slug = 'chicago';
    SELECT count(*) FROM app.public_park_courts c JOIN app.public_parks p ON p.id = c.park_id
      WHERE p.city_slug = 'chicago' AND c.surface = p.surface AND c.venue_type = p.venue_type;
    SELECT count(*) FROM app.public_court_checkins;
    SELECT count(*) FROM app.public_court_sessions;
    SELECT count(*) FROM app.public_court_participants;
    SELECT count(*) FROM app.leaderboard_point_ledger;") != $'8\n56\n0\n0\n0\n0' ]]; then
    echo 'FAIL: Chicago seed is missing parks or courts or created player activity' >&2
    exit 1
  fi
  echo 'PASS: Chicago seed populated 8 parks and 56 courts with zero player activity'
}
check_chicago_directory
echo 'Testing 0006 leaderboards, AI video and public courts row-level security'
run_sql < "$db_dir/tests/rls_0006.sql"
before_0007=$(store_schema_snapshot)
echo 'Applying 0007_google_oauth.up.sql'
run_sql < "$db_dir/migrations/0007_google_oauth.up.sql"
echo 'Testing 0007 OAuth registration, unlinking and row-level security'
run_sql < "$db_dir/tests/rls_0007.sql"
echo 'Rolling back 0007_google_oauth'
run_sql < "$db_dir/migrations/0007_google_oauth.down.sql"
if ! diff <(echo "$before_0007") <(store_schema_snapshot); then
  echo 'FAIL: 0007 rollback did not restore the pre-OAuth schema' >&2
  exit 1
fi
echo 'PASS: 0007 rollback restores the pre-OAuth schema, constraints, grants and policies'
run_sql -c "
  INSERT INTO app.challenges (title, metric, cadence, target, starts_at, ends_at, is_published, club_id)
  SELECT '0006 downgrade ' || m, m, 'weekly', target, now(), now() + interval '1 week', true,
    CASE WHEN m = 'club_hours' THEN '20000000-0000-4000-8000-000000000001'::uuid END
  FROM (VALUES ('court_time_minutes', 90), ('club_hours', 1), ('sessions_count', 1),
    ('verified_wins', 1), ('streak_days', 1)) f(m, target);
  INSERT INTO app.challenges (title, metric, cadence, target, starts_at, ends_at)
  VALUES ('0006 minute floor', 'court_time_minutes', 'weekly', 0.10, now(), now() + interval '1 week');
  INSERT INTO app.challenge_participants (challenge_id, player_id, progress)
  SELECT id, '00000000-0000-4000-8000-000000000001', 50.20
  FROM app.challenges WHERE title = '0006 downgrade court_time_minutes';"
echo 'Rolling back 0006_leaderboards_and_ai_video'
run_sql < "$db_dir/migrations/0006_leaderboards_and_ai_video.down.sql"
if ! diff <(echo "$before_0006") <(echo "$(leaderboard_video_schema_snapshot)"); then
  echo 'FAIL: 0006 rollback did not restore the 0005 schema' >&2
  exit 1
fi
echo 'PASS: 0006 rollback restores the 0005 schema, grants, policies and clip purge'
if [[ $(run_sql -At -c "SELECT string_agg(metric, ',' ORDER BY title) FROM app.challenges
    WHERE title LIKE '0006 downgrade %'") != 'court_hours,court_hours,sessions,sessions,skill_score' ]]; then
  echo 'FAIL: 0006 rollback did not preserve and downgrade all five challenge rows' >&2
  exit 1
fi
echo 'PASS: 0006 rollback preserves five committed challenge rows with legacy metrics'
if [[ $(run_sql -At -c "
    SELECT c.target, cp.progress, c.is_published
    FROM app.challenges c JOIN app.challenge_participants cp ON cp.challenge_id = c.id
    WHERE c.title = '0006 downgrade court_time_minutes';
    SELECT target FROM app.challenges WHERE title = '0006 minute floor' AND metric = 'court_hours';
    SELECT string_agg(is_published::text, ',' ORDER BY title) FROM app.challenges
    WHERE title IN ('0006 downgrade club_hours', '0006 downgrade sessions_count',
      '0006 downgrade streak_days', '0006 downgrade verified_wins');") != $'1.50|0.84|t\n0.01\ntrue,true,false,false' ]]; then
  echo 'FAIL: 0006 rollback did not convert minute units or unpublish incompatible metrics' >&2
  exit 1
fi
echo 'PASS: 0006 rollback converts minute targets and progress to hours and unpublishes incompatible metrics'
run_sql -c "
  UPDATE app.player_profiles SET courtside_rating = 1516.123456789
    WHERE user_id = '00000000-0000-4000-8000-000000000001';
  UPDATE app.rating_history SET rating_before = 1500.876543219, rating_after = 1516.123456789
    WHERE player_id = '00000000-0000-4000-8000-000000000001';"
echo 'Rolling back 0005_widen_elo_columns'
run_sql < "$db_dir/migrations/0005_widen_elo_columns.down.sql"
if ! diff <(echo "$before_0005") <(elo_schema_snapshot) ||
    ! diff <(echo "$before_0005_indexes") <(elo_index_snapshot) ||
    ! diff <(echo "$after_0004") <(store_schema_snapshot); then
  echo 'FAIL: 0005 rollback did not restore the 0004 schema' >&2
  exit 1
fi
rounded_elo=$(run_sql -At -c "
  SELECT p.courtside_rating, pp.courtside_rating, h.rating_before, h.rating_after
  FROM app.player_profiles p JOIN app.partner_preferences pp ON pp.player_id = p.user_id
  JOIN app.rating_history h ON h.player_id = p.user_id
  WHERE p.user_id = '00000000-0000-4000-8000-000000000001';")
if [[ $rounded_elo != '1516.12|1516.12|1500.88|1516.12' ]]; then
  echo 'FAIL: 0005 rollback did not round all four Elo values to two decimal places' >&2
  exit 1
fi
echo 'PASS: 0005 rollback restores Elo types, defaults, indexes and RLS and rounds existing ratings'
echo 'Rolling back 0004_phase4_5_store_fixes'
run_sql < "$db_dir/migrations/0004_phase4_5_store_fixes.down.sql"
if ! diff <(echo "$before_0004") <(store_schema_snapshot); then
  echo 'FAIL: 0004 rollback did not restore the 0003 schema' >&2
  exit 1
fi
echo 'PASS: 0004 rollback restores the 0003 schema, constraints, grants and policies'
echo 'Rolling back 0003_compete_social_ai'
run_sql < "$db_dir/migrations/0003_compete_social_ai.down.sql"
if ! diff <(echo "$before_0003") <(schema_snapshot); then
  echo 'FAIL: 0003 rollback did not restore the 0002 schema' >&2
  exit 1
fi
echo 'PASS: 0003 rollback restores the 0002 schema, grants and policies'
echo 'Rolling back 0002_book_and_profile'
run_sql < "$db_dir/migrations/0002_book_and_profile.down.sql"
echo 'Rolling back 0001_core_schema'
run_sql < "$db_dir/migrations/0001_core_schema.down.sql"
echo 'Reapplying 0001_core_schema.up.sql'
run_sql < "$db_dir/migrations/0001_core_schema.up.sql"
echo 'Reapplying 0002_book_and_profile.up.sql'
run_sql < "$db_dir/migrations/0002_book_and_profile.up.sql"
echo 'Reapplying 0003_compete_social_ai.up.sql'
run_sql < "$db_dir/migrations/0003_compete_social_ai.up.sql"
echo 'Reapplying 0004_phase4_5_store_fixes.up.sql'
run_sql < "$db_dir/migrations/0004_phase4_5_store_fixes.up.sql"
if ! diff <(echo "$after_0004") <(store_schema_snapshot); then
  echo 'FAIL: 0004 reapply did not restore the 0004 schema' >&2
  exit 1
fi
echo 'Reapplying 0005_widen_elo_columns.up.sql'
run_sql < "$db_dir/migrations/0005_widen_elo_columns.up.sql"
if ! diff <(echo "$after_0005") <(elo_schema_snapshot) ||
    ! diff <(echo "$before_0005_indexes") <(elo_index_snapshot); then
  echo 'FAIL: 0005 reapply did not restore the widened Elo schema' >&2
  exit 1
fi
echo 'Reapplying 0006_leaderboards_and_ai_video.up.sql'
run_sql < "$db_dir/migrations/0006_leaderboards_and_ai_video.up.sql"
if ! diff <(echo "$after_0006") <(echo "$(leaderboard_video_schema_snapshot)"); then
  echo 'FAIL: 0006 reapply did not restore the 0006 schema' >&2
  exit 1
fi
echo 'PASS: 0006 reapply restores leaderboard, AI video and public courts schemas'
echo 'Reapplying 0007_google_oauth.up.sql'
run_sql < "$db_dir/migrations/0007_google_oauth.up.sql"
run_sql < "$db_dir/seeds/0005_chicago_public_parks_seed.sql"
check_chicago_directory
demo_counts() {
  run_sql -At -c "
    SELECT relname, (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM app.%I', relname),
      false, true, '')))[1]::text
    FROM pg_class WHERE relnamespace = 'app'::regnamespace AND relkind = 'r' ORDER BY 1;"
}
load_demo_seed() {
  run_sql -c "SET app.allow_demo_seed = 'true'" -f - < "$db_dir/seeds/0004_pilot_city_demo_seed.sql"
}
expect_demo_seed_refused() {
  local reason=$1 before output
  shift
  before=$(demo_counts)
  if output=$(run_sql "$@" -f - < "$db_dir/seeds/0004_pilot_city_demo_seed.sql" 2>&1) ||
      [[ $output != *"$reason"* ]] || ! diff <(echo "$before") <(demo_counts); then
    echo "FAIL: demo seed was not refused: $reason" >&2
    echo "$output" >&2
    exit 1
  fi
}
echo 'Loading pilot and demo fixtures twice'
for seed in 0001_pilot_city 0002_pilot_city_book 0003_pilot_city_compete_social_ai; do
  run_sql < "$db_dir/seeds/${seed}_seed.sql"
done
echo 'Testing the demo seed guard'
expect_demo_seed_refused "set app.allow_demo_seed = 'true'"
expect_demo_seed_refused "set app.allow_demo_seed = 'true'" -c "SET app.allow_demo_seed = 'false'"
run_sql -c "INSERT INTO app.users (email) VALUES ('person@example.com')"
expect_demo_seed_refused 'accounts outside @example.test' -c "SET app.allow_demo_seed = 'true'"
run_sql -c "DELETE FROM app.users WHERE email = 'person@example.com'"
load_demo_seed
first_counts=$(demo_counts)
for seed in 0001_pilot_city 0002_pilot_city_book 0003_pilot_city_compete_social_ai; do
  run_sql < "$db_dir/seeds/${seed}_seed.sql"
done
load_demo_seed
if ! diff <(echo "$first_counts") <(demo_counts); then
  echo 'FAIL: reloading the fixtures changed row counts' >&2
  exit 1
fi
run_sql < "$db_dir/tests/demo_seed.sql"
run_sql -c "UPDATE app.coach_classes SET starts_at = starts_at - interval '30 days',
  ends_at = ends_at - interval '30 days' WHERE class_code LIKE 'demo-%';
  UPDATE app.seasons SET starts_on = starts_on - 30, ends_on = ends_on - 30 WHERE id::text LIKE '50000000-%';
  UPDATE app.weekly_pairings SET window_starts_at = window_starts_at - interval '30 days',
  window_ends_at = window_ends_at - interval '30 days' WHERE id::text LIKE '52000000-%';
  UPDATE app.gauntlet_posts SET starts_at = starts_at - interval '30 days',
  ends_at = ends_at - interval '30 days' WHERE id::text LIKE '54000000-%';"
load_demo_seed
run_sql < "$db_dir/tests/demo_seed.sql"
run_sql <<'SQL'
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM app.class_rosters r JOIN app.coach_classes c ON c.id = r.class_id
      WHERE c.id = '45000000-0000-4000-8000-000000000002' AND c.ends_at <= now()) THEN
    RAISE EXCEPTION 'Reseeding moved a past class booking';
  END IF;
END;
$$;
SQL
# Only one class has ended, and the next one sits on the date its replacement will use.
run_sql -c "
  UPDATE app.coach_classes SET starts_at = starts_at - interval '31 days',
  ends_at = ends_at - interval '31 days' WHERE class_code = 'demo-rally';
  UPDATE app.coach_classes SET starts_at = starts_at - interval '1 day',
  ends_at = ends_at - interval '1 day' WHERE class_code = 'demo-footwork';"
load_demo_seed
echo 'PASS: migration, seed, RLS, rollback and reapply'
