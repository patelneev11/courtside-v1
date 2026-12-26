import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { auditWorkspaces, formatReconciliationPlan } from '../release/reconcile-lockfile.mjs';
import { buildSentryCommands, runSentryRelease, validateReleaseConfig } from '../sentry/release.mjs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const run = (path, flags, options = {}) => spawnSync(
  process.execPath, [fileURLToPath(new URL(path, import.meta.url)), ...flags],
  { encoding: 'utf8', ...options },
);

function section(yaml, indent, key) {
  const lines = yaml.split('\n');
  const start = lines.findIndex((line) => line.startsWith(`${' '.repeat(indent)}${key}:`));
  assert.ok(start !== -1, `missing YAML key: ${key}`);
  const end = lines.findIndex((line, index) => index > start && line.trim() && line.search(/\S/) <= indent);
  return lines.slice(start + 1, end === -1 ? undefined : end).join('\n');
}

test('staging deploy is manual, dry-run by default, serialized and scoped by target', () => {
  const workflow = read('../../.github/workflows/deploy-staging.yml');
  const triggers = section(workflow, 0, 'on');
  assert.deepEqual([...triggers.matchAll(/^ {2}(\w+):/gm)].map((match) => match[1]), ['workflow_dispatch']);
  assert.match(triggers, /dry_run:\n +type: boolean\n +default: true/);
  assert.match(triggers, /options: \[all, api, web, ai-coach\]/);
  assert.match(triggers, /default: all/);
  assert.match(workflow, /inputs\.image_tag \|\| github\.sha/);
  assert.match(section(workflow, 0, 'concurrency'), /group: deploy-staging\n  cancel-in-progress: false/);
  assert.equal(section(workflow, 0, 'permissions').trim(), 'contents: read');
  const jobs = section(workflow, 0, 'jobs');
  for (const [target, sourcePath, smokePath] of [
    ['api', 'services/api', '/api/v1/health'],
    ['web', 'apps/web', '/sign-in'],
    ['ai-coach', 'packages/ai-coach', '""'],
  ]) {
    const job = section(jobs, 2, `deploy-${target}`);
    assert.ok(job.includes(`inputs.target == 'all' || inputs.target == '${target}'`));
    assert.ok(job.includes('environment: staging'));
    assert.ok(job.includes(`SOURCE_PATH: ${sourcePath}`));
    assert.ok(job.includes(`SMOKE_PATH: ${smokePath}`));
    assert.match(job, target === 'api' ? /permissions: &deploy-permissions/ : /permissions: \*deploy-permissions/);
  }
  assert.equal(section(jobs, 4, 'permissions').trim(), 'contents: read\n      id-token: write');
  assert.match(jobs, /if: \$\{\{ !inputs\.dry_run \}\}\n +uses: aws-actions\/configure-aws-credentials/);
  assert.match(jobs, /Roll out prebuilt Fargate image and smoke test\n +if: \$\{\{ !inputs\.dry_run \}\}/);
  const release = section(jobs, 2, 'sentry-release');
  assert.match(release, /needs: \[deploy-api, deploy-web, deploy-ai-coach\]/);
  assert.match(release, /uses: \.\/\.github\/workflows\/sentry-release\.yml/);
  assert.match(release, /environment: staging/);
  assert.doesNotMatch(workflow, /production/);
});

test('staging preflight rejects tags that cannot start a Sentry release version', () => {
  const job = section(read('../../.github/workflows/deploy-staging.yml'), 2, 'deploy-api');
  const input = section(job, 8, 'run');
  const preflight = (tag) => spawnSync('bash', ['-e', '-o', 'pipefail'], {
    input,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, DRY_RUN: 'true', IMAGE_TAG: tag, COMPONENT: 'api', SOURCE_PATH: 'services/api' },
  });
  for (const tag of ['_staging', '.staging', '-staging']) {
    const invalid = preflight(tag);
    assert.equal(invalid.status, 1, invalid.error);
    assert.match(invalid.stdout, /Invalid ECR image tag/);
    assert.doesNotMatch(invalid.stdout, /Assume AWS/);
  }
  const valid = preflight('staging_1.0-rc1');
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /courtside-api:staging_1\.0-rc1/);
});

