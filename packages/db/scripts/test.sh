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
echo 'Loading pilot fixtures twice'
for pass in 1 2; do
  run_sql < "$db_dir/seeds/0001_pilot_city_seed.sql"
  run_sql < "$db_dir/seeds/0002_pilot_city_book_seed.sql"
done
echo 'Testing row-level security'
run_sql < "$db_dir/tests/rls.sql"
run_sql < "$db_dir/tests/rls_0002.sql"
echo 'Rolling back 0002_book_and_profile'
run_sql < "$db_dir/migrations/0002_book_and_profile.down.sql"
echo 'Rolling back 0001_core_schema'
run_sql < "$db_dir/migrations/0001_core_schema.down.sql"
echo 'Reapplying 0001_core_schema.up.sql'
run_sql < "$db_dir/migrations/0001_core_schema.up.sql"
echo 'Reapplying 0002_book_and_profile.up.sql'
run_sql < "$db_dir/migrations/0002_book_and_profile.up.sql"
echo 'PASS: migration, seed, RLS, rollback and reapply'
