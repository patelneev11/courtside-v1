#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const REQUIRED_KEYS = Object.freeze([
  'NODE_ENV', 'APP_ENV', 'WEB_URL', 'API_URL', 'PORT', 'AUTH_URL', 'SENTRY_ENVIRONMENT',
  'DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'AUTH_SECRET',
  'AWS_REGION', 'SQS_AI_COACH_QUEUE_URL', 'S3_UPLOADS_BUCKET', 'SENTRY_DSN_WEB', 'SENTRY_DSN_MOBILE', 'SENTRY_DSN_API', 'ANTHROPIC_API_KEY',
  'STRIPE_SECRET_KEY', 'STRIPE_PUBLISHABLE_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_CONNECT_CLIENT_ID',
  'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM_NUMBER', 'RESEND_API_KEY', 'ONESIGNAL_APP_ID',
  'ONESIGNAL_API_KEY', 'GOOGLE_MAPS_API_KEY', 'CLOUDFLARE_STREAM_ACCOUNT_ID', 'CLOUDFLARE_STREAM_API_TOKEN'
]);

const targets = ['local', 'staging', 'production'];
const optionalKeys = ['ALLOWED_ORIGINS'];
const awsRegions = new Set([
  'af-south-1', 'ap-east-1', 'ap-east-2', 'ap-northeast-1', 'ap-northeast-2', 'ap-northeast-3',
  'ap-south-1', 'ap-south-2', 'ap-southeast-1', 'ap-southeast-2', 'ap-southeast-3', 'ap-southeast-4',
  'ap-southeast-5', 'ap-southeast-6', 'ap-southeast-7', 'ca-central-1', 'ca-west-1', 'cn-north-1',
  'cn-northwest-1', 'eu-central-1', 'eu-central-2', 'eu-north-1', 'eu-south-1', 'eu-south-2',
  'eu-west-1', 'eu-west-2', 'eu-west-3', 'il-central-1', 'me-central-1', 'me-south-1', 'mx-central-1',
  'sa-east-1', 'sa-west-1', 'us-east-1', 'us-east-2', 'us-gov-east-1', 'us-gov-west-1', 'us-west-1', 'us-west-2'
]);
const urlKeys = {
  WEB_URL: ['https:', 'http:'],
  API_URL: ['https:', 'http:'],
  AUTH_URL: ['https:', 'http:'],
  DATABASE_URL: ['postgres:', 'postgresql:'],
  SUPABASE_URL: ['https:', 'http:'],
  SQS_AI_COACH_QUEUE_URL: ['https:', 'http:'],
  SENTRY_DSN_WEB: ['https:', 'http:'],
  SENTRY_DSN_MOBILE: ['https:', 'http:'],
  SENTRY_DSN_API: ['https:', 'http:']
};
const firstParty = ['WEB_URL', 'API_URL', 'AUTH_URL'];
const liveLabel = /(?:^|[./_-])(?:prod|production|live)(?:$|[./_-])/i;
const sandboxLabel = /(?:^|[.-])(?:staging|stage|sandbox|dev|development|test|local)(?:$|[.-])/i;

