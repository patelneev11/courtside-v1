import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { loadPhase2Config } from './phase2-config.mjs';

const exec = promisify(execFile);
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  key !== 'NODE_TEST_CONTEXT' && !key.startsWith('E2E_')));
const webhookSecret = 'whsec_loopback_fixture';
const ids = Object.fromEntries(['player', 'coach', 'minor', 'integrated', 'external', 'unavailable']
  .map((name) => [name, randomUUID()]));
const tokens = { player: 'loopback-player', coach: 'loopback-coach', minor: 'loopback-minor' };
const env = {
  E2E_PLAYER_TOKEN: tokens.player, E2E_COACH_TOKEN: tokens.coach,
  E2E_MINOR_COACH_TOKEN: tokens.minor, E2E_MINOR_COACH_USER_ID: ids.minor,
  E2E_STRIPE_WEBHOOK_SECRET: webhookSecret, E2E_UNAVAILABLE_CLUB_ID: ids.unavailable,
};
const now = () => new Date().toISOString();

function runPhase2(overrides = {}, extraEnv = {}, args = ['run', 'test:phase2']) {
  return exec(process.execPath, [process.env.npm_execpath, ...args], {
    cwd: new URL('../', import.meta.url),
    env: { ...cleanEnv, ...extraEnv, ...overrides },
    timeout: 30_000,
  });
}

function verifySignature(signature, raw) {
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(signature ?? '');
  if (!match || Math.abs(Date.now() / 1000 - Number(match[1])) > 300) return false;
  const expected = createHmac('sha256', webhookSecret).update(match[1] + '.').update(raw).digest();
  return timingSafeEqual(Buffer.from(match[2], 'hex'), expected);
}

