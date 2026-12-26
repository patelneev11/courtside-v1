import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const script = process.argv[2];
const { workspaces } = JSON.parse(readFileSync('package.json', 'utf8'));
const hasWorkspaces = workspaces.some((glob) => {
  const parent = glob.slice(0, -2);
  return existsSync(parent) && readdirSync(parent).some((entry) =>
    statSync(join(parent, entry, 'package.json'), { throwIfNoEntry: false })?.isFile()
  );
});

if (!hasWorkspaces) {
  console.log(`No workspaces found; skipping ${script}.`);
} else {
  const result = spawnSync(process.execPath, [
    process.env.npm_execpath, 'run', script, '--workspaces', '--if-present',
  ], { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
