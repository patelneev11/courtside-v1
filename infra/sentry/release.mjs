import { spawnSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import sentry from './config.json' with { type: 'json' };

const directoriesByPlatform = {
  'javascript-nextjs': 'apps/web/.next',
  node: 'services/api/dist',
  'react-native': 'apps/mobile/dist',
};
const sourcemapDirectories = new Map(sentry.projects.map(({ slug, platform }) => [slug, directoriesByPlatform[platform]]));
const containsSourcemaps = (path) => globSync('**/*.map', { cwd: path, withFileTypes: true })
  .some((entry) => entry.isFile());
const sourcemapPath = (config, project) => join(config.sourcemapsRoot ?? '.', sourcemapDirectories.get(project));

export function validateReleaseConfig({
  environment = 'staging', version, projects,
}) {
  if (environment !== 'staging') {
    throw new Error('Only staging is supported.');
  }
  if (typeof version !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.+@-]{0,199}$/.test(version)) {
    throw new Error('A valid --version (such as a Git SHA) is required.');
  }
  if (typeof projects !== 'string' || !projects.trim()) {
    throw new Error('--projects is required. Specify a comma-separated list of Sentry project slugs.');
  }
  const selected = [...new Set(projects.split(',').map((project) => project.trim()))];
  if (selected.some((project) => !sourcemapDirectories.has(project))) {
    throw new Error(`Unknown Sentry project. Choose from: ${[...sourcemapDirectories.keys()].join(',')}.`);
  }
  if (selected.some((project) => !sourcemapDirectories.get(project))) {
    throw new Error('Selected Sentry project has no configured sourcemap directory.');
  }
  return { environment, version, projects: selected };
}

export function buildSentryCommands(config) {
  const { environment, version, projects } = validateReleaseConfig(config);
  const release = ['sentry-cli', 'releases', ...projects.flatMap((project) => ['-p', project])];
  return [
    [...release, 'new', version],
    ...(config.skipCommits ? [] : [[...release, 'set-commits', version, '--auto']]),
    ...projects.map((project) => [
      'sentry-cli', 'releases', '-p', project, 'files', version, 'upload-sourcemaps',
      sourcemapPath(config, project),
    ]),
    [...release, 'finalize', version],
    [...release, 'deploys', version, 'new', '-e', environment],
  ];
}

export function validateSourcemaps(config, hasSourcemaps = containsSourcemaps) {
  const { projects } = validateReleaseConfig(config);
  const missing = projects.map((project) => sourcemapPath(config, project))
    .filter((path) => !hasSourcemaps(path));
  if (missing.length) {
    throw new Error(`Missing Sentry sourcemaps: ${missing.join(', ')}.`);
  }
}

export function runSentryRelease(config, { env = {}, execute, hasSourcemaps = containsSourcemaps } = {}) {
  const commands = buildSentryCommands(config);
  if (!config.dryRun) {
    const missing = ['SENTRY_AUTH_TOKEN', 'SENTRY_ORG'].filter((key) => !env[key]?.trim());
    if (missing.length) throw new Error(`Live Sentry release requires: ${missing.join(', ')}.`);
    validateSourcemaps(config, hasSourcemaps);
    for (const command of commands) execute(command, env);
  }
  return commands;
}

function main() {
  const { values } = parseArgs({
    options: {
      env: { type: 'string' },
      version: { type: 'string' },
      projects: { type: 'string' },
      'dry-run': { type: 'boolean' },
      'skip-commits': { type: 'boolean' },
      'sourcemaps-root': { type: 'string' },
    },
  });
  const commands = runSentryRelease({
    environment: values.env,
    version: values.version,
    projects: values.projects,
    dryRun: values['dry-run'],
    skipCommits: values['skip-commits'],
    sourcemapsRoot: values['sourcemaps-root'],
  }, {
    env: process.env,
    execute([program, ...args], env) {
      const { error, status } = spawnSync(program, args, { env, stdio: 'ignore' });
      if (error?.code === 'ENOENT') throw new Error('sentry-cli is not installed.');
      if (error || status !== 0) throw new Error(`sentry-cli command failed (exit code: ${status ?? 'unknown'}).`);
    },
  });
  if (values['dry-run']) console.log(commands.map((command) => command.join(' ')).join('\n'));
  else console.log(`Recorded Sentry deployment for ${values.version}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
