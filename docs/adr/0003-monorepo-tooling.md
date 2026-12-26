# 0003 — Monorepo tooling

**Status:** Proposed

## Problem

Web, mobile and the worker must share TypeScript contracts and rules without creating several release pipelines for shared code.

## Options

- **npm workspaces plus package scripts:** one install, lockfile and familiar scripts.
- **pnpm plus Turborepo or Nx:** stronger tooling for larger dependency and build graphs, with setup and task configuration to maintain.
- **Separate repos:** independent access and releases, but versioned package publication for routine contract changes.

## Decision

Use npm workspaces and one root lockfile. Pin a supported Node LTS and npm major when bootstrapping; CI installs with `npm ci` and runs workspace lint, type checks, tests and relevant builds. Keep runtime-neutral TypeScript contracts, business rules and tokens in `packages/shared`. Keep provider SDKs, database access and secrets in server-only code. Use the [planned layout](../architecture.md) and keep web, native artifacts and worker independently deployable.

**Consequences:** No build orchestrator in Foundation. Revisit only if measured build time or task dependencies justify it.
