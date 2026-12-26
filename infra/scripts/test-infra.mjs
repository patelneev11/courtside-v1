import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCeoBugTicket, normalizeSentryEvent, renderMarkdown as renderTicket, verifySignature } from '../sentry/relay-ceo-ticket.mjs';
import { buildRollbackPlan, executeRollback, TRUSTED_ENV_IDENTITIES } from '../rollback/rollback.mjs';
import { parseEnvFile, REQUIRED_KEYS, validateEnv } from '../spend/validate-env.mjs';
import { budgetStatus, buildSpendReport, renderMarkdown as renderSpend } from '../spend/weekly-spend-tracker.mjs';

const infra = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, infra), 'utf8');
const json = (path) => JSON.parse(read(path));
const cli = (path, args = [], options = {}) => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL(path, infra)), ...args], {
    encoding: 'utf8', env: { ...process.env, SENTRY_CLIENT_SECRET: '', ALLOW_PROD_ROLLBACK: '', ...options.env }, input: options.input
  });
  assert.ifError(result.error);
  return result;
};

test('Terraform specifies separate encrypted remote backends', () => {
  assert.match(read('aws/versions.tf'), /backend "s3"\s*\{\s*\}/);
  const bucketNames = ['staging', 'production'].map((env) => {
    const backend = read(`aws/backend/${env}.hcl`);
    for (const key of ['bucket', 'key', 'region', 'dynamodb_table']) {
      assert.match(backend, new RegExp(`^${key}\\s*=\\s*"[^"]+"$`, 'm'));
    }
    assert.match(backend, /^encrypt\s*=\s*true$/m);
    return backend.match(/^bucket\s*=\s*"([^"]+)"/m)[1];
  });
  assert.notEqual(...bucketNames);
  assert.match(read('aws/versions.tf'), /condition\s*=\s*var.environment == "staging"/);
});

