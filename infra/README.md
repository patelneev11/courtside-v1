# Environments and releases

| Environment | Configuration | Deployment |
| --- | --- | --- |
| Local | Copy [the local template](env/local.env.example) to an ignored `.env.local` for the service you are running. Use a local database, seed data and fake or sandbox providers. | Run the relevant workspace scripts locally; never use live keys or data. |
| Staging | Use [the staging template](env/staging.env.example) as the inventory for a separate AWS environment, Supabase project and Sentry environment. Use synthetic data and fake or sandbox providers only. | Auto-deploy from approved merges to `main` once staging is provisioned, then run smoke tests. Foundation's exit check is signup on web and mobile in staging. |
| Production | Use [the production template](env/production.env.example) as an inventory only. Isolate live services, data and secrets from staging and local. | No deployment, live keys, production migrations, or app-store submissions without explicit founder approval through the CEO. |

The templates contain no credentials. Keep local values in ignored files, hosted runtime secrets in AWS Secrets Manager, and GitHub Actions deployment access scoped to its environment via AWS OIDC. Do not copy Supabase admin or server-only provider credentials into client configs or workflow logs. Use environment-specific Sentry configuration for the web, mobile and API. Track AWS and AI spend weekly and route new Sentry error spikes to the CEO.

## Founder access still needed for Foundation staging

- **GitHub:** Repository admin approval to create the `staging` GitHub Environment, restrict deployments to `main`, and require green PR checks before merging.
- **AWS:** A staging account or isolated staging boundary, approved region and budget, and permission to set up runtime resources, Secrets Manager and a least-privilege deployment role trusted only by this repo's GitHub `staging` Environment through OIDC.
- **Supabase:** Admin access to a dedicated staging project (or org permission to create it) for Auth/database configuration and migration checks against staging.
- **Sentry:** Org access to create or configure the web, API and mobile projects with a `staging` environment and route alerts.

No live provider credentials are needed. The remaining provider variables are inventories for later integrations; use fakes until an integration needs a sandbox. Give access through provider roles and store credentials in the appropriate secret store, not in the PR.

## Release and rollback

1. Require green CI and PASS from QA and the Architect (plus Security & Privacy when required) before merging. Workspace `test` scripts own their test suites. Until Database and staging are ready, CI only checks that migration files are nonempty; it does not execute SQL. Replace that check with a Supabase migration dry run when the staging connection and migration workflow are ready.
2. Once provisioned, deploy web, API and worker separately after a qualifying merge and run staging smoke tests; build native artifacts separately. This bootstrap adds PR CI and templates, not cloud provisioning or deploy workflows.
3. Before production, prepare release notes, the migration plan, the rollback plan and a feature-flag list; stop for founder approval. Make production changes only through versioned infrastructure and release workflows.
4. If production breaks, roll back first and investigate after. Redeploy the last known-good artifacts and follow the approved plan for feature flags and database changes; do not manually edit production or assume a migration can be reversed.
