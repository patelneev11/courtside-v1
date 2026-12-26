# Reconcile the npm workspace lockfile

Use this checklist whenever a Foundation or later PR changes a root workspace
manifest. CI gates on `npm ci`; run this audit separately while the root
lockfile is being reconciled.

1. Update a clean integration branch from `main`. Use Node 24 and npm **10.8.3**:
   `nvm use 24`, then `npm -v`. If it differs, provision the pinned npm before continuing.
2. Run `node infra/release/reconcile-lockfile.mjs --check` from the repo root.
   Resolve duplicate names, stale workspace links and dependency spec drift.
   Use the repo's exact version pins where possible; the checker also accepts
   `*` and full `^`/`~` ranges over stable versions.
3. Review `node infra/release/reconcile-lockfile.mjs --plan`; it prints commands
   without changing files. Confirm ownership before removing any nested lockfile.
   With the current root `tests/*` workspace pattern, `tests/e2e/package-lock.json`
   is a stray lockfile under ADR 0003. Coordinate its removal with the
   lockfile owner and move E2E install instructions to the root. If E2E is
   instead made an explicitly standalone package, its lockfile is informational.
4. From the root, run `npm install --package-lock-only`, then `npm ci`.
   Review the lockfile diff for version 3, correct workspace links, and unexpected
   transitive changes.
   If npm 10.8.3 reports `Cannot read properties of null (reading 'edgesOut')`,
   stop before committing: the merged manifests and stale root lock currently
   reproduce this in npm's peer resolver. Have the lockfile owner resolve the
   workspace dependency graph first, then regenerate and verify with plain
   `npm ci` on a clean branch under 10.8.3. Do not accept a hand-edited lockfile
   or bypass peer validation to turn the gate green.
5. Re-run the audit and `npm run lint && npm run typecheck && npm run test && npm run build`.
   Commit the regenerated lockfile on a coordinated PR branch; do not push directly to `main`.

Use `--root <dir>` to inspect another checkout or `--json` for machine-readable
output. The audit is read-only and complements, but does not replace, `npm ci`.
