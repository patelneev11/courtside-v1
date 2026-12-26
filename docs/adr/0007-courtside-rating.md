# 0007 — Courtside rating

**Status:** Proposed — founder gate

## Problem

V1 needs a Courtside-owned skill rating for division placement, ladders and partner matching. Official UTR and WTN data depend on partnerships; self-reported skill data is not verified.

## Options

- **Use UTR for all rankings:** externally recognizable, but depends on authorized access and coverage.
- **Glicko-2:** models uncertainty and inactivity, with more tuning and explanation.
- **Elo:** transparent, incremental and replayable from verified singles results.

## Decision

Use versioned singles Elo in `packages/competition`. At signup, players can self-report UTR or NTRP. Use those reports or the player’s self-assessed skill to select a provisional pilot skill band; seed bands 3.0, 3.5, 4.0 and 4.5 at 1300, 1400, 1500 and 1600 respectively. The player confirms the band; use 1500 if no band is selected. These are internal starting values, not official rating conversions. Label confidence provisional until five rated matches.

For players A and B, compute `E = 1 / (1 + 10^((RB - RA) / 400))`; add `32 × (S − E)` to A and subtract it from B, where `S` is 1 for a win and 0 for a loss. Round only for display. Rate only played results confirmed by both players or resolved through authorized review; exclude open disputes and forfeits. Apply each result once in confirmation order and replay corrections. Use Courtside rating for division placement and matching; label UTR/NTRP separately as self-reported.

**Founder gate:** Approve the v1 competition scope. Official UTR or WTN syncing stays off until a partnership is signed and is not part of v1.
