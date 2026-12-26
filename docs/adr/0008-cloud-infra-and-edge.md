# 0008 — Cloud infrastructure and edge

**Status:** Accepted

## Problem

Courtside v1 needs repeatable AWS environments, independent releases for web, API and the AI Coach worker, and a protected HTTPS edge. A bad release must be reversible without rebuilding an image or rolling back data.

## Options

- **Manual AWS setup and EC2:** quick to start, but creates configuration drift and host maintenance.
- **Terraform and Kubernetes on AWS:** reproducible and flexible, but adds cluster operations for three services.
- **Terraform and ECS Fargate with a managed AWS edge:** reproducible without managing hosts or Kubernetes, at the cost of AWS-specific configuration.

## Decision

Use AWS Terraform with separate private, encrypted, versioned S3 state backends and DynamoDB locking, per [Release’s PR #17](https://github.com/patelneev11/courtside-v1/pull/17). `backend/staging.hcl` targets the sandbox; `backend/production.hcl` is a non-deployable placeholder.

Run `web`, `api` and `ai-coach-worker` as separate ECS Fargate services in private subnets ([runtime boundaries](../architecture.md#runtime-boundaries)). Foundation deploys all three ECR images by `@sha256:` digest only. Retain known-good digests and revision-qualified task-definition ARNs for one-step rollback without rebuilding or reverting migrations; check schema compatibility first. Rollback release tags are reviewed aliases for task-definition revisions, not image tags.

Serve staging web and API through HTTPS CloudFront without caching. The Application Load Balancer (ALB) routes `/api` and `/api/*` to API and other paths to web. It accepts HTTPS only from CloudFront origin-facing addresses; both forwarding rules require the distribution’s shared `X-Courtside-Origin-Verify` header, otherwise returning `403`. Inject the credential from Secrets Manager, never in tfvars or logs. Restrict access to Terraform state and both CloudFront and ALB configurations, which store it; coordinate rotation across both configurations. WAFv2 applies managed rules; CloudFront limits by viewer IP, while the regional ALB ACL limits by connecting CloudFront IP, shared by multiple viewers.

Keep dev/local, staging and production secrets and provider resources separate. Keep per-service runtime secrets in Secrets Manager and out of Terraform state, uploads in private encrypted S3, and deploy access scoped through GitHub Actions OIDC. The worker has no public listener and consumes SQS with a dead-letter queue per [ADR 0006](0006-ai-coach-jobs.md).

Release reports combined AWS and AI model spend weekly. Staging AWS Budgets sends monthly spend alerts; ADR 0006 separately enforces AI budget at job admission.

**Founder gate:** This approves the architecture, not a rollout. Keep Foundation in sandbox; production deployment, live keys and cloud budget require founder approval.
