# Sentry alert relay

`config.json` is the setup checklist for the three projects: create each error-count threshold against its environment and route it to the CEO relay. Use sandbox projects and synthetic alerts first. The integration must preserve the original request bytes and pass the Sentry signature header as `SENTRY_SIGNATURE` (or `--signature`) when `SENTRY_CLIENT_SECRET` is supplied by the secret manager. Leave signing disabled only for offline fixture runs.

`infra/sentry/relay-ceo-ticket.mjs --dry-run --input event.json --format markdown`

Pass `--format json` (the default) to consume the structured ticket, or omit `--input` to read stdin. A ticket is a handoff artifact, not a network write: the relay does not create a Sentry or CEO tracking-system record. Upsert using `dedupeKey` to avoid duplicates when Sentry redelivers or repeats an issue or metric alert. Configure a single project and environment on each error-count metric alert rule. Metric tickets carry an `alertUrl` rather than an `issueUrl`. Reported error count is the upstream count, not a counter maintained by the relay. Do not include PII or secret values in Sentry issue titles or culprits.