test('Terraform plugs the HTTPS edge into ECS web/API and protects queue, storage and deployment trust', () => {
  const edge = read('aws/edge.tf');
  assert.match(edge, /resource "aws_lb" "app"/);
  assert.match(edge, /aws_lb_target_group.http\["web"\].arn/);
  assert.match(edge, /aws_lb_target_group.http\["api"\].arn/);
  assert.match(edge, /"\/api\/\*"/);
  assert.match(edge, /resource "aws_cloudfront_distribution" "app"/);
  assert.match(edge, /viewer_protocol_policy\s*=\s*"redirect-to-https"/);
  assert.match(edge, /origin_protocol_policy\s*=\s*"https-only"/);
  assert.match(edge, /web_acl_id\s*=\s*aws_wafv2_web_acl.cloudfront.arn/);
  assert.match(edge, /aws_wafv2_web_acl_association/);
  assert.match(edge, /AWSManagedRulesCommonRuleSet/);
  assert.match(edge, /rate_based_statement/);
  assert.match(edge, /edge_rate_limit\s*=\s*2000/);
  for (const [acl, name] of [['cloudfront', 'viewer'], ['alb', 'origin']]) {
    const block = edge.match(new RegExp(`^resource "aws_wafv2_web_acl" "${acl}" \\{([\\s\\S]*?)^\\}`, 'm'))?.[1];
    assert.ok(block);
    assert.match(block, new RegExp(`"${name}-rate-limit"\\s+priority\\s*=\\s*10\\s+action\\s*\\{\\s*block`));
    assert.match(block, /rate_based_statement\s*\{\s*aggregate_key_type\s*=\s*"IP"\s+limit\s*=\s*local.edge_rate_limit/);
  }

  const compute = read('aws/compute.tf');
  for (const pattern of [/web\s*=\s*3000/, /api\s*=\s*3001/, /ai-coach-worker\s*=/, /"FARGATE"/, /skip_destroy\s*=\s*true/, /valueFrom\s*=\s*"\$\{aws_secretsmanager_secret/]) {
    assert.match(compute, pattern);
  }
  const storage = read('aws/messaging_storage.tf');
  assert.match(storage, /visibility_timeout_seconds\s*=\s*var.ai_coach_clip_timeout_seconds/);
  assert.match(read('aws/variables.tf'), /variable "ai_coach_clip_timeout_seconds"\s*\{[^}]*default\s*=\s*90/);
  assert.match(storage, /deadLetterTargetArn\s*=\s*aws_sqs_queue.ai_coach_dlq.arn/);
  assert.match(storage, /resource "aws_sqs_queue" "ai_coach_dlq"/);
  assert.match(storage, /resource "aws_s3_bucket_public_access_block" "uploads"/);
  for (const setting of ['block_public_acls', 'block_public_policy', 'ignore_public_acls', 'restrict_public_buckets']) {
    assert.match(storage, new RegExp(`${setting}\\s*=\\s*true`));
  }
  assert.match(storage, /sse_algorithm\s*=\s*"AES256"/);
  assert.match(storage, /repo:patelneev11\/courtside-v1:environment:staging/);
  for (const file of readdirSync(new URL('aws/', infra)).filter((name) => name.endsWith('.tf'))) {
    assert.doesNotMatch(read(`aws/${file}`), /aws_secretsmanager_secret_version|secret_string\s*=|\b(?:AKIA[A-Z0-9]{16}|sk_live_[A-Za-z0-9]+|sk-ant-[A-Za-z0-9]+)\b/);
  }
});

const alert = {
  data: {
    project: { slug: 'courtside-api' },
    event: { environment: 'production', title: 'Repeated timeout', culprit: 'bookings.create\nhandler' },
    issue: { web_url: 'https://sentry.io/organizations/courtside/issues/4242/?ref=relay', count: '50' }
  }
};
const rawAlert = JSON.stringify(alert);
const fakeKey = 'test-only-hmac-key';
const signature = createHmac('sha256', fakeKey).update(rawAlert).digest('hex');

test('Sentry configuration sets projects, environments and alert thresholds', () => {
  const config = json('sentry/config.json');
  assert.deepEqual(config.projects.map(({ slug }) => slug), ['courtside-web', 'courtside-api', 'courtside-mobile']);
  assert.deepEqual(config.environments, ['staging', 'production']);
  assert.ok(config.alerts.every(({ threshold, windowMinutes, metric }) => threshold > 0 && windowMinutes > 0 && metric === 'error_count'));
  assert.equal(config.relay.to, 'CEO');
});

test('Sentry HMAC checks exact payload bytes and rejects malformed or missing signatures', () => {
  assert.equal(verifySignature(Buffer.from(rawAlert), signature, fakeKey), true);
  assert.equal(verifySignature(rawAlert + ' ', signature, fakeKey), false);
  assert.equal(verifySignature(rawAlert, signature.slice(1), fakeKey), false);
  assert.equal(verifySignature(rawAlert, undefined, fakeKey), false);
});

test('Sentry normalizes issue metadata and supplies a stable CEO ticket deduplication key', () => {
  const event = normalizeSentryEvent(alert);
  assert.deepEqual(event, {
    environment: 'production', project: 'courtside-api', issueId: '4242',
    issueUrl: 'https://sentry.io/organizations/courtside/issues/4242/',
    errorCount: 50, title: 'Repeated timeout', culprit: 'bookings.create handler'
  });
  const ticket = buildCeoBugTicket(event);
  assert.equal(ticket.dedupeKey, buildCeoBugTicket({ ...event, title: 'New occurrence', errorCount: 55 }).dedupeKey);
  assert.equal(ticket.severity, 'P0');
  assert.equal(buildCeoBugTicket({ ...event, errorCount: 10 }).severity, 'P1');
  assert.equal(ticket.to, 'CEO');
  assert.match(renderTicket(ticket), /# NEXUS Handoff Document[\s\S]*Sentry issue[\s\S]*founder/);
  assert.match(renderTicket({ ...ticket, culprit: '[not a link](https://example.com)' }), /\\\[not a link\\\]/);
});

test('Sentry relay rejects empty, unknown and unsafe payloads', () => {
  assert.throws(() => normalizeSentryEvent({}), /project or environment/);
  assert.throws(() => normalizeSentryEvent({ ...alert, data: { ...alert.data, issue: { ...alert.data.issue, web_url: 'https://sentry.io.example.com/issues/4242/' } } }), /issue link/);
  assert.throws(() => normalizeSentryEvent({ ...alert, errorCount: -1 }), /error count/);
});

const metricAlert = {
  action: 'critical',
  data: {
    description_text: '1,000 events in the last 5 minutes\\nFilter: level:error',
    description_title: 'Critical: Too many errors',
    metric_alert: {
      id: '9',
      identifier: '4242',
      projects: ['courtside-api'],
      alert_rule: { name: 'Too many errors', aggregate: 'count()', environment: 'production' }
    },
    web_url: 'https://sentry.io/organizations/courtside/alerts/4242/?ref=relay#chart'
  }
};

test('Sentry metric webhooks normalize documented metadata and deduplicate separately from issues', () => {
  const event = normalizeSentryEvent(metricAlert);
  assert.equal(event.environment, 'production');
  assert.equal(event.project, 'courtside-api');
  assert.equal(event.alertId, '4242');
  assert.equal(event.alertUrl, 'https://sentry.io/organizations/courtside/alerts/4242/');
  assert.equal(event.errorCount, 1000);
  assert.equal(event.title, 'Critical: Too many errors');
  const ticket = buildCeoBugTicket(event);
  assert.equal(ticket.severity, 'P0');
  assert.equal(ticket.alertUrl, event.alertUrl);
  assert.match(renderTicket(ticket), /Sentry alert: <https:\/\/sentry.io\/organizations\/courtside\/alerts\/4242\/>/);
  const updated = buildCeoBugTicket(normalizeSentryEvent({
    ...metricAlert,
    action: 'resolved',
    data: { ...metricAlert.data, description_title: 'Resolved: Too many errors', description_text: '45 events in the last 5 minutes' }
  }));
  assert.equal(updated.dedupeKey, ticket.dedupeKey);
  assert.notEqual(buildCeoBugTicket(normalizeSentryEvent(alert)).dedupeKey, ticket.dedupeKey);
});

test('Sentry rejects empty, unscoped and unsafe metric alerts', () => {
  const normalize = (data) => normalizeSentryEvent({ ...metricAlert, data: { ...metricAlert.data, ...data } });
  assert.throws(() => normalize({ metric_alert: null }), /metric alert object/);
  assert.throws(() => normalize({ metric_alert: {} }), /project or environment/);
  assert.throws(() => normalize({ metric_alert: { ...metricAlert.data.metric_alert, projects: ['unknown'] } }), /project or environment/);
  assert.throws(() => normalize({ web_url: 'https://sentry.io.example.com/organizations/courtside/alerts/4242/' }), /alert link/);
  assert.throws(() => normalize({ web_url: 'https://sentry.io/organizations/courtside/issues/4242/' }), /alert link/);
  assert.throws(() => normalize({ description_text: '' }), /error count/);
});

test('Sentry CLI formats signed dry runs and fails without a valid required signature', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'foundation-sentry-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const inputFile = join(dir, 'issue.json');
  writeFileSync(inputFile, rawAlert);
  const good = cli('sentry/relay-ceo-ticket.mjs', ['--dry-run', '--input', inputFile, '--signature', signature],
    { env: { SENTRY_CLIENT_SECRET: fakeKey } });
  assert.equal(good.status, 0, good.stderr);
  assert.equal(JSON.parse(good.stdout).dedupeKey, 'production:courtside-api:4242');
  const stdin = cli('sentry/relay-ceo-ticket.mjs', ['--format', 'markdown'], { input: rawAlert });
  assert.equal(stdin.status, 0, stdin.stderr);
  assert.match(stdin.stdout, /NEXUS Handoff Document/);
  const bad = cli('sentry/relay-ceo-ticket.mjs', [], { input: rawAlert, env: { SENTRY_CLIENT_SECRET: fakeKey } });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /missing signature/);
  assert.equal(bad.stdout, '');
});

const stagingOptions = { env: 'staging', service: 'api', revision: '12', dryRun: true };
const stagingArn = TRUSTED_ENV_IDENTITIES.staging.serviceArnPrefix + 'courtside-staging-api';
const prodArn = TRUSTED_ENV_IDENTITIES.production.serviceArnPrefix + 'courtside-production-api';
const trustedPolicies = structuredClone(TRUSTED_ENV_IDENTITIES);
trustedPolicies.staging.template = false;
trustedPolicies.staging.revisionTags = { 'release-42': { web: 4, api: 12, 'ai-coach-worker': 20 } };

test('Rollback binds environment, selected services and immutable task-definition ARNs', () => {
  const plan = buildRollbackPlan({ ...stagingOptions, awsAccountId: '111111111111', awsServiceArn: stagingArn });
  assert.equal(plan.targets[0].serviceArn, stagingArn);
  assert.equal(plan.targets[0].taskDefinitionArn, 'arn:aws:ecs:us-east-1:111111111111:task-definition/courtside-staging-api:12');
  const all = buildRollbackPlan({ ...stagingOptions, service: 'all', revision: 'release-42' }, { identities: trustedPolicies });
  assert.deepEqual(all.targets.map(({ taskDefinitionArn }) => taskDefinitionArn.split(':').pop()), ['4', '12', '20']);
});

test('Rollback rejects untrusted AWS assertions, unknown revisions and template execution', () => {
  assert.throws(() => buildRollbackPlan({ ...stagingOptions, awsAccountId: '222222222222' }), /account does not match/);
  assert.throws(() => buildRollbackPlan({ ...stagingOptions, awsServiceArn: prodArn }), /ARN does not match/);
  assert.throws(() => buildRollbackPlan({ ...stagingOptions, awsServiceArn: stagingArn.replace(/api$/, 'web') }), /ARN does not match/);
  assert.throws(() => buildRollbackPlan({ ...stagingOptions, revision: 'courtside-production-api:12' }), /Invalid revision/);
  assert.throws(() => buildRollbackPlan({ ...stagingOptions, revision: '' }), /Provide a task definition/);
  assert.throws(() => buildRollbackPlan({ ...stagingOptions, dryRun: false }), /dry runs only/);
});

test('Rollback preflights both caller and service/task identity before issuing updates', () => {
  const plan = buildRollbackPlan({ ...stagingOptions, dryRun: false }, { identities: trustedPolicies });
  for (const invalid of ['account', 'service', 'revision', 'none']) {
    const calls = [];
    const fakeAws = (args) => {
      calls.push(args[1]);
      if (args[1] === 'get-caller-identity') return { Account: invalid === 'account' ? '222222222222' : plan.accountId };
      if (args[1] === 'describe-services') return { services: [{
        serviceArn: invalid === 'service' ? prodArn : stagingArn, clusterArn: plan.clusterArn, status: 'ACTIVE'
      }] };
      if (args[1] === 'describe-task-definition') return { taskDefinition: {
        taskDefinitionArn: plan.targets[0].taskDefinitionArn, status: invalid === 'revision' ? 'INACTIVE' : 'ACTIVE'
      } };
      return {};
    };
    if (invalid === 'none') {
      assert.equal(executeRollback(plan, fakeAws), 1);
      assert.deepEqual(calls, ['get-caller-identity', 'describe-services', 'describe-task-definition', 'update-service']);
    } else {
      assert.throws(() => executeRollback(plan, fakeAws), /trusted environment/);
      assert.ok(!calls.includes('update-service'));
    }
  }
});

test('Rollback CLI prints staging commands and requires both production approvals', () => {
  const invoke = (env, more = [], processEnv) => cli('rollback/rollback.mjs',
    ['--env', env, '--service', 'api', '--revision', '12', '--dry-run', ...more], { env: processEnv });
  const staging = invoke('staging', ['--aws-account-id', '111111111111', '--aws-service-arn', stagingArn]);
  assert.equal(staging.status, 0, staging.stderr);
  assert.match(staging.stdout, /^aws ecs update-service .*:111111111111:service\/courtside-staging\/courtside-staging-api/);
  const flags = ['--founder-approval', 'FOUNDER-APPROVAL-INC-42'];
  for (const denied of [invoke('production', flags), invoke('production', [], { ALLOW_PROD_ROLLBACK: 'true' })]) {
    assert.equal(denied.status, 1);
    assert.equal(denied.stdout, '');
    assert.match(denied.stderr, /FOUNDER-APPROVAL/);
  }
  const prod = invoke('production', flags, { ALLOW_PROD_ROLLBACK: 'true' });
  assert.equal(prod.status, 0, prod.stderr);
  assert.match(prod.stdout, /:222222222222:service\/courtside-production\/courtside-production-api/);
});

function validEnv(target = 'staging') {
  const domain = target === 'production' ? 'courtside.example' : 'staging.courtside.example';
  const stripeMode = target === 'production' ? 'live' : 'test';
  return {
    ...Object.fromEntries(REQUIRED_KEYS.map((key) => [key, 'sandbox-fixture'])),
    NODE_ENV: 'production', APP_ENV: target, SENTRY_ENVIRONMENT: target, PORT: '3001',
    WEB_URL: `https://${domain}`, API_URL: `https://${domain}/api/v1`, AUTH_URL: `https://${domain}/api/auth`,
    DATABASE_URL: 'postgresql://user:fixture@db.staging.example/test', SUPABASE_URL: 'https://staging.example',
    SQS_AI_COACH_QUEUE_URL: 'https://sqs.us-east-1.amazonaws.com/111111111111/courtside-staging-ai-coach',
    SENTRY_DSN: 'https://example-public-id@staging.example/1', AUTH_SECRET: 'fake-Z98abXt3abcDEp0QzW59mNS32raVLb',
    STRIPE_SECRET_KEY: `sk_${stripeMode}_Synthetic`, STRIPE_PUBLISHABLE_KEY: `pk_${stripeMode}_Synthetic`
  };
}

test('Env validation accepts consistent staging variables and catches an empty environment', () => {
  assert.deepEqual(validateEnv(validEnv(), 'staging'), []);
  assert.deepEqual(validateEnv(validEnv('production'), 'production'), []);
  assert.equal(validateEnv({}, 'staging').length, REQUIRED_KEYS.length);
  assert.deepEqual(validateEnv({ ...validEnv(), SENTRY_DSN: '' }, 'staging'), ['SENTRY_DSN: required']);
});

test('Env isolation rejects wrong mode, production endpoints, weak auth, and conflicts without quoting values', () => {
  const env = {
    ...validEnv(), STRIPE_SECRET_KEY: 'sk_live_NotARealKey', STRIPE_PUBLISHABLE_KEY: 'pk_live_NotARealKey',
    APP_ENV: 'staging', SENTRY_ENVIRONMENT: 'production', PORT: '0', NODE_ENV: 'test',
    AUTH_SECRET: 'change_me_change_me_change_me_change_me',
    WEB_URL: 'https://courtside.example', API_URL: 'https://prod.courtside.example',
    DATABASE_URL: 'postgresql://user:fakedbpassword@db-prod.example/test'
  };
  const errors = validateEnv(env, 'staging').join('\n');
  for (const key of ['STRIPE_SECRET_KEY', 'STRIPE_PUBLISHABLE_KEY', 'SENTRY_ENVIRONMENT', 'PORT', 'NODE_ENV', 'AUTH_SECRET', 'WEB_URL', 'API_URL', 'DATABASE_URL']) {
    assert.match(errors, new RegExp(`^${key}:`, 'm'));
    assert.equal(errors.includes(env[key]) && env[key].length > 5 && env[key] !== 'production', false);
  }
  const prod = validateEnv({ ...validEnv('production'), STRIPE_SECRET_KEY: 'sk_test_Synthetic', STRIPE_PUBLISHABLE_KEY: 'pk_test_Synthetic' });
  assert.deepEqual(prod.map((error) => error.split(':')[0]), ['STRIPE_SECRET_KEY', 'STRIPE_PUBLISHABLE_KEY']);
});

test('Env validator CLI supports files and process env and redacts malformed input', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'foundation-env-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'staging.env');
  const valid = Object.entries(validEnv()).map(([key, val]) => `${key}="${val}"`).join('\n');
  assert.equal(parseEnvFile('PORT=3001 # service port').PORT, '3001');
  assert.throws(() => parseEnvFile('PORT=3001\nPORT=3002'), /duplicate/);
  writeFileSync(file, valid);
  const checked = cli('spend/validate-env.mjs', ['--env', 'staging', '--input', file]);
  assert.equal(checked.status, 0, checked.stderr);
  const processChecked = cli('spend/validate-env.mjs', ['--env', 'staging'], { env: validEnv() });
  assert.equal(processChecked.status, 0, processChecked.stderr);
  writeFileSync(file, valid + '\nSTRIPE_SECRET_KEY="sk_live_FakeButMustNotPrint');
  const invalid = cli('spend/validate-env.mjs', ['--input', file]);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /environment assignment at line/);
  assert.doesNotMatch(invalid.stderr, /FakeButMustNotPrint/);
  assert.equal(invalid.stdout, '');
});

