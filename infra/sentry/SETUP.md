# Sentry alert relay

`config.json` defines the three projects, error-count thresholds, and webhook route. Create the rules against their explicit environments and route them to the CEO relay. For issue alerts, send the environment as an event field or tag; if Sentry sends only a numeric project ID without a project API URL, configure the matching `SENTRY_PROJECT_ID_WEB`, `SENTRY_PROJECT_ID_API`, or `SENTRY_PROJECT_ID_MOBILE`. Configure a single project and environment on each error-count metric alert rule.

Run `infra/sentry/relay-ceo-ticket.mjs --listen 8080` behind a TLS reverse proxy forwarding `POST /webhooks/sentry` to the loopback listener. Preserve the request bytes and Sentry's `Sentry-Hook-Signature` header. Set `SENTRY_CLIENT_SECRET` via the secret manager; without it the server refuses to start. Use sandbox projects and synthetic alerts first.

Set `SENTRY_CEO_WEBHOOK_URL` to the CEO ticket consumer's HTTPS endpoint and, if required, `SENTRY_CEO_WEBHOOK_TOKEN` to its bearer credential. The relay forwards normalized JSON by POST and only acknowledges Sentry after the consumer returns 2xx. The consumer must upsert by `dedupeKey` (also sent as the `Idempotency-Key` header) so retries and repeated alerts do not create duplicate tickets. The relay returns 502 if delivery fails, allowing Sentry to retry. Metric tickets carry an `alertUrl` rather than an `issueUrl`. Do not include PII or secrets in Sentry issue titles or culprits.

For offline fixtures, run `infra/sentry/relay-ceo-ticket.mjs --dry-run --input event.json --format markdown`; format defaults to JSON, and omitting `--input` reads stdin. This never sends a ticket. If `SENTRY_CLIENT_SECRET` is set, even a dry run requires a valid `SENTRY_SIGNATURE` or `--signature`. A one-shot run without `--dry-run` requires a signed payload and the CEO endpoint and sends the ticket.

Resolved metric alerts do not create or update CEO tickets. The HTTP receiver acknowledges valid signed resolutions with 204; one-shot and dry-run commands report an ignored outcome instead of a ticket.
