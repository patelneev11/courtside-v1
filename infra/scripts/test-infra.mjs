import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { buildCeoBugTicket, createWebhookServer, normalizeSentryEvent, renderMarkdown as renderTicket, verifySignature } from '../sentry/relay-ceo-ticket.mjs';
import { buildRollbackPlan, executeRollback, TRUSTED_ENV_IDENTITIES } from '../rollback/rollback.mjs';
import { parseEnvFile, REQUIRED_KEYS, validateEnv } from '../spend/validate-env.mjs';
import { aiUsageCost, budgetStatus, buildSpendReport, renderMarkdown as renderSpend } from '../spend/weekly-spend-tracker.mjs';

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

test('Local MVP Postgres applies every up migration and seed in order before creating runtime logins', () => {
  const compose = read('../compose.mvp.yml');
  const inputs = [...compose.matchAll(/^\s+- (\.[^:]+):\/docker-entrypoint-initdb\.d\/(\d+).sql:ro$/gm)];
  const migrations = readdirSync(new URL('../packages/db/migrations/', infra))
    .filter((name) => name.endsWith('.up.sql')).sort().map((name) => `./packages/db/migrations/${name}`);
  assert.deepEqual(inputs.map(([, source]) => source), [
    ...migrations, './infra/scripts/mvp-db-roles.sql',
  ]);
  assert.deepEqual(inputs.map(([,, order]) => Number(order)), [1, 2, 3, 4, 5, 6, 7, 9]);
  assert.match(compose, /\.\/packages\/db\/seeds:\/mvp-seeds:ro/);
  assert.match(compose, /\.\/infra\/scripts\/mvp-db-seed\.sh:\/docker-entrypoint-initdb\.d\/08\.sh:ro/);
  assert.match(compose, /image: postgres:16-alpine@sha256:[a-f0-9]{64}\b/);
  assert.match(compose, /"127\.0\.0\.1:5433:5432"/);
  assert.match(compose, /MVP_NO_SAMPLE_DATA: "\$\{MVP_NO_SAMPLE_DATA:-0\}"/);
  assert.match(compose, /-h 127\.0\.0\.1.*rolname = 'mvp_service'/);
});

