#!/usr/bin/env node
import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const config = JSON.parse(readFileSync(new URL('./config.json', import.meta.url), 'utf8'));
const clean = (value, limit) => typeof value === 'string'
  ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, limit)
  : '';
const isSentryUrl = (url) => url.protocol === 'https:' && /^(?:[a-z0-9-]+\.)*sentry\.io$/.test(url.hostname) &&
  !url.username && !url.password && !url.port;

function eventProject(event, env) {
  const value = event.project;
  if (typeof value === 'string' && config.projects.some(({ slug }) => slug === value)) return value;
  if (!((Number.isSafeInteger(value) && value > 0) || (typeof value === 'string' && /^[1-9][0-9]*$/.test(value)))) return;
  const matches = config.projects.filter(({ idEnv }) => env[idEnv] === String(value));
  if (matches.length === 1) return matches[0].slug;
  if (matches.length > 1 || typeof event.url !== 'string' || !URL.canParse(event.url)) return;
  const url = new URL(event.url);
  if (isSentryUrl(url)) return url.pathname.match(/^\/api\/0\/projects\/[a-z0-9-]+\/([a-z0-9-]+)\/events\/[a-f0-9]{32}\/?$/i)?.[1];
}

export function verifySignature(rawBody, signature, secret) {
  if (typeof secret !== 'string' || !secret ||
      typeof signature !== 'string' || !/^[a-fA-F0-9]{64}$/.test(signature)) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}

export function normalizeSentryEvent(payload, env = process.env) {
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
  const environmentTag = Array.isArray(event.tags) ? event.tags.find((tag) => Array.isArray(tag) && tag[0] === 'environment')?.[1] : undefined;
  const environment = clean(isMetricAlert ? rule?.environment ?? metricAlert.environment ?? payload.environment
    : event.environment ?? environmentTag ?? issue.environment ?? payload.environment, 32);
  const project = clean(data?.project?.slug ?? (isMetricAlert ? metricProject
    : event.projectSlug ?? event.project_slug ?? issue.project?.slug ?? eventProject(event, env)) ?? payload.project?.slug ?? payload.project, 64);
  if (!config.environments.includes(environment) || !config.projects.some(({ slug }) => slug === project)) {
    throw new Error('Unrecognized Sentry project or environment.');
  }

  const linkError = `Expected an HTTPS Sentry ${isMetricAlert ? 'alert' : 'issue'} link.`;
  let url;
  try {
    url = new URL(isMetricAlert ? data.web_url ?? metricAlert.web_url
      : issue.web_url ?? issue.permalink ?? event.web_url ?? issue.url ?? payload.issueUrl);
  } catch {
    throw new Error(linkError);
  }
  const match = url.pathname.match(isMetricAlert
    ? /^\/(?:organizations\/([a-z0-9-]+)\/)?alerts\/([1-9][0-9]*)\/?$/
    : /^\/(?:organizations\/([a-z0-9-]+)\/)?issues\/([1-9][0-9]*)(?:\/events\/[a-f0-9]{32})?\/?$/i);
  if (!isSentryUrl(url) || !match) {
    throw new Error(linkError);
  }
  url.search = '';
  url.hash = '';
  const [, organization, id] = match;

  if (isMetricAlert && payload.action === 'resolved') {
    return { ignored: true, reason: 'metric_alert_resolved' };
  }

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
  if (event.ignored) return event;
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

function ticketFrom(raw, signature, secret, dryRun = false, env = process.env) {
  if ((!dryRun || secret) && !verifySignature(raw, signature, secret)) return;
  return buildCeoBugTicket(normalizeSentryEvent(JSON.parse(raw), env));
}

function createDelivery(env) {
  const configuredUrl = env[config.relay.destinationUrlEnv];
  const url = configuredUrl && new URL(configuredUrl);
  const loopback = url?.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!url || (!loopback && url.protocol !== 'https:') || url.username || url.password || url.hash) {
    throw new Error('Configure an HTTPS CEO ticket endpoint, or use loopback HTTP for testing.');
  }
  const token = env[config.relay.destinationTokenEnv];
  return async (ticket) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': ticket.dedupeKey,
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify(ticket),
      signal: AbortSignal.timeout(5000),
      redirect: 'error'
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error('CEO ticket endpoint rejected the request.');
  };
}

export function createWebhookServer(env = process.env) {
  const secret = env.SENTRY_CLIENT_SECRET;
  if (typeof secret !== 'string' || !secret.trim()) throw new Error('SENTRY_CLIENT_SECRET is required.');
  const deliver = createDelivery(env);
  return createServer({ requestTimeout: 15000 }, async (request, response) => {
    if (request.url !== config.relay.path) return response.writeHead(404).end();
    if (request.method !== 'POST') return response.writeHead(405, { Allow: 'POST' }).end();
    const signature = request.headers['sentry-hook-signature'];
    if (typeof signature !== 'string' || !/^[a-fA-F0-9]{64}$/.test(signature)) return response.writeHead(401).end();

    let ticket;
    try {
      let size = 0;
      const chunks = [];
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > 1024 * 1024) return response.writeHead(413, { Connection: 'close' }).end();
        chunks.push(chunk);
      }
      ticket = ticketFrom(Buffer.concat(chunks), signature, secret, false, env);
    } catch {
      return response.writeHead(400).end();
    }
    if (!ticket) return response.writeHead(401).end();
    if (ticket.ignored) return response.writeHead(204).end();
    try {
      await deliver(ticket);
      response.writeHead(204).end();
    } catch {
      response.writeHead(502).end();
    }
  });
}

async function main() {
  try {
    const { values } = parseArgs({ options: {
      input: { type: 'string' },
      signature: { type: 'string' },
      format: { type: 'string', default: 'json' },
      'dry-run': { type: 'boolean' },
      listen: { type: 'string' }
    } });
    if (!['json', 'markdown'].includes(values.format)) throw new Error('Invalid format.');
    if (values.listen !== undefined) {
      if (values.input !== undefined || values.signature !== undefined || values['dry-run'] ||
          !/^[1-9][0-9]{0,4}$/.test(values.listen) || Number(values.listen) > 65535) throw new Error('Invalid server arguments.');
      createWebhookServer().once('error', () => {
        console.error('Sentry relay could not listen on the configured port.');
        process.exitCode = 1;
      }).listen(Number(values.listen), '127.0.0.1');
      return;
    }
    const secret = process.env.SENTRY_CLIENT_SECRET;
    if (!values['dry-run'] && !secret?.trim()) {
      console.error('SENTRY_CLIENT_SECRET is required unless --dry-run is set.');
      process.exitCode = 1;
      return;
    }
    const raw = readFileSync(values.input ?? 0);
    const ticket = ticketFrom(raw, values.signature ?? process.env.SENTRY_SIGNATURE, secret, values['dry-run']);
    if (!ticket) {
      console.error('Sentry relay rejected an invalid or missing signature.');
      process.exitCode = 1;
      return;
    }
    if (ticket.ignored) {
      console.log(JSON.stringify(ticket));
    } else if (values['dry-run']) {
      console.log(values.format === 'json' ? JSON.stringify(ticket, null, 2) : renderMarkdown(ticket));
    } else {
      await createDelivery(process.env)(ticket);
      console.log('Sentry ticket delivered.');
    }
  } catch {
    console.error('Sentry relay could not start, validate the alert, or deliver the ticket. Check arguments and configuration.');
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