test('Spend report aggregates weekly and month-to-date AWS and AI costs for multiple accounts', () => {
  const report = buildSpendReport(json('spend/sample-weekly-spend.json'));
  assert.equal(report.weekEnd, '2026-06-14');
  assert.equal(report.global.weekly.awsUsd, 62);
  assert.equal(report.global.weekly.aiUsd, 2);
  assert.equal(report.global.weekly.totalUsd, 64);
  assert.equal(report.global.monthly['2026-06'].totalUsd, 76);
  assert.equal(report.global.weekly.status, 'warning');
  assert.equal(report.accounts.dev.weekly.status, 'ok');
  assert.equal(report.accounts.staging.weekly.status, 'warning');
  assert.equal(report.accounts.production.weekly.status, 'breach');
  assert.match(renderSpend(report), /All accounts \| Week \| \$62\.00 \| \$2\.00/);
});

test('Spend tracker requires both AI token counts and accepts explicit zeros without a clip count', () => {
  const ledger = json('spend/sample-weekly-spend.json');
  for (const key of ['inputTokens', 'outputTokens']) {
    const row = { ...ledger.ai[0] };
    delete row[key];
    assert.throws(() => buildSpendReport({ ...ledger, ai: [row] }), new RegExp(`Invalid quantity for ${key}`));
  }
  const { date, account, model } = ledger.ai[0];
  const report = buildSpendReport({ ...ledger, ai: [{ date, account, model, inputTokens: 0, outputTokens: 0 }] });
  assert.equal(report.global.weekly.aiUsd, 0);
});