function fixture() {
  const profiles = new Map();
  const bookings = new Map();
  const intents = new Map();
  const idempotency = new Map();
  const events = new Set();
  const audit = { requests: 0, replayedBookings: 0, duplicateEvents: 0, appliedEvents: 0 };
  const timezone = 'America/Chicago';
  const capabilities = { supportsHold: true, supportsCancel: true, supportsWebhooks: true };
  const club = (id, name, bookingMode, externalBookingUrl, flags = capabilities) =>
    ({ id, name, bookingMode, externalBookingUrl, capabilities: flags, city: 'Chicago', state: 'IL', timezone });
  const clubs = [
    club(ids.integrated, 'Loopback Courts', 'integrated', null),
    club(ids.external, 'External Courts', 'external_link', 'https://booking.example.test/courts',
      { supportsHold: false, supportsCancel: false, supportsWebhooks: false }),
    club(ids.unavailable, 'Offline Courts', 'integrated', null),
  ];
  const slots = [1, 2].map((day) => ({
    slotRef: `court-${day}`, courtName: `Court ${day}`, timezone, currency: 'USD', priceCents: 2000,
    startsAt: new Date(Date.now() + day * 86400_000).toISOString(),
    endsAt: new Date(Date.now() + day * 86400_000 + 3600_000).toISOString(),
  }));
  const coachDefaults = {
    displayName: null, bio: null, certifications: [], playingBackground: null, hourlyRateCents: null,
    homeCity: null, homeState: null, isPublic: false,
  };
  const playerDefaults = {
    displayName: null, selfReportedUtr: null, selfReportedNtrp: null, dominantHand: null, backhandStyle: null,
    preferredSurface: null, homeCity: null, homeState: null, homeZip: null, homeRadiusMiles: 15,
  };
  profiles.set('minor', { ...coachDefaults, userId: ids.minor, displayName: 'Seeded minor coach', isPublic: true });
  const directory = () => [...profiles].filter(([owner, profile]) => owner === 'coach' && profile.isPublic)
    .map(([, { userId, displayName, bio, certifications, playingBackground, hourlyRateCents, homeCity, homeState }]) =>
      ({ userId, displayName, bio, certifications, playingBackground, hourlyRateCents, homeCity, homeState }));

  const server = createServer(async (req, res) => {
    audit.requests++;
    const send = (status, data) => {
      if (status === 204) return res.writeHead(status).end();
      res.writeHead(status, { 'cache-control': 'no-store', 'content-type': 'application/json' })
        .end(JSON.stringify(data));
    };
    const error = (status, code) => send(status, { error: { code, message: code, details: {}, requestId: randomUUID() } });
    const url = new URL(req.url, 'http://127.0.0.1');
    if (!url.pathname.startsWith('/api/v1/')) return error(404, 'NOT_FOUND');
    const path = url.pathname.slice('/api/v1'.length);
    const query = url.searchParams;
    const page = (items) => {
      const cursor = query.get('cursor') ?? '0';
      const offset = Number(cursor);
      if (!/^\d+$/.test(cursor) || offset > items.length) return error(400, 'VALIDATION_ERROR');
      return send(200, { items: items.slice(offset, offset + 1),
        nextCursor: offset + 1 < items.length ? String(offset + 1) : null });
    };
    const locationMatches = (city, state) => (!query.has('city') || city === query.get('city')) &&
      (!query.has('state') || state === query.get('state'));
    const method = req.method;
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    if (path === '/webhooks/stripe' && method === 'POST' && !verifySignature(req.headers['stripe-signature'], raw)) {
      return error(400, 'INVALID_WEBHOOK_SIGNATURE');
    }
    let body;
    try {
      if (raw.length) body = JSON.parse(raw);
    } catch {
      return error(400, 'VALIDATION_ERROR');
    }
    if (path === '/webhooks/stripe' && method === 'POST') {
      const { id, type, data, livemode } = body ?? {};
      const intent = data?.object;
      const booking = bookings.get(intents.get(intent?.id));
      if (typeof id !== 'string' || livemode !== false || intent?.livemode !== false || !booking ||
          intent.amount !== booking.pricing.totalCents || intent.currency !== booking.pricing.currency.toLowerCase() ||
          !['payment_intent.succeeded', 'payment_intent.payment_failed'].includes(type)) {
        return error(400, 'VALIDATION_ERROR');
      }
      if (events.has(id)) {
        audit.duplicateEvents++;
        return send(204);
      }
      if (booking.status !== 'pending') return error(400, 'VALIDATION_ERROR');
      if (type === 'payment_intent.succeeded') {
        Object.assign(booking, { status: 'confirmed', paymentState: 'succeeded' });
      } else {
        if (intent.last_payment_error?.code !== 'expired_card') return error(400, 'VALIDATION_ERROR');
        Object.assign(booking, { status: 'failed', paymentState: 'failed', failureReason: 'card_expired' });
      }
      Object.assign(booking, { paymentAction: null, updatedAt: now() });
      events.add(id);
      audit.appliedEvents++;
      return send(204);
    }
    const owner = Object.keys(tokens).find((role) => req.headers.authorization === `Bearer ${tokens[role]}`);
    if (!owner) return error(401, 'UNAUTHENTICATED');
    if (path === '/me' && method === 'GET') {
      return send(200, {
        id: ids[owner], email: `${owner}@example.test`, emailVerified: null, name: null, image: null,
        roles: [owner === 'minor' ? 'coach' : owner], isMinor: owner === 'minor', createdAt: now(), updatedAt: now(),
      });
    }
    const role = /^\/profiles\/(player|coach)\/me$/.exec(path)?.[1];
    if (role) {
      if (role !== (owner === 'minor' ? 'coach' : owner)) return error(403, 'FORBIDDEN');
      const existing = profiles.get(owner);
      if (method === 'GET') return existing ? send(200, existing) : error(404, 'PROFILE_NOT_FOUND');
      if (method !== 'PUT' || !body || typeof body !== 'object' || Array.isArray(body)) {
        return error(400, 'VALIDATION_ERROR');
      }
      if (owner === 'minor' && body.isPublic === true) return error(403, 'MINOR_COACH_PUBLICATION_FORBIDDEN');
      const { provisionalSkillBand, ...editable } = body;
      const defaults = role === 'coach' ? coachDefaults : playerDefaults;
      const ratings = { '3.0': 1300, '3.5': 1400, '4.0': 1500, '4.5': 1600 };
      if (Object.keys(editable).some((key) => !Object.hasOwn(defaults, key)) ||
          (Object.hasOwn(body, 'provisionalSkillBand') && (role !== 'player' ||
            !Object.hasOwn(ratings, provisionalSkillBand)))) return error(400, 'VALIDATION_ERROR');
      if (existing && provisionalSkillBand !== undefined) return error(409, 'PROFILE_ALREADY_INITIALIZED');
      const owned = role === 'player' ? {
        courtsideRating: existing?.courtsideRating ?? (ratings[provisionalSkillBand] ?? 1500),
        ratingConfidence: 'provisional', subscriptionTier: 'qualis',
      } : { subscriptionTier: 'starter_coach', stripeConnectAccountId: 'acct_loopback_fixture' };
      const profile = { ...defaults, ...editable, ...owned, userId: ids[owner],
        createdAt: existing?.createdAt ?? now(), updatedAt: now() };
      profiles.set(owner, profile);
      return send(existing ? 200 : 201, profile);
    }
    if (path === '/coaches' && method === 'GET') {
      return page(directory().filter(({ homeCity, homeState }) => locationMatches(homeCity, homeState)));
    }
    if (path.startsWith('/coaches/') && method === 'GET') {
      const coach = directory().find(({ userId }) => path === `/coaches/${userId}`);
      return coach ? send(200, coach) : error(404, 'COACH_NOT_FOUND');
    }
    if (path === '/clubs' && method === 'GET') {
      return page(clubs.filter(({ city, state }) => locationMatches(city, state)));
    }
    const clubId = /^\/clubs\/([^/]+)\/availability$/.exec(path)?.[1];
    if (clubId && method === 'GET') {
      const start = Date.parse(query.get('startsAt'));
      const end = Date.parse(query.get('endsAt'));
      if (!(start < end)) return error(400, 'VALIDATION_ERROR');
      const selected = clubs.find(({ id }) => id === clubId);
      if (!selected) return error(404, 'CLUB_NOT_FOUND');
      if (selected.bookingMode === 'external_link') return error(409, 'EXTERNAL_BOOKING_REQUIRED');
      if (clubId === ids.unavailable) return error(503, 'BOOKING_PROVIDER_UNAVAILABLE');
      return page(slots.filter(({ startsAt, slotRef }) => Date.parse(startsAt) >= start && Date.parse(startsAt) < end &&
        ![...bookings.values()].some(({ item, status }) => item.slotRef === slotRef && ['pending', 'confirmed'].includes(status))));
    }
    if (path === '/bookings' && method === 'GET') return page(owner === 'player' ? [...bookings.values()] : []);
    const bookingId = /^\/bookings\/([^/]+)(?:\/cancel)?$/.exec(path)?.[1];
    const booking = owner === 'player' && bookings.get(bookingId);
    if (bookingId && method === 'GET' && !path.endsWith('/cancel')) {
      return booking ? send(200, booking) : error(404, 'BOOKING_NOT_FOUND');
    }
    if (method === 'POST' && (path === '/bookings' || (bookingId && path.endsWith('/cancel')))) {
      if (owner !== 'player') return error(403, 'FORBIDDEN');
      const key = req.headers['idempotency-key'];
      if (!key || key.length > 255) return error(400, 'VALIDATION_ERROR');
      const fingerprint = JSON.stringify([path, body?.kind, body?.clubId, body?.slotRef]);
      const previous = idempotency.get(key);
      if (previous) {
        if (fingerprint !== previous.fingerprint) return error(409, 'IDEMPOTENCY_CONFLICT');
        if (!bookingId) audit.replayedBookings++;
        return send(previous.status, previous.data);
      }
      const remember = (status, data) => {
        idempotency.set(key, { fingerprint, status, data: structuredClone(data) });
        return send(status, data);
      };
      if (bookingId) {
        if (!booking) return error(404, 'BOOKING_NOT_FOUND');
        if (!['pending', 'confirmed'].includes(booking.status)) return error(409, 'CANCELLATION_NOT_ALLOWED');
        Object.assign(booking, { status: 'cancelled', paymentState: booking.paymentState === 'succeeded' ? 'refunded' : 'canceled',
          paymentAction: null, updatedAt: now() });
        return remember(200, booking);
      }
      if (body?.kind !== 'court' || typeof body.clubId !== 'string' || !body.slotRef ||
          Object.keys(body).length !== 3) return error(400, 'VALIDATION_ERROR');
      if (body.clubId === ids.unavailable) return error(503, 'BOOKING_PROVIDER_UNAVAILABLE');
      const slot = body.clubId === ids.integrated && slots.find(({ slotRef }) => slotRef === body.slotRef);
      if (!slot) return error(404, 'BOOKABLE_ITEM_NOT_FOUND');
      if ([...bookings.values()].some(({ item, status }) => item.slotRef === body.slotRef &&
          ['pending', 'confirmed'].includes(status))) return error(409, 'BOOKING_CONFLICT');
      const id = randomUUID();
      const intent = `pi_${randomUUID().replaceAll('-', '')}`;
      const fee = Math.round(slot.priceCents * 0.08);
      const held = { id, item: body, status: 'pending', startsAt: slot.startsAt, endsAt: slot.endsAt, timezone,
        pricing: { currency: slot.currency, subtotalCents: slot.priceCents, feeCents: fee, totalCents: slot.priceCents + fee },
        paymentState: 'requires_action', failureReason: null, retryable: false,
        paymentAction: { clientSecret: `${intent}_secret_loopback` }, createdAt: now(), updatedAt: now() };
      bookings.set(id, held);
      intents.set(intent, id);
      return remember(201, held);
    }
    return error(404, 'NOT_FOUND');
  });
  return { server, audit, bookings };
}

