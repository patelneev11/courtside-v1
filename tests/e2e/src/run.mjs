import { spawnSync } from 'node:child_process';

const isSet = (key) => Boolean(process.env[key]?.trim());
const args = process.argv.slice(2);
const runs = [];
if (args.length) {
  runs.push(['test:live', '--', ...args]);
} else {
  if (isSet('E2E_WEB_BASE_URL') || isSet('E2E_MOBILE_BASE_URL')) runs.push(['test:live']);
  if (isSet('E2E_API_BASE_URL')) runs.push(['test:phase2']);
  if (!runs.length) {
    console.log('No E2E_*_BASE_URL is set: running offline self-tests. No live target is checked.');
    runs.push(['test:self']);
  }
}

for (const run of runs) {
  const result = spawnSync(process.execPath, [process.env.npm_execpath, 'run', ...run], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
}
