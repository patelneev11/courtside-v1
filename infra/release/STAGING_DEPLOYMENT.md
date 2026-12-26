# Staging deployment

The staging workflow is manual and defaults to an offline dry-run. This is a
temporary exception to automatic staging on approved merges: keep automatic
deployment disabled until the founder provisions the staging environment and
an approved build pipeline publishes digest-pinned images and matching sourcemaps.
Then verify staging smoke tests before enabling automatic dispatch. No workflow
here can deploy to production.

For a future live staging dispatch from `main`:

1. Supply the reviewed ECR digest for each selected service: `api_image_digest`,
   `web_image_digest`, or `ai_coach_image_digest`. Both `sha256:<64 lowercase hex>`
   and `@sha256:<64 lowercase hex>` are accepted. An omitted digest is allowed
   only in dry-run and is printed as a zero-filled placeholder.
2. For API or web, use the corresponding build's Sentry release ID as
   `release_version` (leave blank only if the build used the current commit SHA).
   Set `sourcemaps_artifact` and `sourcemaps_run_id` to the artifact name and
   run ID from the same build in this repository. The artifact must preserve
   the paths `services/api/dist` and/or `apps/web/.next` relative to its root,
   with `.map` files for every selected project. Preflight downloads and checks
   the artifact before any ECS rollout starts. The manually dispatched Sentry
   workflow requires explicit `projects`; select `courtside-mobile` with
   `apps/mobile/dist` for a separate mobile release.
3. Verify the staged ECS revision and smoke result. The AI coach worker has
   only the ECS check and does not create a Sentry deploy event. A Sentry upload
   failure fails the workflow without recording a Sentry deploy event.
