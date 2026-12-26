# Courtside v1 architecture

This is the proposed Foundation layout from the [Courtside bot operating manual](https://app.devin.ai/attachments/77f388ae-0edf-478d-93b7-316c56e758d5/courtside-bot-operating-manual.txt), not a claim that the packages already exist. Read the [product spec](https://github.com/patelneev11/courtside/blob/main/docs/courtside-spec.pdf) alongside the manual's v1 scope and Spec risks. The [Foundation ADRs](adr/README.md) record implementation choices and approval gates. The previous codebase is reference only.

## Repository layout

| Path | Responsibility | Owner |
| --- | --- | --- |
| `apps/web` | Next.js player and coach apps; public coach, club and league pages | Web |
| `apps/mobile` | Expo iOS/Android apps; Apple Watch and Wear OS session recording as scoped | Mobile |
| `packages/ui` | Design tokens, shared components, icons and silhouettes | UI/UX |
| `services/api` | Standalone Node.js API; accounts, Auth.js, bookings, tiers, notifications, API schemas and generated client | Backend |
| `packages/ai-coach` | Clip/pose analysis, playstyle, drills, workout logs, gear matching, chat and worker entry point | AI |
| `packages/competition` | Leagues, divisions, weekly pairings, standings, playoffs, Gauntlet, partner matching, rating and Honor Score | Competition |
| `packages/activity` | Session logging, feed, kudos, follows, challenges, court leaderboards and Season Wrapped | Activity & Social |
| `packages/db` | Supabase PostgreSQL schema, migrations, row-level security policies and seeds | Database |
| `packages/integrations` | Adapters for Stripe/Connect, Twilio, OneSignal, Resend, Google Maps, Apple Health, Health Connect, Cloudflare Stream and club systems | Integrations |
| `infra/`, `.github/workflows/` | AWS infrastructure, CI/CD and environments | Release |
| `tests/e2e`, `tests/competition`, `tests/ai-coach-evals` | Main user journeys, season simulations and AI evals | QA, with AI for evals |
| `docs/` | Spec, architecture, ADRs and runbooks | Architect |

## Runtime boundaries

- **Web and mobile → API:** Both clients use the generated client for the versioned REST API. Identity, roles, ownership, booking rules and entitlements are enforced in `services/api`.
- **API → domain packages and providers:** Domain rules live in the owning package. PostgreSQL owns records; provider calls go through adapters, with privileged credentials kept server-side. Billing events update entitlements; integrated club and Stripe outcomes update booking state.
- **API → SQS → AI Coach worker:** The API records quota, budget and an outbox entry. The worker runs bounded LangChain/Anthropic jobs and persists authorized results, including clip HUD data. AWS hosts web, API and worker as separate deployables; Sentry tracks errors.
- **Activity:** Courtside owns v1 logging, feeds, challenges and leaderboards; no Strava dependency. Apple Health and Health Connect supply consented health/workout data. Live line calling and sleep tracking are deferred to v2.

## Build order and gates

Build the money path first: a player books and pays at a partner club.

| Phase | Work and exit check |
| --- | --- |
| 1. Foundation | ADRs; CI and environments; core schema with RLS; design tokens and components; Auth.js. Exit: signup works on web and mobile in staging. |
| 2. Book and Profile | Courts, coaches, classes, Stripe payments and fees, confirmations and player profile. Exit: QA booking journey passes and Security & Privacy approves payments. |
| 3. Compete | Flex leagues, Gauntlet, partner matching, Courtside rating, Honor Score and playoffs. Exit: season simulation passes and Security & Privacy approves matching and trust and safety. |
| 4. Challenge | Logging, feed, kudos, challenges and court leaderboards. Exit: logging journey passes and privacy settings are approved. |
| 5. Coaches app | Bio, classes and rosters, Connect payouts, chat, broadcasts and coach tiers. Exit: a coach creates a class, gets booked and gets paid out in sandbox. |
| 6. AI Coach and Analytics | Clip upload and HUD analysis, playstyle, drills, workout logs, gear matching and Season Wrapped. Exit: AI Coach evals pass within the cost cap. |
| 7. Hardening and pilot | Load tests, security pass, store submissions, pilot-club onboarding and the first pilot-city league season. Exit: the manual's v1 definition of done is met and the founder approves release. |
| 8. V2 | Live line calling, sleep tracking, wearables beyond Apple Health and Health Connect, SMS/MMS coaching, calendar sync, weather/court-surface alerts and official WTN/UTR sync only after a signed partnership. |

The founder approves production deployment and migrations, App Store and Google Play submissions, live keys, club and partner agreements/API access, privacy policy/terms/consent wording, pricing/fees/tiers, v1 scope changes and monthly ACU/cloud budget. Keep Foundation work in sandbox.
