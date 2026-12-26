#!/usr/bin/env node
import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const config = JSON.parse(readFileSync(new URL('./config.json', import.meta.url), 'utf8'));
const clean = (value, limit) => typeof value === 'string'
  ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, limit)
  : '';

export function verifySignature(rawBody, signature, secret) {
  if (typeof secret !== 'string' || !secret ||
      typeof signature !== 'string' || !/^[a-fA-F0-9]{64}$/.test(signature)) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}

export function normalizeSentryEvent(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Expected a Sentry alert object.');
  const { data = {} } = payload;
  const event = data?.event ?? payload.event ?? payload;
  const issue = data?.issue ?? payload.issue ?? {};
  const isMetricAlert = Object.hasOwn(data ?? {}, 'metric_alert');
  const metricAlert = data?.metric_alert;
  if (isMetricAlert && (!metricAlert || typeof metricAlert !== 'object' || Array.isArray(metricAlert))) {
    throw new Error('Expected a Sentry metric alert object.');
  }
  const rule = metricAlert?.alert_rule;
  const metricProjects = metricAlert?.projects ?? rule?.projects;
  const metricProject = Array.isArray(metricProjects) && metricProjects.length === 1 ? metricProjects[0] : undefined;
  const environment = clean(isMetricAlert ? rule?.environment ?? metricAlert.environment ?? payload.environment
    : event.environment ?? issue.environment ?? payload.environment, 32);
  const project = clean(data?.project?.slug ?? (isMetricAlert ? metricProject
    : event.projectSlug ?? event.project_slug ?? issue.project?.slug) ?? payload.project?.slug ?? payload.project, 64);
  if (!config.environments.includes(environment) || !config.projects.some(({ slug }) => slug === project)) {
    throw new Error('Unrecognized Sentry project or environment.');
  }

  const linkError = `Expected an HTTPS Sentry ${isMetricAlert ? 'alert' : 'issue'} link.`;
  let url;
  try {
    url = new URL(isMetricAlert ? data.web_url ?? metricAlert.web_url
      : issue.web_url ?? issue.permalink ?? issue.url ?? event.web_url ?? payload.issueUrl);
  } catch {
    throw new Error(linkError);
  }
  const match = url.pathname.match(isMetricAlert
    ? /^\/(?:organizations\/([a-z0-9-]+)\/)?alerts\/([1-9][0-9]*)\/?$/
    : /^\/(?:organizations\/([a-z0-9-]+)\/)?issues\/([1-9][0-9]*)\/?$/);
  if (url.protocol !== 'https:' || !/^(?:[a-z0-9-]+\.)*sentry\.io$/.test(url.hostname) ||
      url.username || url.password || url.port || !match) {
    throw new Error(linkError);
  }
  url.search = '';
  url.hash = '';
  const [, organization, id] = match;

  const descriptionCount = isMetricAlert && typeof data.description_text === 'string'
    ? data.description_text.match(/^\s*(\d{1,3}(?:,\d{3})+|\d+)\s+(?:events?|errors?)\b/i)?.[1]?.replaceAll(',', '')
    : undefined;
  const rawCount = data?.errorCount ?? payload.errorCount ?? (isMetricAlert
    ? data.metric_value ?? metricAlert.metric_value ?? descriptionCount
    : issue.count ?? event.count ?? 1);
  const errorCount = typeof rawCount === 'string' && /^\d+$/.test(rawCount) ? Number(rawCount) : rawCount;
  if (!Number.isSafeInteger(errorCount) || errorCount < 1) throw new Error('Invalid Sentry error count.');
  const title = clean(isMetricAlert ? data.description_title ?? rule?.name ?? metricAlert.title
    : issue.title ?? event.title ?? payload.title, 160);
  if (!title) throw new Error('Missing Sentry alert title.');
  const culprit = clean(isMetricAlert ? metricAlert.culprit : event.culprit ?? issue.culprit ?? payload.culprit, 200) || 'Not provided';
  const reference = isMetricAlert
    ? { alertId: id, alertUrl: url.href, alertScope: organization ?? url.hostname }
    : { issueId: id, issueUrl: url.href };
  return { environment, project, ...reference, errorCount, title, culprit };
}

export function buildCeoBugTicket(event) {
  const matched = config.alerts.filter((rule) => rule.environment === event.environment && event.errorCount >= rule.threshold);
  const severity = matched.sort((a, b) => b.threshold - a.threshold)[0]?.severity ?? 'P2';
  return {
    title: `[${event.environment}] ${event.project}: ${event.title}`,
    severity,
    environment: event.environment,
    project: event.project,
    errorCount: event.errorCount,
    culprit: event.culprit,
    ...(event.alertId ? { alertUrl: event.alertUrl } : { issueUrl: event.issueUrl }),
    dedupeKey: event.alertId
      ? [event.environment, event.project, 'metric-alert', event.alertScope, event.alertId].join(':')
      : config.relay.dedupeBy.map((field) => event[field]).join(':'),
    from: config.relay.from,
    to: config.relay.to,
    phase: config.relay.phase,
    recommendedAction: event.environment === 'production'
      ? 'Triage impact and the last deploy; contact the founder if a production rollback is needed.'
      : 'Use sandbox data to investigate and assign to the owning team.'
  };
}

export function renderMarkdown(ticket) {
  const inline = (value) => String(value).replace(/[\\`*_{}\[\]()<>|~!&]/g, '\\$&');
  return `# NEXUS Handoff Document

## Metadata
| Field | Value |
| --- | --- |
| From | ${ticket.from} |
| To | ${ticket.to} |
| Phase | ${ticket.phase} |
| Priority | ${ticket.severity} |
| Task Reference | ${ticket.dedupeKey} |

## Context
- Title: ${inline(ticket.title)}
- Project: ${ticket.project}
- Environment: ${ticket.environment}
- Reported error count: ${ticket.errorCount}
- Culprit: ${inline(ticket.culprit)}
- Sentry ${ticket.alertUrl ? 'alert' : 'issue'}: <${ticket.alertUrl ?? ticket.issueUrl}>

## Deliverable Request
${ticket.recommendedAction}`;
}

function main() {
  try {
    const { values } = parseArgs({ options: {
      input: { type: 'string' },
      signature: { type: 'string' },
      format: { type: 'string', default: 'json' },
      'dry-run': { type: 'boolean', default: true }
    } });
    if (!['json', 'markdown'].includes(values.format)) throw new Error('Invalid format.');
    const raw = readFileSync(values.input ?? 0);
    if (process.env.SENTRY_CLIENT_SECRET &&
        !verifySignature(raw, values.signature ?? process.env.SENTRY_SIGNATURE, process.env.SENTRY_CLIENT_SECRET)) {
      console.error('Sentry relay rejected an invalid or missing signature.');
      process.exitCode = 1;
      return;
    }
    const ticket = buildCeoBugTicket(normalizeSentryEvent(JSON.parse(raw)));
    console.log(values.format === 'json' ? JSON.stringify(ticket, null, 2) : renderMarkdown(ticket));
  } catch {
    console.error('Sentry relay could not read or validate the alert or arguments.');
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
