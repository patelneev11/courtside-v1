# Phase 1: Foundation decisions

| ADR | Decision | Status |
| --- | --- | --- |
| [0001](0001-mobile-framework.md) | React Native with Expo | Proposed |
| [0002](0002-api-style.md) | Versioned REST/JSON in a standalone Node.js API | Proposed |
| [0003](0003-monorepo-tooling.md) | npm workspaces | Proposed |
| [0004](0004-payments.md) | Store billing for native digital tiers; Stripe for web and in-person bookings | Proposed — founder gate |
| [0005](0005-club-adapter.md) | Capability-aware club adapters with deep-link fallback | Proposed — founder gate |
| [0006](0006-ai-coach-jobs.md) | Bounded asynchronous AI Coach jobs | Proposed — founder gate |
| [0007](0007-courtside-rating.md) | Courtside Elo for competition, separate from UTR and NTRP | Proposed — founder gate |
| [0008](0008-cloud-infra-and-edge.md) | AWS Terraform, ECS Fargate, ALB, CloudFront and WAFv2 | Accepted |
| [0009](0009-google-signin-oauth.md) | Google sign-in with separate Courtside registration | Proposed |

See [Architecture](../architecture.md) for repository boundaries and build order.