test('staging records Sentry deploys only for the selected API and web targets', () => {
  const release = section(read('../../.github/workflows/deploy-staging.yml'), 2, 'sentry-release');
  assert.match(release, /if: \$\{\{ inputs\.target != 'ai-coach' &&/);
  assert.match(release, /projects: \$\{\{ inputs\.target == 'all' && 'courtside-web,courtside-api' \|\| inputs\.target == 'web' && 'courtside-web' \|\| 'courtside-api' \}\}/);
  assert.doesNotMatch(release, /courtside-mobile/);
});

test('Sentry is callable and manually dispatchable, staging-only, and defaults to dry-run', () => {
  const workflow = read('../../.github/workflows/sentry-release.yml');
  const triggers = section(workflow, 0, 'on');
  assert.deepEqual([...triggers.matchAll(/^ {2}(\w+):/gm)].map((match) => match[1]),
    ['workflow_dispatch', 'workflow_call']);
  for (const trigger of ['workflow_dispatch', 'workflow_call']) {
    const inputs = section(section(triggers, 2, trigger), 4, 'inputs');
    assert.match(inputs, /dry_run:\n +type: boolean\n +default: true/);
    assert.match(inputs, /default: courtside-web,courtside-api,courtside-mobile/);
  }
  assert.equal(section(workflow, 0, 'permissions').trim(), 'contents: read');
  assert.match(workflow, /environment: staging/);
  assert.match(workflow, /node infra\/sentry\/release\.mjs .* --dry-run/);
  assert.doesNotMatch(workflow, /production|allow-production|id-token: write/);
});

test('staging asks Sentry to skip commit association for an explicit non-head image tag', () => {
  const deploy = section(read('../../.github/workflows/deploy-staging.yml'), 2, 'sentry-release');
  assert.match(deploy, /skip_commits: \$\{\{ inputs\.image_tag != '' && inputs\.image_tag != github\.sha \}\}/);
  const workflow = read('../../.github/workflows/sentry-release.yml');
  for (const trigger of ['workflow_dispatch', 'workflow_call']) {
    const inputs = section(section(workflow, 0, 'on'), 2, trigger);
    assert.match(inputs, /skip_commits:\n +type: boolean\n +default: false/);
  }
  assert.match(workflow, /SKIP_COMMITS: \$\{\{ inputs\.skip_commits \}\}/);
  assert.match(workflow, /if \[\[ "\$SKIP_COMMITS" == "true" \]\]; then\n +args\+=\(--skip-commits\)/);
});

test('EAS profiles are credential-free and production has no automatic submission', () => {
  const config = JSON.parse(read('../../apps/mobile/eas.json'));
  assert.match(config.cli.version, /\d/);
  assert.deepEqual(config.build, {
    development: { developmentClient: true, distribution: 'internal', env: { APP_ENV: 'development' } },
    preview: { distribution: 'internal', env: { APP_ENV: 'staging' } },
    production: { autoIncrement: true, env: { APP_ENV: 'production' } },
  });
  assert.deepEqual(Object.keys(config).sort(), ['build', 'cli']);
});

const releaseFlags = (flags) => run('../sentry/release.mjs', flags, { env: {} });
const version = 'abc123';
const config = { version, projects: 'courtside-web,courtside-api', dryRun: true };

test('Sentry dry-run exposes exact commands without needing or invoking the CLI', () => {
  const commands = buildSentryCommands(config);
  assert.equal(commands[0].join(' '), 'sentry-cli releases -p courtside-web -p courtside-api new abc123');
  assert.deepEqual(commands.slice(1).map((command) => command.slice(command.indexOf('releases') + 1).join(' ')), [
    '-p courtside-web -p courtside-api set-commits abc123 --auto',
    '-p courtside-web files abc123 upload-sourcemaps apps/web/.next',
    '-p courtside-api files abc123 upload-sourcemaps services/api/dist',
    '-p courtside-web -p courtside-api finalize abc123',
    '-p courtside-web -p courtside-api deploys abc123 new -e staging',
  ]);
  assert.deepEqual(runSentryRelease(config, { execute: () => assert.fail('unexpected execute') }), { commands, skipped: [] });
  const cli = releaseFlags(['--env', 'staging', '--version', version, '--projects', config.projects, '--dry-run', '--json']);
  assert.equal(cli.status, 0, cli.stderr);
  assert.deepEqual(JSON.parse(cli.stdout), { commands, skipped: [] });
});

test('Sentry skip-commits retains every other release operation', () => {
  const commands = buildSentryCommands({ ...config, skipCommits: true });
  assert.deepEqual(commands, buildSentryCommands(config).filter((command) => !command.includes('set-commits')));
  const cli = releaseFlags(['--version', version, '--projects', config.projects, '--dry-run', '--skip-commits', '--json']);
  assert.equal(cli.status, 0, cli.stderr);
  assert.deepEqual(JSON.parse(cli.stdout).commands, commands);
});

test('Sentry validates project, version, and production opt-in', () => {
  assert.deepEqual(validateReleaseConfig({ version }).projects, ['courtside-web', 'courtside-api', 'courtside-mobile']);
  assert.throws(() => validateReleaseConfig({ version, projects: '' }), /Unknown Sentry project/);
  const unknown = releaseFlags(['--version', version, '--projects', 'unknown', '--dry-run']);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Unknown Sentry project/);
  const empty = releaseFlags(['--dry-run']);
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /--version/);
  const prodFlags = ['--env', 'production', '--version', version, '--dry-run'];
  const prod = releaseFlags(prodFlags);
  assert.equal(prod.status, 1);
  assert.match(prod.stderr, /--allow-production/);
  const allowed = releaseFlags([...prodFlags, '--allow-production']);
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.match(allowed.stdout, /deploys abc123 new -e production/);
});