async function listen(t) {
  const state = fixture();
  state.server.listen(0, '127.0.0.1');
  await once(state.server, 'listening');
  t.after(() => new Promise((resolve) => state.server.close(resolve)));
  return { ...state, base: `http://127.0.0.1:${state.server.address().port}` };
}

test('Phase 2 completes all scenarios on loopback without skips', async (t) => {
  const { base, audit, bookings } = await listen(t);
  const { stdout } = await runPhase2({ E2E_API_BASE_URL: base, ...env,
    E2E_INTEGRATED_CLUB_ID: ids.integrated, E2E_EXTERNAL_CLUB_ID: ids.external });
  assert.match(stdout, /ℹ tests 10\b/);
  assert.match(stdout, /ℹ pass 10\b/);
  assert.match(stdout, /ℹ skipped 0\b/);
  assert.equal(audit.replayedBookings, 1);
  assert.equal(audit.duplicateEvents, 1);
  assert.equal(audit.appliedEvents, 2);
  assert.deepEqual([...bookings.values()].map(({ status, paymentState, failureReason }) =>
    [status, paymentState, failureReason]), [
    ['cancelled', 'refunded', null], ['failed', 'failed', 'card_expired'],
  ]);
});

test('Phase 2 runs with only required settings and skips optional scenarios', async (t) => {
  const { base, audit, bookings } = await listen(t);
  const { stdout } = await runPhase2({
    E2E_API_BASE_URL: base, E2E_PLAYER_TOKEN: tokens.player, E2E_COACH_TOKEN: tokens.coach,
  });
  assert.match(stdout, /ℹ pass 5\b/);
  assert.match(stdout, /ℹ skipped 5\b/);
  assert.equal(audit.appliedEvents, 0);
  assert.deepEqual([...bookings.values()].map(({ status, paymentState }) => [status, paymentState]),
    [['cancelled', 'canceled']]);
});

