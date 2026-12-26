# Reconcile the npm workspace lockfile

Use this checklist once PR #3 establishes the root workspace and as PRs #4–#18
land. This release PR does not regenerate or own the root lockfile.

1. Update a clean integration branch from `main`. Use Node 24 and npm **10.8.3**:
   `nvm use 24`, then `npm -v`. If it differs, provision the pinned npm before continuing.
2. Run `node infra/release/reconcile-lockfile.mjs --check` from the repo root.
   Resolve duplicate names and any local `@courtside/*` version disagreements.
   Use the repo's exact version pins where possible; the checker also accepts
   `*` and full `^`/`~` ranges over stable versions.
3. Review `node infra/release/reconcile-lockfile.mjs --plan`; it prints commands
   without changing files. Confirm ownership before removing any nested lockfile.
   For example, PR #12 introduces a standalone E2E lockfile: coordinate its
   move into the root workspace with the E2E owner before removing it.
4. From the root, run `npm install --package-lock-only`, then `npm ci`.
   Review the lockfile diff for version 3, correct workspace links, and unexpected
   transitive changes.
5. Re-run the audit and `npm run lint && npm run typecheck && npm run test && npm run build`.
   Commit the regenerated lockfile on a coordinated PR branch; do not push directly to `main`.

Use `--root <dir>` to inspect another checkout or `--json` for machine-readable
output. The audit is read-only and complements, but does not replace, `npm ci`.
