# Courtside web

Next.js app for players and coaches. It currently has `/sign-up` and `/sign-in`.

```sh
npm install                          # from the repo root
API_URL=http://localhost:3001 npm run dev --workspace @courtside/web
```

`/api/v1/*` is proxied to `API_URL` (read at build time for `next build`), so auth cookies stay same-origin.

## API contract used

`services/api` does not exist yet. `src/lib/auth.ts` is a stand-in for the generated client and expects:

| Request | Source | Response |
| --- | --- | --- |
| `GET /api/v1/auth/csrf` | Auth.js | `{ csrfToken }` |
| `POST /api/v1/auth/callback/credentials` (form: `csrfToken`, `email`, `password`, `callbackUrl`; header `X-Auth-Return-Redirect: 1`) | Auth.js | `{ url }`, with `?error=` on failure |
| `POST /api/v1/accounts` (JSON: `email`, `password`) | **Proposed**, not part of Auth.js | `201`, or `{ error: { code } }` with `email_taken`, `validation_error` or `rate_limited` |

The API must run Auth.js with `basePath: "/api/v1/auth"` and build its URLs from the web origin.