test('npm test runs only the live Phase 2 suite when only the API origin is set', async (t) => {
  const { base, audit } = await listen(t);
  const { stdout } = await runPhase2({
    E2E_API_BASE_URL: base, E2E_PLAYER_TOKEN: tokens.player, E2E_COACH_TOKEN: tokens.coach,
  }, {}, ['test']);
  assert.match(stdout, /ℹ pass 5\b/);
  assert.doesNotMatch(stdout, /offline self-tests|test:live/);
  assert(audit.requests > 0, 'expected requests to the configured target');
});

async function expectConfigFailure(overrides, message, extraEnv) {
  await assert.rejects(runPhase2(overrides, extraEnv), (error) => {
    assert.equal(error.code, 1);
    const output = error.stdout + error.stderr;
    assert.match(output, /Phase 2 E2E configuration error:/);
    assert.match(output, message);
    return true;
  });
}

test('Phase 2 rejects a missing API origin', async () => {
  await expectConfigFailure(env, /set E2E_API_BASE_URL/);
});

test('Phase 2 rejects an invalid API origin', async () => {
  await expectConfigFailure({ ...env, E2E_API_BASE_URL: 'file:///api/v1' },
    /E2E_API_BASE_URL must be an HTTP\(S\) origin/);
});

test('Phase 2 rejects remote HTTP before making requests but accepts HTTPS and loopback HTTP', async () => {
  const baseUrl = 'http://staging.example.test';
  await expectConfigFailure({ ...env, E2E_API_BASE_URL: baseUrl }, /must use HTTPS for non-loopback hosts/);
  for (const allowed of [
    'https://staging.example.test', 'http://localhost:4000', 'http://127.0.0.1:4000', 'http://[::1]:4000',
  ]) {
    assert.equal(loadPhase2Config({ ...env, E2E_API_BASE_URL: allowed }).baseUrl, allowed);
  }
});

test('Phase 2 rejects a live Stripe key before any network call', async (t) => {
  const { base, audit } = await listen(t);
  await expectConfigFailure({ ...env, E2E_API_BASE_URL: base },
    /live Stripe keys are not allowed/, { STRIPE_TEST_GUARD_INPUT: 'sk_live_test' });
  assert.equal(audit.requests, 0);
});

test('Phase 2 validates required bearer tokens, optional fixture IDs and timeout', () => {
  const valid = { E2E_API_BASE_URL: 'https://api.example.test', E2E_PLAYER_TOKEN: tokens.player, E2E_COACH_TOKEN: tokens.coach };
  assert.equal(loadPhase2Config(valid).timeout, 15000);
  for (const [key, value] of [
    ['E2E_PLAYER_TOKEN', ''], ['E2E_COACH_TOKEN', 'two words'], ['E2E_INTEGRATED_CLUB_ID', 'club'],
    ['E2E_TIMEOUT_MS', '0'], ['E2E_TIMEOUT_MS', '1.25'],
  ]) {
    assert.throws(() => loadPhase2Config({ ...valid, [key]: value }), new RegExp(key));
  }
  for (const prefix of ['pk', 'rk']) {
    assert.throws(() => loadPhase2Config({ ...valid, STRIPE_TEST_GUARD_INPUT: `prefix ${prefix}_live_test` }),
      /live Stripe keys are not allowed/);
  }
});
