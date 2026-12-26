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
  assert.match(workflow, /inputs\.release_version \|\| github\.sha/);
  assert.doesNotMatch(workflow, /image_tag|imageTag=/);
  assert.match(section(workflow, 0, 'concurrency'), /group: deploy-staging\n  cancel-in-progress: false/);
  assert.equal(section(workflow, 0, 'permissions').trim(), 'contents: read');
  const jobs = section(workflow, 0, 'jobs');
  for (const [target, sourcePath, smokePath, digest] of [
    ['api', 'services/api', '/api/v1/health', 'api_digest'],
    ['web', 'apps/web', '/sign-in', 'web_digest'],
    ['ai-coach', 'packages/ai-coach', '""', 'worker_digest'],
  ]) {
    const job = section(jobs, 2, `deploy-${target}`);
    assert.ok(job.includes(`inputs.target == 'all' || inputs.target == '${target}'`));
    assert.ok(job.includes('environment: staging'));
    assert.ok(job.includes(`SOURCE_PATH: ${sourcePath}`));
    assert.ok(job.includes(`SMOKE_PATH: ${smokePath}`));
    assert.ok(job.includes('needs: validate-dispatch'));
    assert.ok(job.includes(`needs.validate-dispatch.outputs.${digest}`));
    assert.match(job, target === 'api' ? /permissions: &deploy-permissions/ : /permissions: \*deploy-permissions/);
  }
  assert.equal(section(section(jobs, 2, 'deploy-api'), 4, 'permissions').trim(), 'contents: read\n      id-token: write');
  assert.match(jobs, /if: \$\{\{ !inputs\.dry_run \}\}\n +uses: aws-actions\/configure-aws-credentials/);
  assert.match(jobs, /Roll out prebuilt Fargate image and smoke test\n +if: \$\{\{ !inputs\.dry_run \}\}/);
  assert.match(jobs, /ecr describe-images .*--image-ids "imageDigest=\$IMAGE_DIGEST"/);
  assert.match(jobs, /image="\$ECR_REGISTRY\/\$repository@\$IMAGE_DIGEST"/);
  assert.match(jobs, /Previous ECS task definition: %s\\nNew ECS task definition: %s\\n' "\$current" "\$revision"/);
  const release = section(jobs, 2, 'sentry-release');
  assert.match(release, /needs: \[deploy-api, deploy-web, deploy-ai-coach\]/);
  assert.match(release, /uses: \.\/\.github\/workflows\/sentry-release\.yml/);
  assert.match(release, /environment: staging/);
  for (const secret of ['SENTRY_AUTH_TOKEN', 'SENTRY_ORG']) {
    assert.ok(section(release, 4, 'secrets').includes(`${secret}: \${{ secrets.${secret} }}`));
  }
  assert.doesNotMatch(workflow, /production/);
});

