# 0012 — Public Courts, starting in Chicago

**Status:** Proposed — founder and security gates

## Problem

Chicago park players need to find playable public courts and decide whether the trip is worth it. Club booking availability does not cover walk-up parks. [Lobsy](https://playlobsy.com/) addresses the related problem of finding nearby tennis partners; its [App Store listing](https://apps.apple.com/us/app/lobsy-find-tennis-now/id6844250936) also describes mapping public courts and distinguishing walk-up from booking-required courts. Neither source establishes crowdsourced wait or surface reporting; those are Courtside requirements.

## Options

- **Fold parks into reservations:** reuses booking surfaces but implies that an estimate is a reservable slot.
- **Offer a dedicated Public Parks tab:** separates official directory facts and recent player reports from club reservations.

## Decision

Create a **Public Courts (Public Parks)** tab alongside club reservations. Scope verified facilities to a US city record with a stable slug and an `active`, `coming_soon` or `planned` status. Launch with `chicago` active; `new-york-city` and `san-francisco` can start as planned, and more US cities use the same model. Only active cities publish courts and accept activity. In Chicago, reconcile the [City's facility dataset](https://data.cityofchicago.org/Parks-Recreation/Parks-Chicago-Park-District-Facilities-current-/5yyk-qt9y) with the [Park District tennis directory](https://www.chicagoparkdistrict.com/facilities/tennis-courts). Record source provenance and publish park name, neighborhood, facility coordinates, court count, playing surface (including clay, hard and grass), indoor/outdoor venue type, lights and local lights-off time, access rules and amenities. Verify supplemental fields; leave unknowns null.

Accept reports only from authenticated, screened adults who consent to a one-time coarse proximity check. Round coordinates on device to two decimals, check a 2 km radius, and discard the inputs without logging. This is an abuse signal, not proof of presence. Rate-limit by account and court; deduplicate retries, exclude suspicious or moderated reports, and keep only each player's latest eligible report per facility. Reports carry open courts, wait minutes, surface condition (dry, damp, wet or unplayable), issues (cracks, damaged/missing nets, lights out or standing water), crowdedness and an optional private note.

For both check-ins and directory search, send only two-decimal coordinates and reject finer precision server-side. Fetch search results without browser navigation so the coordinates do not enter page history; redact query values at the CDN, proxy and application before any access logs, traces or analytics are recorded. Do not echo user coordinates or include them in pagination links or tokens.

Publish only aggregates: lower median for opens and wait, most frequent condition and crowdedness (ties favor worse conditions), and the union of reported issues. Mark stale at 45 minutes; expire reports at 60 minutes. Round public timestamps down to 15-minute UTC buckets. With no reports, show **No recent check-ins**. Never publish check-in identities, notes or GPS, or seed fake player reports, runs or matches.

Screened adults can organize a dated, park-scoped open-play run. Require `endsAt` after `startsAt` and at most six hours later; return HTTP `400 VALIDATION_ERROR` if the duration exceeds six hours. Cap singles at two and doubles at four; a group run must use a cap allowed by the facility's configured limit. Count the host. Atomically join until capacity, then show **Full** and offer the waitlist; when a confirmed place opens, promote the earliest eligible waiter in the same transaction. Runs are coordination, not public-court reservations or availability guarantees.

Omit a run before pagination and counts if the viewer and any existing participant (host or joined member) have blocked one another. Joining that run returns the same `404 PUBLIC_COURT_RUN_NOT_FOUND` as a missing run, with no membership or capacity details; recheck blocks before replaying a join result or promoting a waiter.

Offer Courtside matchmaking in the park flow. Use the player's stated park interest, playstyle similarity, self-reported UTR or Courtside Elo; never infer interests from GPS or check-in history. Offer optional playstyle and rating bounds on runs. Only opted-in screened adults can be recommended to other screened adults; filter either-direction blocks and minors before scoring. An empty result stays empty.

Enable and force PostgreSQL RLS for private check-ins and notes, run memberships, and matchmaking preferences. Use `courtside_app` with transaction-local `app.current_user_id` for user-scoped access, and narrowly scoped `courtside_service` policies and grants for server-side aggregate recomputation and atomic waitlist promotion only.

Screened adults use `GET` and `PUT /public-courts/me/matchmaking-preferences` to read and replace their own opt-in, park interests, playstyle and rating sharing, and optional preferred formats. Default to opted out and no sharing; opting out immediately removes the player from recommendations.

**Founder gate:** Approve initial coverage, access labels and policy for each new city. **Security gate:** Approve consent, moderation and retention; verify age and block exclusions, concurrent caps/waitlists, stale and empty states, and no exposure of private player location.
