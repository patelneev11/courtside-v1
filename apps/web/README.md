# Courtside web

Next.js app for players and coaches. It has `/sign-up`, `/sign-in` and a signed-in placeholder at `/home`.

```sh
npm install                                  # from the repo root
npm run build --workspace @courtside/ui      # @courtside/ui is consumed from its build output
API_URL=http://localhost:3001 npm run dev --workspace @courtside/web
```

`/api/v1/*` is proxied to `API_URL` (read at build time for `next build`), so auth cookies stay same-origin.

## API contract used

`services/api` does not exist yet. `src/lib/auth.ts` is a stand-in for the generated client and follows the OpenAPI contract proposed in [PR #11](https://github.com/patelneev11/courtside-v1/pull/11):

| Request | Success | Error codes |
| --- | --- | --- |
| `POST /api/v1/auth/signup` `{ name, email, password, role, dateOfBirth }` | `201`, no session | `VALIDATION_ERROR`, `AGE_INELIGIBLE`, `ROLE_INELIGIBLE`, `EMAIL_IN_USE`, `RATE_LIMITED` |
| `GET /api/v1/auth/csrf` | `{ csrfToken }` and its cookie | `RATE_LIMITED` |
| `POST /api/v1/auth/login` `{ email, password, transport: "cookie" }` with `X-CSRF-Token` | `200` and a session cookie | `VALIDATION_ERROR`, `INVALID_CREDENTIALS`, `CSRF_INVALID`, `RATE_LIMITED` |
| `GET /api/v1/auth/session` | `200` | `UNAUTHENTICATED` |

Errors are `{ error: { code, message, details, requestId } }`; the app branches on `code` only.

The server renders light mode; dark mode applies on hydration because `@courtside/ui` sets colors in JavaScript.
