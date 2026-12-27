(
  set -eu
  export LC_ALL=C
  for seed in /mvp-seeds/*.sql; do
    echo "Loading ${seed##*/}"
    set -- -X -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB"
    if [ "${seed##*/}" = 0004_pilot_city_demo_seed.sql ]; then
      set -- "$@" -c "SET app.allow_demo_seed = 'true'"
    fi
    psql "$@" -f "$seed"
  done
)