test('staging preflight normalizes immutable digests and rejects tags or incomplete live inputs', (t) => {
  const job = section(read('../../.github/workflows/deploy-staging.yml'), 2, 'validate-dispatch');
  const root = mkdtempSync(join(tmpdir(), 'courtside-digests-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const output = join(root, 'output');
  const digest = `sha256:${'a'.repeat(64)}`;
  const preflight = (overrides) => {
    writeFileSync(output, '');
    const result = spawnSync('bash', ['-e', '-o', 'pipefail'], {
      input: section(job, 8, 'run'),
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH, TARGET: 'api', DRY_RUN: 'true', API_DIGEST: digest,
        WEB_DIGEST: '', WORKER_DIGEST: '', RELEASE_VERSION: 'staging_1.0-rc1',
        SOURCEMAPS_ARTIFACT: '', SOURCEMAPS_RUN_ID: '', GITHUB_OUTPUT: output, GITHUB_REF: 'refs/heads/main', ...overrides,
      },
    });
    return { ...result, outputs: readFileSync(output, 'utf8') };
  };
  assert.equal(preflight({ API_DIGEST: `@${digest}` }).outputs, `api_digest=${digest}\n`);
  assert.equal(preflight({ TARGET: 'all', API_DIGEST: '', WEB_DIGEST: '', WORKER_DIGEST: '' }).outputs,
    ['api', 'web', 'worker'].map((name) => `${name}_digest=sha256:${'0'.repeat(64)}\n`).join(''));
  for (const tag of ['_staging', '.staging', '-staging', 'latest', 'sha256:abc']) {
    const invalid = preflight({ API_DIGEST: tag });
    assert.equal(invalid.status, 1, invalid.error);
    assert.match(invalid.stdout, /reviewed sha256 image digest/);
    assert.doesNotMatch(invalid.stdout, /Assume AWS/);
  }
  assert.match(preflight({ DRY_RUN: 'false', TARGET: 'all' }).stdout, /required for web/);
  assert.match(preflight({ DRY_RUN: 'false' }).stdout, /require a sourcemaps artifact/);
  assert.match(preflight({ DRY_RUN: 'false', GITHUB_REF: 'refs/heads/topic' }).stdout, /must run from main/);
  assert.match(preflight({ RELEASE_VERSION: '_staging' }).stdout, /Invalid Sentry release version/);
  const valid = preflight({ DRY_RUN: 'false', SOURCEMAPS_ARTIFACT: 'build-maps', SOURCEMAPS_RUN_ID: '42' });
  assert.equal(valid.status, 0, valid.stderr);
  assert.equal(valid.outputs, `api_digest=${digest}\n`);
});

test('staging records Sentry deploys only for the selected API and web targets', () => {
  const workflow = read('../../.github/workflows/deploy-staging.yml');
  const release = section(workflow, 2, 'sentry-release');
  assert.match(release, /if: \$\{\{ inputs\.target != 'ai-coach' &&/);
  assert.match(release, /projects: \*staging-projects/);
  assert.match(workflow, /PROJECTS: &staging-projects \$\{\{ inputs\.target == 'all' && 'courtside-web,courtside-api' \|\| inputs\.target == 'web' && 'courtside-web' \|\| 'courtside-api' \}\}/);
  assert.doesNotMatch(release, /courtside-mobile/);
});

test('live Sentry artifact download and selected map checks gate every ECS rollout', (t) => {
  const workflow = read('../../.github/workflows/deploy-staging.yml');
  const job = section(workflow, 2, 'validate-dispatch');
  const [download, verify] = job.split('- name: Verify required build sourcemaps');
  assert.match(download, /Download build sourcemaps before deployment\n +if: \$\{\{ !inputs\.dry_run && inputs\.target != 'ai-coach' \}\}\n +uses: actions\/download-artifact@/);
  assert.match(verify, /if: \$\{\{ !inputs\.dry_run && inputs\.target != 'ai-coach' \}\}/);
  const root = mkdtempSync(join(tmpdir(), 'courtside-artifact-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const preflight = (projects) => spawnSync('bash', ['-e', '-o', 'pipefail'], {
    cwd: fileURLToPath(new URL('../../', import.meta.url)),
    input: section(verify, 8, 'run'),
    encoding: 'utf8',
    env: { PATH: process.env.PATH, PROJECTS: projects, RELEASE_VERSION: 'abc123', RUNNER_TEMP: root },
  });
  for (const [pathname, projects] of [
    ['services/api/dist', 'courtside-api'],
    ['apps/web/.next', 'courtside-web,courtside-api'],
  ]) {
    const invalid = preflight(projects);
    assert.equal(invalid.status, 1, invalid.error);
    assert.match(invalid.stderr, /Missing Sentry sourcemaps/);
    assert.ok(invalid.stderr.includes(pathname));
    const directory = join(root, 'sentry-sourcemaps', pathname);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'part.js.map'), '{}');
    const valid = preflight(projects);
    assert.equal(valid.status, 0, valid.stderr);
  }
});

test('CI runs both release suites and gates on the lockfile audit', () => {
  const workflow = read('../../.github/workflows/ci.yml');
  const readiness = section(workflow, 2, 'release-readiness');
  assert.match(readiness, /run: node infra\/scripts\/test-infra\.mjs/);
  assert.match(readiness, /run: node infra\/scripts\/test-staging-release\.mjs/);
  assert.match(readiness, /run: node infra\/release\/reconcile-lockfile\.mjs --check/);
});

test('Sentry is callable and manually dispatchable, staging-only, and defaults to dry-run', () => {
  const workflow = read('../../.github/workflows/sentry-release.yml');
  const triggers = section(workflow, 0, 'on');
  assert.deepEqual([...triggers.matchAll(/^ {2}(\w+):/gm)].map((match) => match[1]),
    ['workflow_dispatch', 'workflow_call']);
  for (const trigger of ['workflow_dispatch', 'workflow_call']) {
    const inputs = section(section(triggers, 2, trigger), 4, 'inputs');
    assert.match(inputs, /dry_run:\n +type: boolean\n +default: true/);
    const projects = section(inputs, 6, 'projects');
    assert.match(projects, /type: string/);
    assert.match(projects, /required: true/);
    assert.doesNotMatch(projects, /default:/);
  }
  assert.equal(section(workflow, 0, 'permissions').trim(), 'actions: read\n  contents: read');
  assert.match(workflow, /environment: staging/);
  assert.match(workflow, /node infra\/sentry\/release\.mjs .* --dry-run/);
  assert.match(workflow, /if: \$\{\{ !inputs\.dry_run \}\}\n +uses: actions\/download-artifact@/);
  assert.match(workflow, /run-id: \$\{\{ inputs\.sourcemaps_run_id \}\}/);
  assert.match(workflow, /--sourcemaps-root "\$RUNNER_TEMP\/sentry-sourcemaps"/);
  assert.doesNotMatch(workflow, /--allow-missing-sourcemaps/);
  const secrets = section(section(triggers, 2, 'workflow_call'), 4, 'secrets');
  assert.match(secrets, /SENTRY_AUTH_TOKEN:\n +required: false/);
  assert.match(secrets, /SENTRY_ORG:\n +required: false/);
  assert.doesNotMatch(workflow, /production|allow-production|id-token: write/);
});

test('staging asks Sentry to skip commit association for an explicit non-head release version', () => {
  const deploy = section(read('../../.github/workflows/deploy-staging.yml'), 2, 'sentry-release');
  assert.match(deploy, /skip_commits: \$\{\{ inputs\.release_version != '' && inputs\.release_version != github\.sha \}\}/);
  const workflow = read('../../.github/workflows/sentry-release.yml');
  for (const trigger of ['workflow_dispatch', 'workflow_call']) {
    const inputs = section(section(workflow, 0, 'on'), 2, trigger);
    assert.match(inputs, /skip_commits:\n +type: boolean\n +default: false/);
  }
  assert.match(workflow, /SKIP_COMMITS: \$\{\{ inputs\.skip_commits \}\}/);
  assert.match(workflow, /if \[\[ "\$SKIP_COMMITS" == "true" \]\]; then\n +args\+=\(--skip-commits\)/);
});

test('EAS profiles are credential-free and production has no automatic submission', () => {
  const config = JSON.parse(read('../mobile/eas.json'));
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
  assert.deepEqual(runSentryRelease(config, { execute: () => assert.fail('unexpected execute') }), commands);
  const cli = releaseFlags(['--env', 'staging', '--version', version, '--projects', config.projects, '--dry-run']);
  assert.equal(cli.status, 0, cli.stderr);
  assert.deepEqual(cli.stdout.trim().split('\n'), commands.map((command) => command.join(' ')));
});

test('Sentry skip-commits retains every other release operation', () => {
  const commands = buildSentryCommands({ ...config, skipCommits: true });
  assert.deepEqual(commands, buildSentryCommands(config).filter((command) => !command.includes('set-commits')));
  const cli = releaseFlags(['--version', version, '--projects', config.projects, '--dry-run', '--skip-commits']);
  assert.equal(cli.status, 0, cli.stderr);
  assert.deepEqual(cli.stdout.trim().split('\n'), commands.map((command) => command.join(' ')));
});

test('Sentry validates configured projects and versions and only permits staging', () => {
  const sentry = JSON.parse(read('../sentry/config.json'));
  const projects = sentry.projects.map(({ slug }) => slug);
  assert.deepEqual(validateReleaseConfig({ version, projects: projects.join(',') }).projects, projects);
  const unknown = releaseFlags(['--version', version, '--projects', 'unknown', '--dry-run']);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Unknown Sentry project/);
  const empty = releaseFlags(['--dry-run']);
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /--version/);
  const prodFlags = ['--env', 'production', '--version', version, '--dry-run'];
  const prod = releaseFlags(prodFlags);
  assert.equal(prod.status, 1);
  assert.match(prod.stderr, /Only staging is supported/);
  for (const flag of ['--allow-production', '--json']) {
    const removed = releaseFlags(['--version', version, '--dry-run', flag]);
    assert.equal(removed.status, 1);
    assert.match(removed.stderr, /Unknown option/);
  }
});

