# 0008 — Cloud infrastructure and edge

**Status:** Accepted

## Problem

Courtside v1 needs repeatable AWS environments, independent releases for web, API and the AI Coach worker, and a protected HTTPS edge. A bad release must be reversible without rebuilding an image or rolling back data.

## Options

- **Manual AWS setup and EC2:** quick to start, but creates configuration drift and host maintenance.
- **Terraform and Kubernetes on AWS:** reproducible and flexible, but adds cluster operations for three services.
- **Terraform and ECS Fargate with a managed AWS edge:** reproducible without managing hosts or Kubernetes, at the cost of AWS-specific configuration.

## Decision

Use Terraform for AWS infrastructure, following [Release’s Foundation PR #17](https://github.com/patelneev11/courtside-v1/pull/17). Store state in separate encrypted, versioned, private S3 backends with DynamoDB locking. `backend/staging.hcl` configures sandbox staging; `backend/production.hcl` is a reserved placeholder, not a deployable environment.

Run `web`, `api` and `ai-coach-worker` as separate ECS Fargate services in private subnets, preserving the [runtime boundaries](../architecture.md#runtime-boundaries). Deploy ECR images by digest or non-overwritable release tag. Retain known-good images and revision-qualified task-definition ARNs so Release can roll back a service in one step without rebuilding or reverting migrations. Check schema compatibility before rolling back.

Serve web and API over HTTPS through CloudFront with WAFv2 managed and rate rules; the Application Load Balancer (ALB) routes `/api` and `/api/*` to the API and other traffic to web. Disable edge caching for staging web and API. Staging admits only CloudFront origin-facing HTTPS traffic at the ALB and applies a regional WAFv2 ACL there; the IP restriction does not authenticate the intended distribution. The worker has no public listener and consumes SQS with a dead-letter queue per [ADR 0006](0006-ai-coach-jobs.md).

Keep uploads in private, encrypted S3 and per-service runtime secrets in Secrets Manager, not Terraform state. Use a scoped GitHub Actions OIDC deploy role instead of long-lived AWS keys.

**Founder gate:** This approves the architecture, not a rollout. Keep Foundation in sandbox; production deployment, live keys and cloud budget require founder approval.
