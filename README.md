# courtside-v1
Courtside v1: player and coach app built by the Courtside bot team.

## Run the local MVP

Prerequisites: Node 24, npm 10.8.3, and a running Docker Engine with Docker Compose v2.
From the repository root, install dependencies once with `npm ci`, then run:

```sh
npm run dev:mvp
```

This starts Postgres 16 on `127.0.0.1:5433`. A fresh volume runs migrations
0001–0005 and loads the pilot-city seeds in order before the API starts.
If the optional demo seed (0004) is present, the local loader opts in for
that seed's session only. The API uses separate local auth, app, and service
database logins. No provider
credentials are needed; use a new `example.test` account to sign up.

To start without sample data, run `npm run dev:mvp -- --no-sample-data` or
`MVP_NO_SAMPLE_DATA=1 npm run dev:mvp`. On a fresh volume this skips all SQL
seeds (including pilot-city fixtures) but still runs migrations and creates
runtime logins. It does not remove rows from an existing volume.

The launcher creates `.mvp-data/ai-coach-videos` by default. Set
`AI_COACH_VIDEO_STORAGE_DIR` to an absolute path to override it; the launcher
passes that path and the optional `AI_COACH_CV_WORKER_URL` to the API. The
current sandbox API still uses mock analysis and does not persist video bytes
or call a CV worker.

- Web: <http://localhost:3000>
- Expo web: <http://127.0.0.1:8081>
- API health: <http://127.0.0.1:3001/api/v1/health>

Use the exact URLs above: each browser app calls the API through its own
origin. Keep ports 3000, 3001, 5433, and 8081 free. This is a local browser
sandbox, not a native Expo, staging, or production setup.

The MVP entry flow is intended to start at the marketing page (`/`), then use
**Sign in** to enter the product on Web (`:3000`) or Expo web (`:8081`).
Until the marketing routes land, Web redirects `/` to `/sign-in` and Expo web
serves the mobile welcome/sign-in flow at `/`.

Ctrl+C stops the dev servers. Postgres data survives restarts; stop Postgres
with `docker compose -f compose.mvp.yml down`. To **delete all local MVP
database data** and apply the migration/seed files again on the next boot, run
`docker compose -f compose.mvp.yml down -v`.
