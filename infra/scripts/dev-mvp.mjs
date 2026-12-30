import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = new URL('../../', import.meta.url);
const api = 'http://127.0.0.1:3001';
const web = 'http://localhost:3000';
const mobile = 'http://127.0.0.1:8081';
const noSampleData = process.argv.includes('--no-sample-data') || process.env.MVP_NO_SAMPLE_DATA === '1';
const mvpEnv = { MVP_NO_SAMPLE_DATA: noSampleData ? '1' : '0' };
const videoStorageDir = process.env.AI_COACH_VIDEO_STORAGE_DIR
  || fileURLToPath(new URL('.mvp-data/ai-coach-videos', root));
const dbUrl = (role) => `postgresql://mvp_${role}:local-${role}@127.0.0.1:5433/courtside_mvp`;
const children = new Set();
const shutdown = new AbortController();

function run(command, args, cwd = '.', env = {}) {
  shutdown.signal.throwIfAborted();
  const child = spawn(command, args, {
    cwd: new URL(cwd, root),
    env: { ...process.env, ...env },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  children.add(child);
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => {
      children.delete(child);
      if (code === 0) resolve();
      else reject(new Error(`${args[0] ?? command} exited with ${signal ?? code}`));
    });
  });
}

async function waitForApi() {
  for (let attempt = 0; attempt < 30; attempt++) {
    const response = await fetch(`${api}/api/v1/health`, {
      signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(1000)]),
    }).catch(() => null);
    if (response?.ok) return;
    await setTimeout(1000, undefined, { signal: shutdown.signal });
  }
  throw new Error('The local API did not become healthy.');
}

function stop(signal) {
  shutdown.abort();
  for (const child of children) child.kill(signal);
}

process.once('SIGINT', () => stop('SIGINT'));
process.once('SIGTERM', () => stop('SIGTERM'));

try {
  if (!isAbsolute(videoStorageDir)) throw new Error('AI_COACH_VIDEO_STORAGE_DIR must be an absolute path.');
  const webRequire = createRequire(new URL('apps/web/package.json', root));
  const mobileRequire = createRequire(new URL('apps/mobile/package.json', root));
  const node = process.execPath;
  const next = webRequire.resolve('next/dist/bin/next');
  const expo = mobileRequire.resolve('expo/bin/cli');
  mkdirSync(videoStorageDir, { recursive: true });
  await run('docker', ['compose', '-f', 'compose.mvp.yml', 'up', '-d', '--wait', '--wait-timeout', '90'], '.', mvpEnv);
  for (const workspace of ['integrations', 'competition', 'ai-coach', 'ui', 'api']) {
    await run(node, [process.env.npm_execpath, 'run', 'build', '-w', `@courtside/${workspace}`]);
  }

  const apiExit = run(node, ['dist/server.js'], 'services/api/', {
    ...mvpEnv,
    AI_COACH_VIDEO_STORAGE_DIR: videoStorageDir,
    AI_COACH_CV_WORKER_URL: process.env.AI_COACH_CV_WORKER_URL ?? '',
    AUTH_URL: web,
    AUTH_SECRET: randomBytes(32).toString('hex'),
    AUTH_DATABASE_URL: dbUrl('auth'),
    APP_DATABASE_URL: dbUrl('app'),
    SERVICE_DATABASE_URL: dbUrl('service'),
    PORT: '3001',
    BOOKING_SANDBOX: '',
    STRIPE_SECRET_KEY: '',
    STRIPE_WEBHOOK_SECRET: '',
    TRUST_PROXY: 'false',
  }).then(() => { throw new Error('The local API stopped.'); });
  await Promise.race([apiExit, waitForApi()]);
  console.log(`MVP: API ${api}/api/v1/health | Web ${web} | Expo web ${mobile}`);
  await Promise.race([
    apiExit,
    run(node, [next, 'dev', '--hostname', 'localhost', '--port', '3000'], 'apps/web/', { API_URL: api }),
    run(node, [expo, 'start', '--web', '--localhost', '--port', '8081'], 'apps/mobile/', {
      BROWSER: 'none',
      EXPO_NO_DOTENV: '1',
      EXPO_OFFLINE: '1',
      EXPO_PUBLIC_API_URL: '',
      EXPO_OVERRIDE_METRO_CONFIG: fileURLToPath(new URL('./mvp-metro.cjs', import.meta.url)),
    }),
  ]);
} catch (error) {
  if (!shutdown.signal.aborted) {
    console.error(error.message);
    process.exitCode = 1;
  }
} finally {
  stop('SIGTERM');
}
