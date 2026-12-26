import { spawnSync } from 'node:child_process';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const pinnedNpm = '10.8.3';
const dependencyFields = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const ignore = ['**/node_modules', '**/.git'];
const canonical = (path) => path.split(sep).join('/');
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const workspacePatterns = (manifest) => manifest.workspaces?.packages ?? manifest.workspaces;

function readRepository(root) {
  const manifest = readJson(join(root, 'package.json'));
  const patterns = workspacePatterns(manifest);
  const lockfile = existsSync(join(root, 'package-lock.json')) ? readJson(join(root, 'package-lock.json')) : null;
  const workspaces = [];
  const directories = new Set();
  const validPatterns = Array.isArray(patterns) && patterns.every((pattern) => typeof pattern === 'string' && pattern !== '');
  for (const pattern of validPatterns ? patterns : []) {
    const negative = pattern.startsWith('!');
    const matches = globSync(negative ? pattern.slice(1) : pattern, { cwd: root, exclude: ignore });
    for (const entry of matches) {
      const directory = relative(root, resolve(root, entry));
      if (!directory || directory === '..' || directory.startsWith(`..${sep}`)) continue;
      if (negative) directories.delete(directory);
      else if (existsSync(join(root, directory, 'package.json'))) directories.add(directory);
    }
  }
  for (const directory of [...directories].sort()) {
    workspaces.push({ path: canonical(directory), manifest: readJson(join(root, directory, 'package.json')) });
  }
  const nestedLockfiles = [];
  const standaloneLockfiles = [];
  for (const path of globSync('**/package-lock.json', { cwd: root, exclude: ignore }).map(canonical).sort()) {
    if (path === 'package-lock.json') continue;
    const lockfiles = workspaces.some((workspace) => path.startsWith(`${workspace.path}/`))
      ? nestedLockfiles : standaloneLockfiles;
    lockfiles.push(path);
  }
  return { manifest, lockfile, workspaces, nestedLockfiles, standaloneLockfiles };
}

function matchesWorkspaceVersion(spec, version) {
  if (spec === '*' || spec === version) return true;
  const range = /^([~^])(\d+)\.(\d+)\.(\d+)$/.exec(spec);
  const actual = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!range || !actual) return false;
  const [major, minor, patch] = range.slice(2).map(Number);
  const [actualMajor, actualMinor, actualPatch] = actual.slice(1).map(Number);
  if (actualMajor !== major || actualMinor < minor || (actualMinor === minor && actualPatch < patch)) return false;
  if (range[1] === '~' || major === 0) {
    return actualMinor === minor && (range[1] === '~' || minor !== 0 || actualPatch === patch);
  }
  return true;
}

