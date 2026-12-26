import { spawnSync } from 'node:child_process';

const isSet = (key) => Boolean(process.env[key]?.trim());
const scripts = [];
if (isSet('E2E_WEB_BASE_URL') || isSet('E2E_MOBILE_BASE_URL')) scripts.push('test:live');
if (isSet('E2E_API_BASE_URL')) scripts.push('test:phase2');
if (!scripts.length) {
  console.log('No E2E_*_BASE_URL is set: running offline self-tests. No live target is checked.');
  scripts.push('test:self');
}

for (const script of scripts) {
  const result = spawnSync(process.execPath, [process.env.npm_execpath, 'run', script], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
}