test('Sentry rejects omitted or blank project selections before planning or making a release', () => {
  for (const projects of [undefined, '', '  ']) {
    assert.throws(() => validateReleaseConfig({ version, projects }), /--projects is required/);
    for (const mode of [[], ['--dry-run']]) {
      const selection = projects === undefined ? [] : ['--projects', projects];
      const cli = releaseFlags(['--version', version, ...selection, ...mode]);
      assert.equal(cli.status, 1);
      assert.match(cli.stderr, /--projects is required/);
      assert.equal(cli.stdout, '');
    }
  }
});

test('Sentry live is credential-gated and fails before mutations without selected sourcemaps', () => {
  const missing = releaseFlags(['--version', version, '--projects', config.projects]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /requires: SENTRY_AUTH_TOKEN, SENTRY_ORG/);
  const env = { SENTRY_AUTH_TOKEN: 'stub-token', SENTRY_ORG: 'stub-org' };
  const execute = [];
  const options = {
    env,
    execute: (command) => execute.push(command),
    hasSourcemaps: (path) => path === 'build/apps/web/.next',
  };
  const liveConfig = { ...config, dryRun: false, sourcemapsRoot: 'build' };
  assert.throws(() => runSentryRelease(liveConfig, options), /Missing Sentry sourcemaps: build\/services\/api\/dist/);
  assert.deepEqual(execute, []);
  const live = runSentryRelease({ ...liveConfig, projects: 'courtside-web' }, options);
  assert.deepEqual(execute, live);
  assert.ok(live.some((command) => command.at(-1) === 'build/apps/web/.next'));
});

