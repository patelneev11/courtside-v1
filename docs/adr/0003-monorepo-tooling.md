# 0003 — Monorepo tooling

**Status:** Proposed

## Problem

Web, mobile and the worker must share TypeScript contracts and rules without creating several release pipelines for shared code.

## Options

- **npm workspaces plus package scripts:** one install, lockfile and familiar scripts.
- **pnpm plus Turborepo or Nx:** stronger tooling for larger dependency and build graphs, with setup and task configuration to maintain.
- **Separate repos:** independent access and releases, but versioned package publication for routine contract changes.

## Decision

Use npm workspaces and one root lockfile. Pin a supported Node LTS and npm major at bootstrap; CI runs `npm ci`, lint, type checks, tests and relevant builds. Follow the [planned layout](../architecture.md): contracts and generated client in `services/api`, design assets in `packages/ui`, and AI Coach, competition and activity logic in their named packages. Keep schema and migrations in `packages/db` and provider adapters in `packages/integrations`. Clients import the generated client and UI exports, not server-only code. Deploy web, API, native artifacts and worker separately.

**Consequences:** No build orchestrator in Foundation. Revisit only if measured build time or task dependencies justify it.
