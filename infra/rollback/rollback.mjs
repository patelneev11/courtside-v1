#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const TRUSTED_ENV_IDENTITIES = JSON.parse(readFileSync(new URL('./env-identities.json', import.meta.url), 'utf8'));
const services = ['web', 'api', 'ai-coach-worker'];
const revisionNumber = /^[1-9][0-9]*$/;

export function buildRollbackPlan(options, { allowProd, identities = TRUSTED_ENV_IDENTITIES } = {}) {
  const { env, service, revision, dryRun, founderApproval, awsAccountId, awsServiceArn } = options;
  if (!['staging', 'production'].includes(env)) throw new Error('Select --env staging or production.');
  if (service !== 'all' && !services.includes(service)) throw new Error('Select a known ECS service or all.');
  if (env === 'production' && (allowProd !== 'true' || !/^FOUNDER-APPROVAL-[A-Za-z0-9-]+$/.test(founderApproval ?? ''))) {
    throw new Error('Production rollback requires ALLOW_PROD_ROLLBACK=true and a FOUNDER-APPROVAL reference.');
  }
  const identity = identities[env];
  const other = identities[env === 'staging' ? 'production' : 'staging'];
  const { accountId, region, cluster, serviceArnPrefix, template, revisionTags } = identity ?? {};
  if (!/^[0-9]{12}$/.test(accountId ?? '') || accountId === other?.accountId ||
      !/^[a-z]{2}(?:-[a-z]+)+-[1-9][0-9]*$/.test(region ?? '') ||
      !/^[a-zA-Z0-9_-]{1,100}$/.test(cluster ?? '') ||
      serviceArnPrefix !== `arn:aws:ecs:${region}:${accountId}:service/${cluster}/` ||
      typeof template !== 'boolean') {
    throw new Error('Invalid or overlapping trusted environment identity.');
  }
  if (!dryRun && template) throw new Error('The sandbox identity template permits dry runs only.');
  if (awsAccountId !== undefined && awsAccountId !== accountId) throw new Error('AWS account does not match the selected environment.');
  if (typeof revision !== 'string' || !revision) throw new Error('Provide a task definition revision or trusted release tag.');

  const prefix = `arn:aws:ecs:${region}:${accountId}`;
  const targets = (service === 'all' ? services : [service]).map((name) => {
    const family = `${cluster}-${name}`;
    const qualifiedRevision = revision.startsWith(`${family}:`) ? revision.slice(family.length + 1) : revision;
    const resolvedRevision = revisionNumber.test(qualifiedRevision)
      ? qualifiedRevision
      : (Object.hasOwn(revisionTags ?? {}, revision) ? revisionTags[revision]?.[name] : undefined);
    if (!revisionNumber.test(resolvedRevision ?? '')) throw new Error('Invalid revision or release tag missing a trusted service revision.');
    const serviceArn = `${serviceArnPrefix}${family}`;
    const taskDefinitionArn = `${prefix}:task-definition/${family}:${resolvedRevision}`;
    const command = ['ecs', 'update-service', '--region', region, '--cluster', cluster,
      '--service', serviceArn, '--task-definition', taskDefinitionArn, '--no-cli-pager'];
    return { serviceArn, taskDefinitionArn, command };
  });
  if (awsServiceArn !== undefined && !targets.some(({ serviceArn }) => serviceArn === awsServiceArn)) {
    throw new Error('AWS service ARN does not match the selected environment and service.');
  }
  return { accountId, region, cluster, clusterArn: `${prefix}:cluster/${cluster}`, targets };
}

export function executeRollback(plan, aws) {
  if (aws(['sts', 'get-caller-identity', '--region', plan.region]).Account !== plan.accountId) {
    throw new Error('Resolved AWS caller account does not match the trusted environment.');
  }
  const described = aws(['ecs', 'describe-services', '--region', plan.region, '--cluster', plan.cluster,
    '--services', ...plan.targets.map(({ serviceArn }) => serviceArn)]);
  if (described.failures?.length || !Array.isArray(described.services) ||
      described.services.length !== plan.targets.length ||
      !plan.targets.every(({ serviceArn }) => described.services.some((service) =>
        service.serviceArn === serviceArn && service.clusterArn === plan.clusterArn && service.status === 'ACTIVE'))) {
    throw new Error('Resolved ECS service identity or status does not match the trusted environment.');
  }
  for (const { taskDefinitionArn } of plan.targets) {
    const { taskDefinition } = aws(['ecs', 'describe-task-definition', '--region', plan.region, '--task-definition', taskDefinitionArn]);
    if (taskDefinition?.taskDefinitionArn !== taskDefinitionArn || taskDefinition.status !== 'ACTIVE') {
      throw new Error('Requested task definition is not active in the trusted environment.');
    }
  }
  let updated = 0;
  for (const { command } of plan.targets) {
    try {
      aws(command);
      updated++;
    } catch {
      throw new Error(`ECS update failed after ${updated} successful update(s); check all selected services before retrying.`);
    }
  }
  return updated;
}

function callAws(args) {
  try {
    return JSON.parse(execFileSync('aws', [...args, '--output', 'json'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: {
        ...process.env, AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: 'true', AWS_CLI_AUTO_PROMPT: 'off', AWS_PAGER: ''
      } }));
  } catch {
    throw new Error('AWS CLI request failed; check the CLI, credentials, and permissions for the selected environment.');
  }
}

function main() {
  try {
    const { values } = parseArgs({ options: {
      env: { type: 'string' },
      service: { type: 'string' },
      revision: { type: 'string' },
      'dry-run': { type: 'boolean' },
      'founder-approval': { type: 'string' },
      'aws-account-id': { type: 'string' },
      'aws-service-arn': { type: 'string' }
    } });
    const plan = buildRollbackPlan({
      env: values.env, service: values.service, revision: values.revision, dryRun: values['dry-run'],
      founderApproval: values['founder-approval'], awsAccountId: values['aws-account-id'], awsServiceArn: values['aws-service-arn']
    }, { allowProd: process.env.ALLOW_PROD_ROLLBACK });
    if (values['dry-run']) {
      for (const { command } of plan.targets) console.log(['aws', ...command, '--output', 'json'].join(' '));
    } else {
      console.log(`Requested rollback for ${executeRollback(plan, callAws)} ECS service(s). Verify stability and smoke checks.`);
    }
  } catch (error) {
    console.error(error.code?.startsWith('ERR_PARSE_ARGS') ? 'Invalid rollback arguments; see RUNBOOK.md.' : error.message);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