test('Sentry live is credential-gated and runs only available sourcemap uploads', () => {
  const missing = releaseFlags(['--version', version]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /requires: SENTRY_AUTH_TOKEN, SENTRY_ORG/);
  const env = { SENTRY_AUTH_TOKEN: 'stub-token', SENTRY_ORG: 'stub-org' };
  const executed = [];
  const live = runSentryRelease({ ...config, dryRun: false }, {
    env,
    execute: (command) => executed.push(command),
    hasDirectory: (path) => path !== 'services/api/dist',
  });
  assert.deepEqual(live.skipped, ['services/api/dist']);
  assert.deepEqual(executed, live.commands.filter((command) => command.at(-1) !== 'services/api/dist'));
});

const manifest = { workspaces: ['packages/*'] };
const workspaces = [
  { path: 'packages/app', manifest: { name: '@courtside/app', version: '0.1.0', dependencies: { '@courtside/ui': '0.1.0' } } },
  { path: 'packages/ui', manifest: { name: '@courtside/ui', version: '0.1.0' } },
];
const lockfile = {
  lockfileVersion: 3,
  packages: {
    '': manifest,
    ...Object.fromEntries(workspaces.flatMap(({ path, manifest: pkg }) => [
      [path, pkg],
      [`node_modules/${pkg.name}`, { resolved: path, link: true }],
    ])),
  },
};
const clean = { manifest, lockfile, workspaces, nestedLockfiles: [] };

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'courtside-workspaces-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, data) => {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify(data));
  };
  put('package.json', manifest);
  put('package-lock.json', lockfile);
  for (const workspace of workspaces) put(`${workspace.path}/package.json`, workspace.manifest);
  return { put, reconcile: (...flags) => run('../release/reconcile-lockfile.mjs', ['--root', root, ...flags]) };
}