test('Spend totals account for calendar boundaries, empty usage and exact thresholds', () => {
  const ledger = json('spend/sample-weekly-spend.json');
  ledger.weekStart = '2026-06-29';
  ledger.coverageEnd = '2026-07-05';
  ledger.aws = [
    { date: '2026-06-20', account: 'dev', costUsd: 4 },
    { date: '2026-06-29', account: 'dev', costUsd: 3 },
    { date: '2026-07-01', account: 'dev', costUsd: 5 }
  ];
  ledger.ai = [];
  const report = buildSpendReport(ledger);
  assert.equal(report.global.weekly.totalUsd, 8);
  assert.equal(report.global.monthly['2026-06'].totalUsd, 7);
  assert.equal(report.global.monthly['2026-07'].totalUsd, 5);
  assert.equal(report.accounts.staging.weekly.totalUsd, 0);
  assert.deepEqual([79.99, 80, 99.99, 100, 120].map((amount) => budgetStatus(amount, 100)), ['ok', 'warning', 'warning', 'breach', 'breach']);
});

test('Spend tracker CLI emits a report and rejects incomplete or unbudgeted ledger rows', () => {
  const ledger = json('spend/sample-weekly-spend.json');
  assert.throws(() => buildSpendReport({ ...ledger, coverageEnd: '2026-06-13' }), /coverage/);
  assert.throws(() => buildSpendReport({ ...ledger, aws: [{ ...ledger.aws[0], account: 'unknown' }] }), /unknown account/);
  assert.throws(() => buildSpendReport({ ...ledger, aiRates: {} }), /model price/);
  const report = cli('spend/weekly-spend-tracker.mjs', ['--input', fileURLToPath(new URL('spend/sample-weekly-spend.json', infra))]);
  assert.equal(report.status, 0, report.stderr);
  assert.match(report.stdout, /Weekly FinOps[\s\S]*```json[\s\S]*"totalUsd": 64/);
  const empty = cli('spend/weekly-spend-tracker.mjs');
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /Invalid ledger or arguments/);
});
