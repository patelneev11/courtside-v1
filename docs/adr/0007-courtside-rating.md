# 0007 — Courtside rating for local ladders

**Status:** Proposed — founder gate

## Problem

The spec uses UTR on the Player Card and for matchmaking, and calls for verified results on local ladders. Availability and usage rights for UTR data are not established; a Courtside ladder score must not be represented as UTR.

## Options

- **Use UTR for all rankings:** externally recognizable, but depends on authorized access and coverage.
- **Glicko-2:** models uncertainty and inactivity, with more tuning and explanation.
- **Elo:** transparent, incremental and replayable from verified singles results.

## Decision

Use versioned, singles-only Elo for the Courtside ladder. Start at 1500 and label players provisional until five rated matches. For players A and B with pre-match ratings `RA` and `RB`, compute `E = 1 / (1 + 10^((RB - RA) / 400))`; add `32 × (S − E)` to A and subtract it from B, where `S` is 1 for a win and 0 for a loss. Round for display only. Do not rate unplayed, disputed or unverified results. A rated result needs both players' confirmation or authorized organizer verification.

Apply each result exactly once in verified-event order, using an immutable match ID and monotonic sequence. Corrections supersede the result and trigger replay in the same order. Keep UTR as a separate attributed field and use it for spec matchmaking only when authorized and available; don't convert or infer UTR from Elo.

**Founder gate:** Approve the singles-only ladder launch scope and any UTR access agreement. If licensed UTR data is unavailable, choose explicitly whether to defer UTR-based matchmaking or approve a clearly labeled Courtside fallback; do not silently substitute it.