test('Local MVP seed loader opts in only for the optional demo seed session', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mvp-seeds-'));
  try {
    const regular = ['0001_test.sql', '0003_test.sql'];
    const demo = '0004_pilot_city_demo_seed.sql';
    const loader = read('scripts/mvp-db-seed.sh').replace('/mvp-seeds/', './');
    const expected = (seed, options = '') => `-X -v ON_ERROR_STOP=1 --username test --dbname test${options} -f ./${seed}`;
    for (const seed of [...regular].reverse()) writeFileSync(join(dir, seed), '');
    for (const seeds of [regular, [...regular, demo, '0005_test.sql']]) {
      for (const seed of seeds.slice(regular.length)) writeFileSync(join(dir, seed), '');
      const result = spawnSync('bash', ['-c', `psql() { printf 'psql %s\\n' "$*"; }\n${loader}`], {
        cwd: dir, encoding: 'utf8', env: { ...process.env, MVP_NO_SAMPLE_DATA: '0', POSTGRES_USER: 'test', POSTGRES_DB: 'test' },
      });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.stdout.split('\n').filter((line) => line.startsWith('psql ')), seeds.map((seed) =>
        `psql ${expected(seed, seed === demo ? " -c SET app.allow_demo_seed = 'true'" : '')}`));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Local MVP seed loader skips all SQL seeds in no-sample-data mode', () => {
  const result = spawnSync('bash', ['-c', `psql() { exit 99; }\n${read('scripts/mvp-db-seed.sh')}`], {
    encoding: 'utf8',
    env: { ...process.env, MVP_NO_SAMPLE_DATA: '1', POSTGRES_USER: 'test', POSTGRES_DB: 'test' },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'Skipping sample/demo seeds (MVP_NO_SAMPLE_DATA=1)');
});

test('Local MVP launcher uses absolute video storage paths', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mvp-video-storage-'));
  const root = join(dir, 'repo');
  const launcher = 'infra/scripts/dev-mvp.mjs';
  const launch = (override) => {
    const env = { ...process.env, PATH: dir };
    delete env.AI_COACH_VIDEO_STORAGE_DIR;
    if (override !== undefined) env.AI_COACH_VIDEO_STORAGE_DIR = override;
    const result = spawnSync(process.execPath, [join(root, launcher)], { cwd: dir, encoding: 'utf8', env });
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stderr);
    return result.stderr.trim();
  };
  try {
    for (const [path, content] of [
      [launcher, read('scripts/dev-mvp.mjs')],
      ['apps/web/node_modules/next/dist/bin/next.js', ''],
      ['apps/mobile/node_modules/expo/bin/cli.js', ''],
    ]) {
      const file = join(root, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
    }
    await t.test('defaults to the repository video directory from another working directory', () => {
      assert.equal(launch(), 'spawn docker ENOENT');
      assert.ok(statSync(join(root, '.mvp-data/ai-coach-videos')).isDirectory());
    });
    await t.test('accepts an absolute override with spaces', () => {
      const override = join(dir, 'video files');
      assert.equal(launch(override), 'spawn docker ENOENT');
      assert.ok(statSync(override).isDirectory());
    });
    await t.test('rejects a relative override before creating a directory', () => {
      const override = 'relative-video-files';
      assert.equal(launch(override), 'AI_COACH_VIDEO_STORAGE_DIR must be an absolute path.');
      assert.ok(!existsSync(join(dir, override)));
      assert.ok(!existsSync(join(root, override)));
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Local MVP Metro middleware only accepts loopback requests and keeps stricter API checks', () => {
  const config = { server: {} };
  const module = { exports: {} };
  const upstream = { on() {} };
  let forwarded;
  runInNewContext(read('scripts/mvp-metro.cjs'), {
    module,
    require(name) {
      if (name === '../../apps/mobile/metro.config.cjs') return config;
      assert.equal(name, 'node:http');
      return {
        request(options) {
          forwarded = options;
          return upstream;
        },
      };
    },
  }, { filename: 'mvp-metro.cjs' });

  const middleware = module.exports.server.enhanceMiddleware((req, res, next) => next(req, res));
  function check(url, remoteAddress, host, expected, origin) {
    forwarded = undefined;
    let result;
    const req = {
      url, method: 'GET', socket: { remoteAddress },
      headers: { host, origin, cookie: 'session=local', authorization: 'Bearer test' },
      pipe(destination) {
        assert.equal(destination, upstream);
        result = 'upstream';
      },
    };
    const res = {
      on() {},
      writeHead(status) {
        return { end: () => { result = status; } };
      },
    };
    middleware(req, res, (...args) => {
      assert.deepEqual(args, [req, res]);
      result = 'next';
    });
    assert.equal(result, expected);
    if (expected === 'upstream') {
      assert.equal(forwarded.hostname, '127.0.0.1');
      assert.equal(forwarded.port, 3001);
      assert.equal(forwarded.path, url);
      assert.deepEqual({ ...forwarded.headers }, { host, authorization: 'Bearer test' });
    } else {
      assert.equal(forwarded, undefined);
    }
  }

  for (const path of ['/', '/api/v1/health']) {
    check(path, '192.0.2.1', '127.0.0.1:8081', 403);
    check(path, '127.0.0.1', 'example.test:8081', 403);
    check(path, '127.0.0.1', undefined, 403);
  }
  check('/', '127.0.0.1', '127.0.0.1:8081', 'next');
  check('/', '::1', 'localhost:8081', 'next');
  check('/', '::ffff:127.0.0.1', '127.0.0.1:8081', 'next');
  for (const [remoteAddress, host] of [['127.0.0.1', '127.0.0.1:8081'], ['::1', 'localhost:8081']]) {
    check('/sign-in', remoteAddress, host, 'next');
    check('/api/v1/health', remoteAddress, host, 'upstream');
    check('/api/v1/health', remoteAddress, host, 'upstream', `http://${host}`);
  }
  check('/api/v1/health', '127.0.0.1', '127.0.0.1:8081', 403, 'http://localhost:8081');
  check('/api/v1/health', '::1', 'localhost:8081', 403, 'http://localhost:3000');
  check('/api/v1/health', '127.0.0.1', '127.0.0.1:8081', 403, 'http://example.test');
});

test('CI exports Android and iOS bundles in the mobile-export job', () => {
  const workflow = read('../.github/workflows/ci.yml');
  const job = workflow.match(/^  mobile-export:\n((?:^ {4}.*\n)*)/m)?.[1];
  assert.ok(job, 'missing mobile-export job');
  for (const platform of ['android', 'ios']) {
    assert.ok(job.split('\n').some((line) =>
      line.trim() === `- run: npm run build -w @courtside/mobile -- --platform ${platform} --output-dir dist-${platform}`));
  }
});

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
  const deployPolicy = storage.match(/^resource "aws_iam_role_policy" "github_deploy" \{[\s\S]*?^\}/m)?.[0];
  assert.ok(deployPolicy);
  assert.match(deployPolicy, /Action\s*=\s*\["ecr:DescribeImages"\]\s*Resource\s*=\s*\[\s*for name in keys\(local\.deployables\)/);
  assert.match(deployPolicy, /ecr:\$\{var\.aws_region\}:\$\{var\.staging_account_id\}:repository\/\$\{var\.project\}-\$\{name\}/);
  for (const file of readdirSync(new URL('aws/', infra)).filter((name) => name.endsWith('.tf'))) {
    assert.doesNotMatch(read(`aws/${file}`), /aws_secretsmanager_secret_version|secret_string\s*=|\b(?:AKIA[A-Z0-9]{16}|sk_live_[A-Za-z0-9]+|sk-ant-[A-Za-z0-9]+)\b/);
  }
});

test('Terraform injects distinct database secrets into the API and scopes access to its execution role', () => {
  const compute = read('aws/compute.tf');
  const storage = read('aws/messaging_storage.tf');
  const api = compute.match(/^    api = \{([\s\S]*?)^    \}/m)?.[1] ?? '';
  assert.match(api, /image\s*=\s*var\.api_image/);
  assert.doesNotMatch(api, /"(?:(?:AUTH|APP|SERVICE)_)?DATABASE_URL"/);

  const dbSecrets = storage.match(/^resource "aws_secretsmanager_secret" "api_db" \{([\s\S]*?)^\}/m)?.[1] ?? '';
  const secretNames = dbSecrets.match(/for_each\s*=\s*\{([^}]*)\}/)?.[1] ?? '';
  assert.deepEqual(Object.fromEntries([...secretNames.matchAll(/(\w+)\s*=\s*"([^"]+)"/g)]
    .map(([, name, suffix]) => [name, suffix])), {
    AUTH_DATABASE_URL: 'auth',
    APP_DATABASE_URL: 'app',
    SERVICE_DATABASE_URL: 'service',
  });
  assert.match(dbSecrets, /name\s*=\s*"\$\{local\.name\}\/api\/database\/\$\{each\.value\}"/);

  const definition = compute.match(/^resource "aws_ecs_task_definition" "app" \{([\s\S]*?)^\}/m)?.[1] ?? '';
  assert.match(definition, /execution_role_arn\s*=\s*aws_iam_role\.execution\[each\.key\]\.arn/);
  assert.match(definition, /each\.key == "api" \? \[\s*for name, secret in aws_secretsmanager_secret\.api_db : \{ name = name, valueFrom = secret\.arn \}\s*\] : \[\]/);

  const policy = compute.match(/^resource "aws_iam_role_policy" "execution" \{([\s\S]*?)^\}/m)?.[1] ?? '';
  assert.match(policy, /role\s*=\s*aws_iam_role\.execution\[each\.key\]\.id/);
  assert.match(policy, /Effect\s*=\s*"Allow"\s+Action\s*=\s*\["secretsmanager:GetSecretValue"\]\s+Resource\s*=\s*concat\(\s*\[aws_secretsmanager_secret\.runtime\[each\.key\]\.arn\],\s*each\.key == "api" \? values\(aws_secretsmanager_secret\.api_db\)\[\*\]\.arn : \[\]\s*\)/);
});

test('Terraform probes the public sign-in page for web without changing the API probe', () => {
  const targetGroup = read('aws/edge.tf').match(/^resource "aws_lb_target_group" "http" \{([\s\S]*?)^\}/m)?.[1] ?? '';
  assert.match(targetGroup, /health_check\s*\{\s*path\s*=\s*each\.key == "api" \? "\/api\/v1\/health" : "\/sign-in"\s*\}/);
});

test('Terraform refuses unauthenticated origin requests and gates both forwarding rules', () => {
  const edge = read('aws/edge.tf');
  const block = (type, name) => edge.match(new RegExp(`^resource "${type}" "${name}" \\{([\\s\\S]*?)^\\}`, 'm'))?.[1] ?? '';
  assert.match(block('aws_lb_listener', 'https'), /default_action\s*\{\s*type\s*=\s*"fixed-response"[\s\S]*status_code\s*=\s*"403"/);
  assert.match(block('aws_cloudfront_distribution', 'app'), /custom_header\s*\{\s*name\s*=\s*local.origin_auth_header\s+value\s*=\s*var.origin_verify_secret/);
  for (const name of ['web', 'api']) {
    const rule = block('aws_lb_listener_rule', name);
    assert.match(rule, /http_header\s*\{\s*http_header_name\s*=\s*local.origin_auth_header\s+values\s*=\s*\[var.origin_verify_secret\]/);
    assert.ok(rule.includes(`aws_lb_target_group.http["${name}"].arn`));
  }
  assert.match(read('aws/variables.tf'), /variable "origin_verify_secret" \{[^}]*sensitive\s*=\s*true/);
});

test('Terraform uses split Sentry DSNs, digest-pinned workloads and actual budget alerts', () => {
  const compute = read('aws/compute.tf');
  const variables = read('aws/variables.tf');
  const staging = read('aws/environments/staging.tfvars');
  for (const [service, key, image] of [['web', 'WEB', 'web'], ['api', 'API', 'api'], ['ai-coach-worker', 'API', 'worker']]) {
    assert.match(compute, new RegExp(`^  \x20\x20${service} = \\{[^}]*"SENTRY_DSN_${key}"`, 'm'));
    assert.match(staging, new RegExp(`^${image}_image\\s*=\\s*"[^"]+@sha256:[a-f0-9]{64}"$`, 'm'));
    assert.match(variables, new RegExp(`variable "${image}_image" \\{[\\s\\S]*?@sha256:\\[a-f0-9\\]\\{64\\}\\$[\\s\\S]*?var\\.${image}_image`));
  }
  assert.match(read('aws/messaging_storage.tf'), /dynamic "notification" \{\s*for_each\s*=\s*toset\(\[80, 100\]\)[\s\S]*notification_type\s*=\s*"ACTUAL"[\s\S]*subscriber_email_addresses\s*=\s*\[var.budget_notification_email\]/);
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

const eventId = 'e4874d664c3540c1a32eab185f12c5ab';
const documentedIssueAlert = {
  action: 'triggered',
  data: {
    triggered_rule: 'Synthetic error spike',
    event: {
      project: 42,
      title: 'Synthetic issue alert',
      culprit: 'sandbox-check',
      tags: [['environment', 'staging']],
      url: `https://sentry.io/api/0/projects/courtside/courtside-api/events/${eventId}/`,
      web_url: `https://sentry.io/organizations/courtside/issues/4242/events/${eventId}/`
    }
  }
};

test('Sentry issue alerts resolve numeric and string projects and preserve a safe event URL', () => {
  const base = documentedIssueAlert.data.event;
  const normalize = (event, env = {}) => normalizeSentryEvent({ ...documentedIssueAlert, data: { event } }, env);
  for (const project of [42, '42', 'courtside-api']) {
    const event = normalize({ ...base, project });
    assert.equal(event.project, 'courtside-api');
    assert.equal(event.environment, 'staging');
    assert.equal(event.issueUrl, base.web_url);
    assert.equal(buildCeoBugTicket(event).dedupeKey, 'staging:courtside-api:4242');
  }
  assert.equal(normalize({ ...base, url: undefined }, { SENTRY_PROJECT_ID_API: '42' }).project, 'courtside-api');
  assert.throws(() => normalize({ ...base, url: 'https://sentry.io.example.com' + new URL(base.url).pathname }), /project or environment/);
  assert.throws(() => normalize({ ...base, web_url: base.web_url.replace(eventId, 'not-an-event-id') }), /issue link/);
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

const resolvedMetricAlert = {
  ...metricAlert,
  action: 'resolved',
  data: { ...metricAlert.data, description_title: 'Resolved: Too many errors', description_text: '0 events in the last 5 minutes' }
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
    action: 'warning',
    data: { ...metricAlert.data, description_title: 'Warning: Too many errors', description_text: '45 events in the last 5 minutes' }
  }));
  assert.equal(updated.dedupeKey, ticket.dedupeKey);
  assert.notEqual(buildCeoBugTicket(normalizeSentryEvent(alert)).dedupeKey, ticket.dedupeKey);
});

test('Sentry treats resolved metric alerts as ignored outcomes, not tickets', () => {
  const event = normalizeSentryEvent(resolvedMetricAlert);
  assert.deepEqual(event, { ignored: true, reason: 'metric_alert_resolved' });
  assert.deepEqual(buildCeoBugTicket(event), event);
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
  const stdin = cli('sentry/relay-ceo-ticket.mjs', ['--dry-run', '--format', 'markdown'], { input: rawAlert });
  assert.equal(stdin.status, 0, stdin.stderr);
  assert.match(stdin.stdout, /NEXUS Handoff Document/);
  const bad = cli('sentry/relay-ceo-ticket.mjs', [], { input: rawAlert, env: { SENTRY_CLIENT_SECRET: fakeKey } });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /missing signature/);
  assert.equal(bad.stdout, '');
  const unsigned = cli('sentry/relay-ceo-ticket.mjs', [], { input: rawAlert });
  assert.equal(unsigned.status, 1);
  assert.match(unsigned.stderr, /SENTRY_CLIENT_SECRET is required/);
  assert.equal(unsigned.stdout, '');
});

test('Sentry CLI ignores signed metric resolutions without configuring delivery', () => {
  const input = JSON.stringify(resolvedMetricAlert);
  const signature = createHmac('sha256', fakeKey).update(input).digest('hex');
  const env = { SENTRY_CLIENT_SECRET: fakeKey, SENTRY_CEO_WEBHOOK_URL: 'not-a-url' };
  for (const flags of [[], ['--dry-run']]) {
    const result = cli('sentry/relay-ceo-ticket.mjs', ['--signature', signature, ...flags], { input, env });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { ignored: true, reason: 'metric_alert_resolved' });
  }
});

test('Sentry HTTP receiver fails closed and delivers signed alerts for idempotent creation', async (t) => {
  assert.throws(() => createWebhookServer({}), /SENTRY_CLIENT_SECRET is required/);
  assert.throws(() => createWebhookServer({ SENTRY_CLIENT_SECRET: fakeKey }), /CEO ticket endpoint/);
  const tickets = new Map();
  let posts = 0;
  let failDelivery = false;
  const destination = createServer(async (req, res) => {
    posts++;
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const ticket = JSON.parse(Buffer.concat(chunks));
    if (req.method !== 'POST' || req.headers.authorization !== 'Bearer sandbox-token' ||
        req.headers['idempotency-key'] !== ticket.dedupeKey) return res.writeHead(400).end();
    if (failDelivery) return res.writeHead(503).end();
    tickets.set(ticket.dedupeKey, ticket);
    res.writeHead(204).end();
  });
  async function listen(server) {
    server.listen(0, '127.0.0.1');
    t.after(() => new Promise((resolve) => server.close(resolve)));
    await once(server, 'listening');
    return `http://127.0.0.1:${server.address().port}`;
  }
  const relay = await listen(createWebhookServer({
    SENTRY_CLIENT_SECRET: fakeKey,
    SENTRY_CEO_WEBHOOK_URL: await listen(destination),
    SENTRY_CEO_WEBHOOK_TOKEN: 'sandbox-token'
  }));
  const raw = JSON.stringify(documentedIssueAlert);
  const sign = (value) => createHmac('sha256', fakeKey).update(value).digest('hex');
  const post = (body, signature) => fetch(relay + json('sentry/config.json').relay.path, {
    method: 'POST', headers: signature ? { 'Sentry-Hook-Signature': signature } : {}, body
  });
  assert.equal((await post(raw)).status, 401);
  assert.equal((await post(raw + ' ', sign(raw))).status, 401);
  assert.equal((await post('{', sign('{'))).status, 400);
  assert.equal(posts, 0);
  failDelivery = true;
  assert.equal((await post(raw, sign(raw))).status, 502);
  failDelivery = false;
  assert.equal((await post(raw, sign(raw))).status, 204);
  assert.equal((await post(raw, sign(raw))).status, 204);
  assert.equal(posts, 3);
  assert.equal(tickets.size, 1);
  assert.equal(tickets.get('staging:courtside-api:4242').issueUrl, documentedIssueAlert.data.event.web_url);
  const resolved = JSON.stringify(resolvedMetricAlert);
  assert.equal((await post(resolved, sign(raw))).status, 401);
  assert.equal((await post(resolved, sign(resolved))).status, 204);
  assert.equal(posts, 3);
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
    AWS_REGION: 'us-east-1', S3_UPLOADS_BUCKET: 'courtside-staging-uploads',
    TWILIO_ACCOUNT_SID: 'AC' + '0'.repeat(32), TWILIO_FROM_NUMBER: '+12025550100',
    WEB_URL: `https://${domain}`, API_URL: `https://${domain}/api/v1`, AUTH_URL: `https://${domain}/api/auth`,
    DATABASE_URL: 'postgresql://user:fixture@db.staging.example/test', SUPABASE_URL: 'https://staging.example',
    SQS_AI_COACH_QUEUE_URL: 'https://sqs.us-east-1.amazonaws.com/111111111111/courtside-staging-ai-coach',
    SENTRY_DSN_WEB: 'https://example-public-id@staging.example/1',
    SENTRY_DSN_MOBILE: 'https://example-public-id@staging.example/2',
    SENTRY_DSN_API: 'https://example-public-id@staging.example/3',
    AUTH_SECRET: 'fake-Z98abXt3abcDEp0QzW59mNS32raVLb',
    STRIPE_SECRET_KEY: `sk_${stripeMode}_Synthetic`, STRIPE_PUBLISHABLE_KEY: `pk_${stripeMode}_Synthetic`
  };
}

test('Env validation accepts consistent staging variables and catches an empty environment', () => {
  assert.deepEqual(validateEnv(validEnv(), 'staging'), []);
  assert.deepEqual(validateEnv(validEnv('production'), 'production'), []);
  assert.equal(validateEnv({}, 'staging').length, REQUIRED_KEYS.length);
  for (const dsn of ['SENTRY_DSN_WEB', 'SENTRY_DSN_MOBILE', 'SENTRY_DSN_API']) {
    assert.deepEqual(validateEnv({ ...validEnv(), [dsn]: '' }, 'staging'), [`${dsn}: required`]);
    assert.match(validateEnv({ ...validEnv(), [dsn]: 'not-a-dsn' }, 'staging')[0], new RegExp(`^${dsn}: expected a valid URL`));
  }
});

test('Env isolation rejects wrong mode, production endpoints, weak auth, and conflicts without quoting values', () => {
  const env = {
    ...validEnv(), STRIPE_SECRET_KEY: ['sk', 'live', 'NotARealKey'].join('_'), STRIPE_PUBLISHABLE_KEY: 'pk_live_NotARealKey',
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

test('Env validator accepts optional ECS origins and checks AWS and Twilio formats offline', () => {
  const good = { ...validEnv(), ...parseEnvFile('ALLOWED_ORIGINS=https://staging.example,https://sandbox.example:8443') };
  assert.deepEqual(validateEnv(good), []);
  assert.ok(!REQUIRED_KEYS.includes('ALLOWED_ORIGINS'));
  for (const [key, value] of Object.entries({
    ALLOWED_ORIGINS: 'https://staging.example/api,',
    AWS_REGION: 'not-a-region',
    SQS_AI_COACH_QUEUE_URL: 'https://sqs.us-west-1.amazonaws.com/111111111111/courtside-staging',
    S3_UPLOADS_BUCKET: 'BAD BUCKET',
    TWILIO_ACCOUNT_SID: 'AC-not-a-sid',
    TWILIO_FROM_NUMBER: '202-555-0100'
  })) {
    const errors = validateEnv({ ...good, [key]: value });
    assert.ok(errors.some((error) => error.startsWith(key + ':')));
    assert.ok(errors.every((error) => !error.includes(value)));
  }
});

test('Env validator rejects nonexistent AWS regions even when the queue endpoint matches', () => {
  const envFor = (region) => ({
    ...validEnv(),
    AWS_REGION: region,
    SQS_AI_COACH_QUEUE_URL: `https://sqs.${region}.amazonaws.com${region.startsWith('cn-') ? '.cn' : ''}/111111111111/courtside-staging`
  });
  assert.deepEqual(validateEnv(envFor('eu-central-2')), []);
  assert.deepEqual(validateEnv(envFor('cn-northwest-1')), []);
  assert.deepEqual(validateEnv(envFor('us-nonexistent-1')), ['AWS_REGION: expected a supported AWS region']);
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
  writeFileSync(file, valid + '\nSTRIPE_SECRET_KEY="' + ['sk', 'live', 'FakeButMustNotPrint'].join('_'));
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

test('Spend tracker requires both AI token counts and accepts explicit zeros', () => {
  const ledger = json('spend/sample-weekly-spend.json');
  const accountRows = ledger.ai.slice();
  const rowIndex = accountRows.findIndex(({ account }) => account === 'staging');
  for (const key of ['inputTokens', 'outputTokens']) {
    const row = { ...accountRows[rowIndex] };
    delete row[key];
    const ai = accountRows.with(rowIndex, row);
    assert.throws(() => buildSpendReport({ ...ledger, ai }), new RegExp(`Invalid quantity for ${key}`));
    assert.throws(() => buildSpendReport({ ...ledger, ai: accountRows.with(rowIndex, { ...row, [key]: null }) }),
      new RegExp(`Invalid quantity for ${key}`));
  }
  const { date, account, model } = accountRows[rowIndex];
  const report = buildSpendReport({ ...ledger, ai: accountRows.with(rowIndex, { date, account, model, inputTokens: 0, outputTokens: 0, clips: 0 }) });
  assert.equal(report.global.weekly.aiUsd, 0);
});

test('Spend tracker requires explicit non-negative integer counts for clip-priced models', () => {
  const { aiRates } = json('spend/sample-weekly-spend.json');
  const { usdPerClip, ...tokenRate } = aiRates['synthetic-anthropic-model'];
  const usage = { inputTokens: 0, outputTokens: 0 };
  const clipRate = { ...tokenRate, usdPerClip };
  assert.throws(() => aiUsageCost(usage, clipRate), /Invalid quantity for clips/);
  for (const clips of [null, -1, 0.5, '0']) {
    assert.throws(() => aiUsageCost({ ...usage, clips }, clipRate), /Invalid quantity for clips/);
  }
  assert.equal(aiUsageCost({ ...usage, clips: 0 }, clipRate), 0);
  assert.equal(aiUsageCost({ ...usage, clips: 2 }, clipRate), 2 * usdPerClip);
  assert.equal(aiUsageCost(usage, tokenRate), 0);
  assert.equal(aiUsageCost(usage, { ...tokenRate, usdPerClip: 0 }), 0);
  assert.throws(() => aiUsageCost({ ...usage, clips: 2 }, tokenRate), /Invalid amount for usdPerClip/);
});

test('Spend tracker rejects missing AI usage reports and accounts rather than showing zero spend', (t) => {
  const ledger = json('spend/sample-weekly-spend.json');
  for (const ai of [undefined, null, [], ledger.ai.filter(({ account }) => account !== 'staging')]) {
    assert.throws(() => buildSpendReport({ ...ledger, ai }), /Missing AI usage/);
  }
  assert.throws(() => buildSpendReport({ ...ledger, ai: ledger.ai.map((row) => ({ ...row, date: ledger.coverageStart })) }),
    /Missing AI usage/);
  const dir = mkdtempSync(join(tmpdir(), 'foundation-spend-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, 'missing-ai.json');
  writeFileSync(input, JSON.stringify({ ...ledger, ai: [] }));
  const result = cli('spend/weekly-spend-tracker.mjs', ['--input', input]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Missing AI usage/);
  assert.equal(result.stdout, '');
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
  ledger.ai = Object.keys(ledger.budgets.accounts).flatMap((account) => ['2026-06-29', '2026-07-01'].map((date) => ({
    date, account, model: 'synthetic-anthropic-model', inputTokens: 0, outputTokens: 0, clips: 0
  })));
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
