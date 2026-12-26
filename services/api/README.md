# Courtside standalone API

Run on Node.js 24. In `services/api`:

```sh
npm ci
npm run generate:client
npm run lint
npm run typecheck
npm test
npm run build
npm start
```

The test suite uses an in-memory store and starts a loopback HTTP server; it does
not need credentials or a database. For runtime, apply the PR #4 core migration
from `packages/db` and configure:

- `DATABASE_URL`: PostgreSQL login authorized to `SET ROLE courtside_auth` and
  `SET ROLE courtside_app`. Do not run the service as the schema owner or as a
  superuser. Keep this connection string on the server.
- `AUTH_URL`: public API origin (HTTPS outside local development).
- `AUTH_SECRET`: Auth.js secret supplied through the environment.
- `PORT`: listener port (defaults to 3001).

The API exposes `GET /api/v1/openapi.json`. Edit `openapi/openapi.json` alongside
the validated routes and regenerate `src/client/generated.ts`. The generated
client takes a base URL ending in `/api/v1` and has no server imports.

Password signup/signin use the Auth.js adapter's database session model. Auth.js's
built-in Credentials provider requires JWT sessions and is not mounted. The
session token is available for native clients as a Bearer token and is set as an
HttpOnly cookie for same-origin web clients. HTTPS enables the Secure flag.
Deploy behind an HTTPS ingress with rate limits on signup and signin.