test('Sentry CLI rejects a sourcemap directory without .map files before invoking sentry-cli', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'courtside-sourcemaps-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, 'services', 'api', 'dist');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'server.js'), '');
  const cli = run('../sentry/release.mjs', ['--version', version, '--projects', 'courtside-api', '--sourcemaps-root', root],
    { env: { SENTRY_AUTH_TOKEN: 'stub-token', SENTRY_ORG: 'stub-org' } });
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /Missing Sentry sourcemaps/);
  assert.doesNotMatch(cli.stderr, /sentry-cli is not installed/);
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
  assert.deepEqual(auditWorkspaces(clean), { ok: true, issues: [], notes: [], nestedLockfiles: [] });
  assert.equal(auditWorkspaces({ ...clean, workspaces: [], lockfile: { ...lockfile, packages: { '': manifest } } }).ok, true);
  const { reconcile } = fixture(t);
  const cli = reconcile('--check', '--json');
  assert.equal(cli.status, 0, cli.stderr || cli.stdout);
  assert.deepEqual(JSON.parse(cli.stdout),
    { ok: true, issues: [], notes: [], nestedLockfiles: [], expectedNpm: '10.8.3', actualNpm: '10.8.3' });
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
  const matching = { ...lockfile, packages: { ...lockfile.packages, 'packages/app': app } };
  assert.equal(auditWorkspaces({ ...clean, lockfile: matching, workspaces: [{ path: 'packages/app', manifest: app }, workspaces[1]] }).ok, true);
});

test('workspace audit reports dependency version drift in all four manifest fields', (t) => {
  const { put, reconcile } = fixture(t);
  const locked = {
    ...workspaces[0].manifest,
    dependencies: { ...workspaces[0].manifest.dependencies, external: '1.0.0' },
    devDependencies: { 'dev-tool': '^1.0.0' },
    peerDependencies: { peer: '~1.0.0' },
    optionalDependencies: { optional: '1.0.0' },
  };
  put('package-lock.json', { ...lockfile, packages: { ...lockfile.packages, 'packages/app': locked } });
  put('packages/app/package.json', {
    ...locked,
    dependencies: { ...locked.dependencies, external: '2.0.0' },
    devDependencies: { 'dev-tool': '^2.0.0' },
    peerDependencies: { peer: '~2.0.0' },
    optionalDependencies: {},
  });
  const result = reconcile('--check', '--json');
  assert.equal(result.status, 1, result.stderr || result.stdout);
  assert.deepEqual(JSON.parse(result.stdout).issues, [
    'packages/app dependencies: external is 2.0.0 in package.json, 1.0.0 in package-lock.json.',
    'packages/app devDependencies: dev-tool is ^2.0.0 in package.json, ^1.0.0 in package-lock.json.',
    'packages/app optionalDependencies: optional is (absent) in package.json, 1.0.0 in package-lock.json.',
    'packages/app peerDependencies: peer is ~2.0.0 in package.json, ~1.0.0 in package-lock.json.',
  ]);
});

test('workspace audit leaves standalone E2E lockfiles out of the cleanup plan', (t) => {
  const { put, reconcile } = fixture(t);
  put('tests/e2e/package.json', { name: 'standalone-e2e' });
  put('tests/e2e/package-lock.json', {});
  const checked = reconcile('--check', '--json');
  assert.equal(checked.status, 0, checked.stderr || checked.stdout);
  const note = 'Standalone lockfile outside root workspaces: tests/e2e/package-lock.json';
  assert.deepEqual(JSON.parse(checked.stdout).notes, [note]);
  const planned = reconcile('--plan');
  assert.equal(planned.status, 0, planned.stderr);
  assert.ok(planned.stdout.includes(`# ${note}\n`));
  assert.doesNotMatch(planned.stdout, /rm --/);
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
