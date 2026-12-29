# 0009 — AI Coach CV and Jarvis HUD pipeline

**Status:** Proposed — founder and security gates

## Problem

Players need to scrub their own clip frame by frame and see analysis derived from that footage. The marketing and player-app demos show the interaction, not real measurements.

## Options

- **Analyze inline:** fewer services, but requests can time out and cannot reliably share the existing job budget.
- **Analyze verified video in the existing worker:** reuse job controls and keep measurement and coaching text separate.

## Decision

Issue a short-lived presigned direct PUT to private encrypted quarantine. Before job admission, verify actual MIME type, size and duration, and probe the container and codecs against the allowlist. Strip EXIF, GPS and other nonessential container/stream metadata server-side before writing playback storage or dispatching the CV/AI worker. Pin the sanitized object version for CV and playback; never serve or dispatch the raw upload and purge quarantine copies after processing.

Probe and decode untrusted clips (including FFmpeg/demuxers) as non-root in an isolated sandbox with no outbound network access. Disable network protocols and demuxers that resolve external references; accept only locally staged media. Enforce wall-clock, CPU, memory and temporary-disk limits and clean temporary files on success, failure and timeout.

The `packages/ai-coach` worker decodes the verified clip, runs CV pose estimation and derives stroke events and measurements. Align output to the actual playback timeline using zero-based frame indices and clip-relative presentation timestamps in milliseconds, not a constant-FPS assumption. Emit a frame record for every decoded playback frame; report detected COCO-style landmarks from the 17-point vocabulary with normalized top-left-origin `x`/`y` and confidence in `[0, 1]`. Leave occluded or insufficient-confidence landmarks out. Emit detected `unit_turn`, `trophy`, `contact` and `follow_through` phases with frame index, timestamp and confidence; the scrubber seeks to those timestamps.

Measure hip and shoulder rotation, knee bend, elbow extension, contact-point height, toss offset, kinetic-chain peak timing and racket-head speed from tracked evidence. Require suitable calibration for physical distances and speed. When evidence is insufficient, return `null` with `measurementStatus: "unavailable"`; coaching text must not supply missing measurements. Never return mock/sample HUD data or placeholder playback URLs, including sandbox hosts under the reserved `.invalid` suffix.

On web and mobile, the pre-upload HUD is empty: no sample clip or telemetry. Completed CV jobs emit the versioned `cv_v1` HUD with video metadata, pose frames, stroke phases and biomechanics; legacy completed clips keep their unversioned HUD shape.

Only an eligible owner with current consent covering the clip and its succeeded job can renew a short-lived signed HTTPS playback URL via `GET /ai-coach/clips/{uploadId}/playback`. The delivery layer checks that the grant is still active on every request, including seeks; it advertises `Accept-Ranges: bytes` and serves valid ranges as HTTP `206 Partial Content` with `Content-Range`. Clip or job deletion or consent revocation invalidates existing grants immediately, not just at expiry.

Every signed media response, including `200` and `206`, sends `Cache-Control: private, no-store` and `X-Content-Type-Options: nosniff`. On clip deletion or consent revocation, atomically fence in-flight writes and enqueue a durable hard purge of covered source and playback media (including stored versions), derived pose/HUD data, and any worker or provider copies. Require provider deletion support before sending clip data. Purge retries must not make artifacts visible or allow re-consent to restore them.

Keep [ADR 0006](0006-ai-coach-jobs.md)'s SQS/outbox, lease, quota, spend and retry guarantees. The target is under 120 seconds from admission after upload through HUD availability, including queue time. Reject inputs beyond the verified processing limits instead of silently dropping frames to fit the budget.

**Founder gate:** Approve processing limits and cost/quality targets against real-clip evals before rollout. **Security gate:** Approve consent, retention and deletion, upload validation, and grant revocation; verify valid and invalid byte ranges, owner isolation, expiry and post-deletion denial on web and mobile.
