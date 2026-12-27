# courtside-v1
Courtside v1: player and coach app built by the Courtside bot team.

## Run the local MVP

Prerequisites: Node 24, npm 10.8.3, and a running Docker Engine with Docker Compose v2.
From the repository root, install dependencies once with `npm ci`, then run:

```sh
npm run dev:mvp
```

This starts Postgres 16 on `127.0.0.1:5433`. A fresh volume runs migrations
0001–0005 and loads all three pilot-city seeds before the API starts. The API
uses separate local auth, app, and service database logins. No provider
credentials are needed; use a new `example.test` account to sign up.

- Web: <http://localhost:3000>
- Expo web: <http://127.0.0.1:8081>
- API health: <http://127.0.0.1:3001/api/v1/health>

Use the exact URLs above: each browser app calls the API through its own
origin. Keep ports 3000, 3001, 5433, and 8081 free. This is a local browser
sandbox, not a native Expo, staging, or production setup.

Ctrl+C stops the dev servers. Postgres data survives restarts; stop Postgres
with `docker compose -f compose.mvp.yml down`. To **delete all local MVP
database data** and apply the migration/seed files again on the next boot, run
`docker compose -f compose.mvp.yml down -v`.