export function validateEnv(envMap, targetEnv = envMap?.APP_ENV) {
  if (!envMap || typeof envMap !== 'object' || Array.isArray(envMap)) return ['Expected an environment map.'];
  if (!targets.includes(targetEnv)) return ['Target must be local, staging, or production.'];

  const errors = [];
  const hasValue = (key) => Object.hasOwn(envMap, key) && typeof envMap[key] === 'string' && envMap[key].trim() !== '';
  for (const key of REQUIRED_KEYS) {
    if (!hasValue(key)) errors.push(`${key}: required`);
  }
  const check = (key, validation, message) => {
    if (hasValue(key) && !validation(envMap[key])) errors.push(`${key}: ${message}`);
  };
  check('APP_ENV', (value) => value === targetEnv, 'must match the target environment');
  check('SENTRY_ENVIRONMENT', (value) => value === envMap.APP_ENV && value === targetEnv, 'must match APP_ENV and the target environment');
  check('NODE_ENV', (value) => targetEnv === 'local'
    ? ['development', 'test', 'production'].includes(value) : value === 'production', 'invalid for the target environment');
  check('PORT', (value) => /^[1-9][0-9]{0,4}$/.test(value) && Number(value) <= 65535, 'must be an integer from 1 to 65535');

  for (const [key, protocols] of Object.entries(urlKeys)) {
    check(key, (value) => {
      let url;
      try { url = new URL(value); } catch { return false; }
      if (!protocols.includes(url.protocol) || !url.hostname || /\s/.test(value)) return false;
      if (targetEnv !== 'local' && url.protocol === 'http:') return false;
      if (targetEnv !== 'production') {
        if (liveLabel.test(url.hostname) || liveLabel.test(url.pathname)) return false;
        if (firstParty.includes(key)) {
          const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
          return !url.username && !url.password && ((targetEnv === 'local' && loopback) || sandboxLabel.test(url.hostname));
        }
      }
      return !firstParty.includes(key) || (!url.username && !url.password);
    }, 'expected a valid URL scoped to the target environment');
  }

  if (Object.hasOwn(envMap, 'ALLOWED_ORIGINS') && (!hasValue('ALLOWED_ORIGINS') ||
      !envMap.ALLOWED_ORIGINS.split(',').every((entry) => {
        const origin = entry.trim();
        if (!/^https?:\/\/[^/?#\s]+$/.test(origin) || !URL.canParse(origin)) return false;
        const url = new URL(origin);
        return !url.username && !url.password && (targetEnv === 'local' || url.protocol === 'https:') &&
          (targetEnv === 'production' || !liveLabel.test(url.hostname));
      }))) {
    errors.push('ALLOWED_ORIGINS: expected comma-separated HTTP(S) origins scoped to the target environment');
  }
  check('AWS_REGION', (value) => awsRegions.has(value), 'expected a supported AWS region');
  check('SQS_AI_COACH_QUEUE_URL', (value) => {
    const match = /^https:\/\/sqs\.([a-z0-9-]+)\.amazonaws\.com(?:\.cn)?\/[0-9]{12}\/[A-Za-z0-9_-]{1,80}$/.exec(value);
    return match?.[1] === envMap.AWS_REGION && Boolean(match) &&
      value.includes('.com.cn/') === envMap.AWS_REGION.startsWith('cn-');
  }, 'expected a standard SQS queue URL in AWS_REGION');
  check('S3_UPLOADS_BUCKET', (value) => /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(value) &&
    !/\.\.|^\d+\.\d+\.\d+\.\d+$|^(?:xn--|sthree-|amzn_s3_demo_)|(?:-s3alias|--ol-s3|\.mrap|--x-s3|--table-s3)$/.test(value), 'expected a valid S3 bucket name');
  check('TWILIO_ACCOUNT_SID', (value) => /^AC[a-f0-9]{32}$/i.test(value) && value.startsWith('AC'), 'expected a Twilio account SID');
  check('TWILIO_FROM_NUMBER', (value) => /^\+[1-9][0-9]{1,14}$/.test(value), 'expected an E.164 phone number');

  if (targetEnv !== 'production') check('S3_UPLOADS_BUCKET', (value) => !liveLabel.test(value), 'must not reference a live bucket');
  if (targetEnv !== 'local') {
    check('AUTH_SECRET', (value) => value.trim().length >= 32 && new Set(value).size >= 8 &&
      !/placeholder|changeme|change[-_ ]me|replace[-_ ]me|example[-_ ]secret/i.test(value), 'must be a non-placeholder secret of at least 32 characters');
  }
  for (const [key, prefix] of [['STRIPE_SECRET_KEY', 'sk'], ['STRIPE_PUBLISHABLE_KEY', 'pk']]) {
    const pattern = new RegExp(`^${prefix}_${targetEnv === 'production' ? 'live' : 'test'}_[A-Za-z0-9]+$`);
    check(key, (value) => pattern.test(value), 'does not match the Stripe mode for the target environment');
  }
  return errors;
}

export function parseEnvFile(contents) {
  const env = Object.create(null);
  const keys = new Set([...REQUIRED_KEYS, ...optionalKeys]);
  const lines = contents.replace(/^\uFEFF/, '').split(/\r?\n/);
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match || !keys.has(match[1]) || Object.hasOwn(env, match[1])) {
      throw new Error(`Invalid, unknown, or duplicate environment assignment at line ${index + 1}.`);
    }
    const [, key, assignment] = match;
    if (assignment.startsWith('"') || assignment.startsWith("'")) {
      const quoted = /^(['"])(.*?)\1\s*(?:#.*)?$/.exec(assignment);
      if (!quoted) throw new Error(`Invalid quoted environment assignment at line ${index + 1}.`);
      env[key] = quoted[2];
    } else {
      env[key] = assignment.split('#', 1)[0].trimEnd();
    }
  }
  return env;
}

function main() {
  let values;
  try {
    ({ values } = parseArgs({ options: { env: { type: 'string' }, input: { type: 'string' } } }));
  } catch {
    console.error('Invalid env validator arguments.');
    process.exitCode = 1;
    return;
  }
  let env = process.env;
  if (values.input !== undefined) {
    let content;
    try {
      content = readFileSync(values.input, 'utf8');
    } catch {
      console.error('Could not read the environment file.');
      process.exitCode = 1;
      return;
    }
    try {
      env = parseEnvFile(content);
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
      return;
    }
  }
  const errors = validateEnv(env, values.env);
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
  } else {
    console.log('Environment validation passed.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