export function auditWorkspaces({ manifest, lockfile, workspaces, nestedLockfiles, standaloneLockfiles = [] }) {
  const issues = nestedLockfiles.map((path) => `Stray workspace lockfile: ${path}`);
  const notes = standaloneLockfiles.map((path) => `Standalone lockfile outside root workspaces: ${path}`);
  const patterns = workspacePatterns(manifest);
  if (!Array.isArray(patterns) || patterns.length === 0 ||
      !patterns.every((pattern) => typeof pattern === 'string' && pattern !== '')) {
    issues.push('Root package.json must declare workspace patterns.');
  }
  if (!lockfile || lockfile.lockfileVersion !== 3) {
    issues.push('Root package-lock.json must exist and have lockfileVersion 3.');
  } else if (JSON.stringify(workspacePatterns(lockfile.packages?.[''] ?? {})) !== JSON.stringify(patterns)) {
    issues.push('Root package-lock.json has stale workspace patterns.');
  }

  if (lockfile?.lockfileVersion === 3) {
    const workspacePaths = new Set(workspaces.map(({ path }) => path));
    for (const [path, entry] of Object.entries(lockfile.packages ?? {})) {
      if (entry?.link === true && !workspacePaths.has(entry.resolved)) {
        issues.push(`Root package-lock.json has a stale workspace link: ${path} -> ${entry.resolved ?? '(missing target)'}.`);
      }
    }
  }

  const byName = new Map();
  for (const { path, manifest: pkg } of workspaces) {
    if (!pkg.name) {
      issues.push(`Workspace ${path} has no package name.`);
      continue;
    }
    if (byName.has(pkg.name)) {
      issues.push(`Duplicate workspace name ${pkg.name}: ${byName.get(pkg.name).path} and ${path}.`);
    } else {
      byName.set(pkg.name, { path, version: pkg.version });
    }
    if (lockfile?.lockfileVersion === 3) {
      const link = lockfile.packages?.[`node_modules/${pkg.name}`];
      const entry = lockfile.packages?.[path];
      if (!link?.link || link.resolved !== path || !entry || entry.version !== pkg.version) {
        issues.push(`Root package-lock.json has a missing or stale workspace link for ${pkg.name} (${path}).`);
      }
      if (entry) {
        for (const field of dependencyFields) {
          const declared = pkg[field] ?? {};
          const locked = entry[field] ?? {};
          for (const name of [...new Set([...Object.keys(declared), ...Object.keys(locked)])].sort()) {
            if (declared[name] !== locked[name]) {
              issues.push(`${path} ${field}: ${name} is ${declared[name] ?? '(absent)'} in package.json, ${locked[name] ?? '(absent)'} in package-lock.json.`);
            }
          }
        }
      }
    }
  }

  for (const { path, manifest: pkg } of [{ path: 'root', manifest }, ...workspaces]) {
    for (const field of dependencyFields) {
      for (const [name, spec] of Object.entries(pkg[field] ?? {})) {
        if (!name.startsWith('@courtside/')) continue;
        const workspace = byName.get(name);
        if (!workspace?.version) {
          issues.push(`${path} ${field}: ${name} has no versioned local workspace.`);
        } else if (!matchesWorkspaceVersion(spec, workspace.version)) {
          issues.push(`${path} ${field}: ${name}@${spec} does not match local version ${workspace.version}.`);
        }
      }
    }
  }
  return { ok: issues.length === 0, issues, notes, nestedLockfiles };
}

const shellQuote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";

export function formatReconciliationPlan(audit, expectedNpm = pinnedNpm) {
  return [
    'nvm use 24',
    `test "$(npm -v)" = ${shellQuote(expectedNpm)}`,
    ...(audit.nestedLockfiles.length
      ? [`rm -- ${audit.nestedLockfiles.map(shellQuote).join(' ')}`]
      : ['# No stray workspace lockfiles found.']),
    'npm install --package-lock-only',
    'npm ci',
    'npm run lint && npm run typecheck && npm run test && npm run build',
  ].join('\n');
}

function main() {
  const { values } = parseArgs({
    options: {
      root: { type: 'string', default: process.cwd() },
      'expected-npm': { type: 'string', default: pinnedNpm },
      check: { type: 'boolean' },
      plan: { type: 'boolean' },
      json: { type: 'boolean' },
    },
  });
  if (values.check && values.plan) throw new Error('Choose either --check or --plan.');
  const root = resolve(values.root);
  const audit = auditWorkspaces(readRepository(root));
  const expectedNpm = values['expected-npm'];
  if (values.plan) {
    const plan = formatReconciliationPlan(audit, expectedNpm);
    console.log(values.json ? JSON.stringify({ ...audit, plan }, null, 2) : [...audit.notes.map((note) => `# ${note}`), plan].join('\n'));
    return;
  }
  const npm = spawnSync('npm', ['-v'], { cwd: root, encoding: 'utf8' });
  const actualNpm = npm.status === 0 ? npm.stdout.trim() : null;
  if (actualNpm !== expectedNpm) {
    audit.issues.push(`Expected npm ${expectedNpm}; found ${actualNpm ?? 'no working npm executable'}.`);
    audit.ok = false;
  }
  if (values.json) console.log(JSON.stringify({ ...audit, expectedNpm, actualNpm }, null, 2));
  else {
    for (const note of audit.notes) console.log(note);
    if (audit.ok) console.log('Workspace lockfile audit passed.');
    else for (const issue of audit.issues) console.error(issue);
  }
  if (!audit.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
