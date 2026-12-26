import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const sourcemapDirectories = {
  'courtside-web': 'apps/web/.next',
  'courtside-api': 'services/api/dist',
  'courtside-mobile': 'apps/mobile/dist',
};
const defaultProjects = Object.keys(sourcemapDirectories).join(',');

export function validateReleaseConfig({
  environment = 'staging', version, projects = defaultProjects, allowProduction = false,
}) {
  if (environment !== 'staging' && !(environment === 'production' && allowProduction === true)) {
    throw new Error('Only staging is permitted by default; production requires --allow-production.');
  }
  if (typeof version !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.+@-]{0,199}$/.test(version)) {
    throw new Error('A valid --version (such as a Git SHA) is required.');
  }
  const selected = [...new Set(projects.split(',').map((project) => project.trim()))];
  if (selected.some((project) => !Object.hasOwn(sourcemapDirectories, project))) {
    throw new Error(`Unknown Sentry project. Choose from: ${defaultProjects}.`);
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
      'sentry-cli', 'releases', '-p', project, 'files', version, 'upload-sourcemaps', sourcemapDirectories[project],
    ]),
    [...release, 'finalize', version],
    [...release, 'deploys', version, 'new', '-e', environment],
  ];
}

export function runSentryRelease(config, { env = {}, execute, hasDirectory = () => true } = {}) {
  const commands = buildSentryCommands(config);
  const skipped = [];
  if (!config.dryRun) {
    const missing = ['SENTRY_AUTH_TOKEN', 'SENTRY_ORG'].filter((key) => !env[key]?.trim());
    if (missing.length) throw new Error(`Live Sentry release requires: ${missing.join(', ')}.`);
    for (const command of commands) {
      if (command.includes('upload-sourcemaps') && !hasDirectory(command.at(-1))) {
        skipped.push(command.at(-1));
      } else {
        execute(command, env);
      }
    }
  }
  return { commands, skipped };
}

function main() {
  const { values } = parseArgs({
    options: {
      env: { type: 'string' },
      version: { type: 'string' },
      projects: { type: 'string' },
      'dry-run': { type: 'boolean' },
      'skip-commits': { type: 'boolean' },
      json: { type: 'boolean' },
      'allow-production': { type: 'boolean' },
    },
  });
  const result = runSentryRelease({
    environment: values.env,
    version: values.version,
    projects: values.projects,
    dryRun: values['dry-run'],
    skipCommits: values['skip-commits'],
    allowProduction: values['allow-production'],
  }, {
    env: process.env,
    hasDirectory: existsSync,
    execute([program, ...args], env) {
      const { error, status } = spawnSync(program, args, { env, stdio: 'ignore' });
      if (error?.code === 'ENOENT') throw new Error('sentry-cli is not installed.');
      if (error || status !== 0) throw new Error(`sentry-cli command failed (exit code: ${status ?? 'unknown'}).`);
    },
  });
  for (const path of result.skipped) console.error(`Skipping sourcemaps: ${path} is absent.`);
  if (values.json) console.log(JSON.stringify(result, null, 2));
  else if (values['dry-run']) console.log(result.commands.map((command) => command.join(' ')).join('\n'));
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