test('workspace audit accepts a clean manifest, empty matches and pinned npm', (t) => {
  assert.deepEqual(auditWorkspaces(clean), { ok: true, issues: [], nestedLockfiles: [] });
  assert.equal(auditWorkspaces({ ...clean, workspaces: [], lockfile: { ...lockfile, packages: { '': manifest } } }).ok, true);
  const { reconcile } = fixture(t);
  const cli = reconcile('--check', '--json');
  assert.equal(cli.status, 0, cli.stderr || cli.stdout);
  assert.deepEqual(JSON.parse(cli.stdout),
    { ok: true, issues: [], nestedLockfiles: [], expectedNpm: '10.8.3', actualNpm: '10.8.3' });
});

test('workspace audit flags lockfile version, stale links and internal version drift', () => {
  const versionIssues = auditWorkspaces({ ...clean, lockfile: { lockfileVersion: 2 } }).issues;
  assert.match(versionIssues[0], /lockfileVersion 3/);
  const stale = auditWorkspaces({ ...clean, lockfile: { ...lockfile, packages: { '': manifest } } });
  assert.match(stale.issues.join('\n'), /missing or stale workspace link/);
  const app = { ...workspaces[0].manifest, dependencies: { '@courtside/ui': '^0.2.0', '@courtside/missing': '0.1.0' } };
  const drift = auditWorkspaces({ ...clean, workspaces: [{ path: 'packages/app', manifest: app }, workspaces[1]] });
  assert.match(drift.issues.join('\n'), /does not match local version 0\.1\.0/);
  assert.match(drift.issues.join('\n'), /no versioned local workspace/);
  app.dependencies = { '@courtside/ui': '^0.1.0' };
  assert.equal(auditWorkspaces({ ...clean, workspaces: [{ path: 'packages/app', manifest: app }, workspaces[1]] }).ok, true);
});

test('workspace audit rejects links to removed workspaces that remain in the root lockfile', (t) => {
  const removed = { name: '@courtside/removed', version: '0.1.0' };
  const staleLockfile = {
    ...lockfile,
    packages: {
      ...lockfile.packages,
      'packages/removed': removed,
      'node_modules/@courtside/removed': { link: true, resolved: 'packages/removed' },
    },
  };
  const { put, reconcile } = fixture(t);
  put('package-lock.json', staleLockfile);
  const checked = reconcile('--check', '--json');
  assert.equal(checked.status, 1, checked.stderr || checked.stdout);
  assert.deepEqual(JSON.parse(checked.stdout).issues, [
    'Root package-lock.json has a stale workspace link: node_modules/@courtside/removed -> packages/removed.',
  ]);
});

test('workspace CLI reports stray lockfiles and duplicate names, and prints a read-only plan', (t) => {
  const { put, reconcile } = fixture(t);
  put('packages/app/package-lock.json', {});
  put('packages/app/node_modules/package-lock.json', {});
  put('packages/duplicate/package.json', workspaces[0].manifest);
  const checked = reconcile('--check', '--json');
  assert.equal(checked.status, 1);
  const result = JSON.parse(checked.stdout);
  assert.deepEqual(result.nestedLockfiles, ['packages/app/package-lock.json']);
  assert.match(result.issues.join('\n'), /Duplicate workspace name @courtside\/app/);
  const plan = reconcile('--plan', '--expected-npm', '10.8.3');
  assert.equal(plan.status, 0, plan.stderr);
  assert.equal(plan.stdout.trim(), formatReconciliationPlan(result));
  assert.match(plan.stdout, /10\.8\.3/);
  assert.match(plan.stdout, /rm -- 'packages\/app\/package-lock\.json'/);
  assert.match(plan.stdout, /npm ci/);
  const mismatch = reconcile('--check', '--expected-npm', '1.0.0');
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stderr, /Expected npm 1\.0\.0; found 10\.8\.3/);
});
