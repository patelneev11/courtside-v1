# Courtside v1 architecture

This is the proposed Foundation layout, not a claim that these packages are already built. The [product spec](https://github.com/patelneev11/courtside/blob/main/docs/courtside-spec.pdf) defines product scope; the [Foundation ADRs](adr/README.md) record implementation choices and approval gates. The previous Courtside repository is reference only.

## Repository layout

```text
apps/
  web/                      Next.js website, Coach Portal, player web app, Node.js API
    src/app/api/v1/         Public REST contracts for web and native clients
    src/app/api/webhooks/   Authenticated provider callbacks
  mobile/                   Expo player app for iOS and Android
    modules/                Native phone-camera and line-calling module
    watch/                  Swift watchOS companion target
  worker/                   Node.js AI Coach jobs and outbox publishing
packages/
  shared/                   Runtime-neutral contracts, schemas, rules and design tokens
  server/                   Server-side services, club/payment adapters and database access
    migrations/             Versioned PostgreSQL schema changes
docs/
  adr/                      Architecture decision records
  spec/                     Product specification material
```

## Runtime boundaries

- **Web and mobile → Node.js:** Next.js serves the website and REST API. Web Server Actions and native REST routes call the same server services. Auth.js backs identity; the server enforces ownership, roles, booking rules and tier entitlements.
- **Server → PostgreSQL and providers:** Supabase-hosted PostgreSQL owns application records and provider references. Provider SDKs, credentials and adapters are server-only. Stripe and store billing events feed entitlement reconciliation; club and Stripe outcomes feed the booking state machine.
- **AI Coach → SQS → worker:** API admission records quota, budget and an outbox entry. The worker processes bounded LangChain/Anthropic jobs and stores results; clients fetch authorized status. Phone-to-Watch live line calling does not use this path.
- **Deployment:** AWS hosts the web/API and worker; Sentry tracks errors. Native builds ship separately and use versioned API contracts. Shared code has no provider SDKs, Node, DOM or React dependencies.

## Build order and gates

1. **Foundation:** settle these ADRs, scaffold the workspaces and test boundaries with fixtures and sandbox credentials. No live spend or partner traffic is implied by this docs PR.
2. **Thin Coach Portal:** deliver profiles, schedule/class management and the Stripe Connect Payment Hub first, so the player launch has bookable supply.
3. **Player app:** deliver the agreed player scope across the web and phone clients. Enable partner booking and tier purchases only after their gates are cleared. Validate on-device line calling and Apple Watch delivery separately from asynchronous AI Coach work.
4. **Full coach tools:** follow the player launch with the remaining coach workflows, including tutorials, video feedback and broadcasts.

Before production, the founder approves launch scope and any deviations from the spec, the billing catalog and live rails, club agreements and access, AI spend and entitlement limits, and ladder/UTR scope. The gated ADRs identify what can proceed without those approvals.
