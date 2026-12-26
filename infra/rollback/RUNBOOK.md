# ECS rollback runbook

**Roll back first, investigate after.** The Release incident owner selects the last known-good **active** task definition before rollback. Confirm backwards compatibility with the current schema and note the current and target revisions in the incident ticket. Do not roll back migrations or persisted data with this tool.

## Dry-run examples (sandbox)

```sh
infra/rollback/rollback.mjs --env staging --service web --revision 12 --dry-run
ALLOW_PROD_ROLLBACK=true infra/rollback/rollback.mjs --env production --service api --revision 18 --founder-approval FOUNDER-APPROVAL-INC-42 --dry-run
```

The checked-in identities are templates and cannot execute a rollback. Before enabling real execution, have Release review the trusted `env-identities.json` against the independently verified AWS accounts, region, cluster and exact service ARN prefix, set `template` to false only for the approved environment, and restrict write access to the policy and script. A tag is a reviewed policy alias, not a mutable image tag: for example, set `"revisionTags": {"release-42": {"web": 12, "api": 18, "ai-coach-worker": 9}}`. Use the tag with `--service all` for distinct revisions; a numeric revision applies to every selected service. A qualified `family:revision` applies only to that family.

After approval and identity setup, omit `--dry-run` for the one-step rollback. Use a narrowly scoped AWS CLI identity for the selected environment. Optional `--aws-account-id` and `--aws-service-arn` only assert expected identities; they never select destinations. Live execution checks STS, exact ECS service and cluster identities, and all target revisions before any update. For production, the operator must record and verify the founder's approval in the incident, then supply both the reference and the flag. The reference format and flag are local operational interlocks, not authentication; production IAM access must be separately restricted to approved operators.

## Verify and close

1. Run `aws ecs wait services-stable --region <region> --cluster <cluster> --services <service-arn>` for each selected service. Run `describe-services` to confirm the active task definition and check deployment events. `all` is not atomic; if interrupted, inspect every service before retrying.
2. Verify load balancer health and synthetic signup/API traffic and, for the worker, sandbox queue processing and DLQ metrics. Confirm Sentry errors and latency recover.
3. Log the approval reference, target and observed revisions, timestamps and verification evidence in the incident. Notify the CEO and founder as appropriate, preserve sanitized logs, and open remediation and regression-test follow-ups. Do not re-deploy the bad revision.
