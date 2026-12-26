import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { loadPhase2Config } from './phase2-config.mjs';

const config = loadPhase2Config();
const { playerToken, coachToken } = config;
const publicCoachFields = ['userId', 'displayName', 'bio', 'certifications', 'playingBackground',
  'hourlyRateCents', 'homeCity', 'homeState'].sort();
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const timestamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/;

async function request(path, { token = playerToken, method = 'GET', status = 200, code,
  body, headers } = {}) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  const label = `${method} ${path.split('?')[0]}`;
  let result;
  try {
    result = await fetch(config.baseUrl + '/api/v1' + path, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(raw !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      body: raw,
      redirect: 'error',
      signal: AbortSignal.timeout(config.timeout),
    });
  } catch {
    assert.fail(`${label} failed to reach the configured sandbox`);
  }
  assert.equal(result.status, status, `${label}: unexpected HTTP status`);
  if (status === 204) return;
  assert.equal(result.headers.get('cache-control'), 'no-store', label);
  assert.match(result.headers.get('content-type') ?? '', /^application\/json(?:;|$)/i, label);
  const data = await result.json().catch(() => assert.fail(`${label}: invalid JSON`));
  if (code) {
    const error = data?.error;
    assert(error && typeof error === 'object' && !Array.isArray(error), `${label}: missing error envelope`);
    assert.equal(error.code, code, label);
    assert(typeof error.message === 'string' && error.message.length > 0, `${label}: missing error message`);
    assert(error.details && typeof error.details === 'object' && !Array.isArray(error.details), `${label}: invalid error details`);
    assert(typeof error.requestId === 'string' && error.requestId.length > 0, `${label}: missing request ID`);
  }
  return data;
}

async function list(path, query = {}) {
  const items = [];
  const cursors = new Set();
  let cursor = null;
  do {
    const params = new URLSearchParams({ ...query, ...(cursor === null ? {} : { cursor }) });
    const page = await request(`${path}?${params}`);
    assert(Array.isArray(page.items), `${path}: expected an items array`);
    assert(page.nextCursor === null || (typeof page.nextCursor === 'string' && page.nextCursor.length > 0),
      `${path}: invalid nextCursor`);
    assert(!cursors.has(page.nextCursor), `${path}: repeated nextCursor`);
    items.push(...page.items);
    cursor = page.nextCursor;
    cursors.add(cursor);
  } while (cursor !== null);
  return items;
}

function checkFields(data, expected) {
  for (const [key, value] of Object.entries(expected)) assert.deepEqual(data[key], value, key);
}

test('profiles reject missing authentication and the wrong role', async () => {
  for (const [role, wrongToken] of [['player', coachToken], ['coach', playerToken]]) {
    const path = `/profiles/${role}/me`;
    for (const method of ['GET', 'PUT']) {
      const body = method === 'PUT' ? {} : undefined;
      await request(path, { token: null, method, body, status: 401, code: 'UNAUTHENTICATED' });
      await request(path, { token: wrongToken, method, body, status: 403, code: 'FORBIDDEN' });
    }
  }
});

test('sets up and replaces a Player Card without changing its seeded rating', async () => {
  const path = '/profiles/player/me';
  const fields = {
    displayName: 'E2E Player', selfReportedUtr: 7.25, selfReportedNtrp: 4.5,
    dominantHand: 'left', backhandStyle: 'two_handed', preferredSurface: 'hard',
    homeCity: 'Chicago', homeState: 'IL', homeZip: '60601', homeRadiusMiles: 25,
  };
  const created = await request(path, {
    method: 'PUT', body: { ...fields, provisionalSkillBand: '4.5' }, status: 201,
  });
  checkFields(created, { ...fields, courtsideRating: 1600, ratingConfidence: 'provisional' });
  assert(typeof created.userId === 'string' && uuid.test(created.userId), 'expected player UUID');
  assert(!Object.hasOwn(created, 'provisionalSkillBand'), 'setup band must not be returned');
  const replaced = await request(path, { method: 'PUT', body: { displayName: 'E2E Player Updated' } });
  checkFields(replaced, {
    displayName: 'E2E Player Updated', homeRadiusMiles: 15, selfReportedUtr: null,
    homeCity: null, userId: created.userId, courtsideRating: 1600,
    ratingConfidence: created.ratingConfidence, subscriptionTier: created.subscriptionTier,
  });
  await request(path, {
    method: 'PUT', body: { provisionalSkillBand: '3.5' }, status: 409, code: 'PROFILE_ALREADY_INITIALIZED',
  });
  assert.deepEqual(await request(path), replaced);
});

test('publishes an adult coach, exposes only public fields, and hides private coaches', async () => {
  const path = '/profiles/coach/me';
  const profile = {
    displayName: 'E2E Coach', bio: 'Sandbox coaching profile', certifications: ['PTR'],
    playingBackground: 'Club tennis', hourlyRateCents: 7500, homeCity: 'Chicago', homeState: 'IL',
  };
  const created = await request(path, {
    token: coachToken, method: 'PUT', body: { ...profile, isPublic: false }, status: 201,
  });
  assert(typeof created.userId === 'string' && uuid.test(created.userId), 'expected coach UUID');
  checkFields(created, { ...profile, isPublic: false });
  const detail = `/coaches/${created.userId}`;
  assert(!(await list('/coaches')).some(({ userId }) => userId === created.userId), 'listed a private coach');
  await request(detail, { status: 404, code: 'COACH_NOT_FOUND' });
  await request(`/coaches/${randomUUID()}`, { status: 404, code: 'COACH_NOT_FOUND' });
  const published = await request(path, { token: coachToken, method: 'PUT', body: { ...profile, isPublic: true } });
  checkFields(published, { ...profile, userId: created.userId, isPublic: true });
  const owned = await request(path, { token: coachToken });
  checkFields(owned, { ...profile, userId: created.userId, isPublic: true });
  const directory = await list('/coaches', { city: profile.homeCity, state: profile.homeState });
  const listed = directory.find(({ userId }) => userId === created.userId);
  assert(listed, 'the adult public coach was not listed');
  const publicDetail = await request(detail);
  for (const data of [...directory, publicDetail]) {
    assert(!Object.hasOwn(data, 'stripeConnectAccountId'), 'directory response includes private payout metadata');
    assert.deepEqual(Object.keys(data).sort(), publicCoachFields);
  }
  checkFields(listed, { ...profile, userId: created.userId });
  assert.deepEqual(publicDetail, listed);
});

test('denies minor coach publication', { skip: !config.minorCoachToken && 'set E2E_MINOR_COACH_TOKEN' }, async () => {
  await request('/profiles/coach/me', {
    token: config.minorCoachToken, method: 'PUT', body: { isPublic: true },
    status: 403, code: 'MINOR_COACH_PUBLICATION_FORBIDDEN',
  });
});

test('excludes the seeded minor coach from directory list and detail', {
  skip: !(config.minorCoachId || config.minorCoachToken) && 'set a minor coach fixture',
}, async () => {
  const minorId = config.minorCoachId ?? (await request('/me', { token: config.minorCoachToken })).id;
  assert(typeof minorId === 'string' && uuid.test(minorId), 'expected minor coach UUID');
  assert(!(await list('/coaches')).some(({ userId }) => userId === minorId), 'listed a minor coach');
  await request(`/coaches/${minorId}`, { status: 404, code: 'COACH_NOT_FOUND' });
});

const window = () => ({
  startsAt: new Date().toISOString(),
  endsAt: new Date(Date.now() + 14 * 86400_000).toISOString(),
});
const availabilityPath = (id) => `/clubs/${id}/availability`;

function selectClub(clubs, mode, id) {
  const club = clubs.find((entry) => entry.bookingMode === mode && (!id || entry.id === id));
  assert(club && typeof club.id === 'string' && uuid.test(club.id), `missing ${mode} club fixture`);
  assert(['name', 'city', 'state', 'timezone'].every((key) => typeof club[key] === 'string' && club[key]),
    `invalid ${mode} club fields`);
  assert(['supportsHold', 'supportsCancel', 'supportsWebhooks'].every((key) =>
    typeof club.capabilities?.[key] === 'boolean'), `invalid ${mode} club capabilities`);
  return club;
}

function checkSlot(slot, { startsAt, endsAt }) {
  assert(['slotRef', 'courtName', 'timezone'].every((key) => typeof slot[key] === 'string' && slot[key]),
    'missing slot fields');
  assert(typeof slot.currency === 'string' && /^[A-Z]{3}$/.test(slot.currency), 'invalid slot currency');
  assert(Number.isInteger(slot.priceCents) && slot.priceCents >= 0, 'invalid slot price');
  assert([slot.startsAt, slot.endsAt].every((date) => typeof date === 'string' && timestamp.test(date) &&
    Number.isFinite(Date.parse(date))), 'invalid slot timestamps');
  assert(Date.parse(slot.startsAt) >= Date.parse(startsAt) && Date.parse(slot.startsAt) < Date.parse(endsAt),
    'slot start is outside the requested window');
  assert(Date.parse(slot.endsAt) > Date.parse(slot.startsAt), 'slot must end after it starts');
}

test('discovers integrated slots and external booking links and rejects an invalid window', async () => {
  const clubs = await list('/clubs');
  const integrated = selectClub(clubs, 'integrated', config.integratedClubId);
  const external = selectClub(clubs, 'external_link', config.externalClubId);
  assert(typeof external.externalBookingUrl === 'string' && external.externalBookingUrl.startsWith('https://') &&
    URL.canParse(external.externalBookingUrl), 'expected an HTTPS external booking URL');
  const interval = window();
  const slots = await list(availabilityPath(integrated.id), interval);
  assert(slots.length > 0, 'integrated club has no slots in the next 14 days');
  slots.forEach((slot) => checkSlot(slot, interval));
  await request(`${availabilityPath(external.id)}?${new URLSearchParams(interval)}`, {
    status: 409, code: 'EXTERNAL_BOOKING_REQUIRED',
  });
  await request(`${availabilityPath(integrated.id)}?${new URLSearchParams({ ...interval, endsAt: interval.startsAt })}`, {
    status: 400, code: 'VALIDATION_ERROR',
  });
});

test('reports unavailable integrated providers', { skip: !config.unavailableClubId && 'set E2E_UNAVAILABLE_CLUB_ID' }, async () => {
  await request(`${availabilityPath(config.unavailableClubId)}?${new URLSearchParams(window())}`, {
    status: 503, code: 'BOOKING_PROVIDER_UNAVAILABLE',
  });
});

async function createHold(item, key) {
  const hold = await request('/bookings', { method: 'POST', status: 201, body: item,
    headers: { 'Idempotency-Key': key } });
  checkFields(hold, { item, status: 'pending', paymentState: 'requires_action' });
  assert(typeof hold.id === 'string' && uuid.test(hold.id), 'expected booking UUID');
  const secret = hold.paymentAction?.clientSecret;
  assert(typeof secret === 'string' && /^pi_[a-zA-Z0-9]+_secret_\S+$/.test(secret),
    'expected a Stripe PaymentIntent client secret');
  const { pricing } = hold;
  assert(typeof pricing?.currency === 'string' && /^[A-Z]{3}$/.test(pricing.currency), 'invalid booking currency');
  assert([pricing.subtotalCents, pricing.feeCents, pricing.totalCents].every((n) => Number.isInteger(n) && n >= 0) &&
    pricing.totalCents > 0 && pricing.subtotalCents + pricing.feeCents === pricing.totalCents, 'invalid server pricing');
  return hold;
}

async function sendStripeEvent(booking, type, { rejectSignature = false, replay = false } = {}) {
  const failed = type === 'payment_intent.payment_failed';
  const body = JSON.stringify({
    id: `evt_${randomUUID().replaceAll('-', '')}`, type, object: 'event', livemode: false,
    data: { object: {
      id: booking.paymentAction.clientSecret.split('_secret_')[0], object: 'payment_intent', livemode: false,
      amount: booking.pricing.totalCents, amount_received: failed ? 0 : booking.pricing.totalCents,
      currency: booking.pricing.currency.toLowerCase(), status: failed ? 'requires_payment_method' : 'succeeded',
      metadata: { bookingId: booking.id },
      ...(failed ? { last_payment_error: { type: 'card_error', code: 'expired_card' } } : {}),
    } },
  });
  const timestamp = Math.floor(Date.now() / 1000);
  const digest = createHmac('sha256', config.stripeWebhookSecret).update(`${timestamp}.${body}`).digest('hex');
  const send = (v1, status, code) => request('/webhooks/stripe', {
    token: null, method: 'POST', body, headers: { 'Stripe-Signature': `t=${timestamp},v1=${v1}` }, status, code,
  });
  if (rejectSignature) await send('0'.repeat(64), 400, 'INVALID_WEBHOOK_SIGNATURE');
  await send(digest, 204);
  if (replay) await send(digest, 204);
}

async function waitForBooking(id, status, paymentState) {
  const deadline = Date.now() + config.timeout;
  let booking;
  do {
    booking = await request(`/bookings/${id}`);
    if (booking.status === status && booking.paymentState === paymentState) return booking;
    if (Date.now() < deadline) await delay(Math.min(200, deadline - Date.now()));
  } while (Date.now() < deadline);
  checkFields(booking, { status, paymentState });
}

test('holds, replays and cancels a paid court booking; supports sandbox payment outcomes', async (t) => {
  const club = selectClub(await list('/clubs'), 'integrated', config.integratedClubId);
  const interval = window();
  const slots = await list(availabilityPath(club.id), interval);
  slots.forEach((slot) => checkSlot(slot, interval));
  const [first, second] = [...new Map(slots.filter(({ priceCents }) => priceCents > 0)
    .map((slot) => [slot.slotRef, slot])).values()];
  assert(first && (!config.stripeWebhookSecret || second), 'sandbox needs distinct paid slots for the configured scenarios');
  const item = { kind: 'court', clubId: club.id, slotRef: first.slotRef };
  const key = randomUUID();
  const hold = await createHold(item, key);
  const replayed = await createHold(item, key);
  assert.equal(replayed.id, hold.id, 'replaying the write created a different booking');
  await request('/bookings', {
    method: 'POST', body: { ...item, slotRef: second?.slotRef ?? randomUUID() },
    headers: { 'Idempotency-Key': key }, status: 409, code: 'IDEMPOTENCY_CONFLICT',
  });
  await t.test('accepts a signed test payment once and confirms the booking', {
    skip: !config.stripeWebhookSecret && 'set E2E_STRIPE_WEBHOOK_SECRET',
  }, async () => {
    await sendStripeEvent(hold, 'payment_intent.succeeded', { rejectSignature: true, replay: true });
    await waitForBooking(hold.id, 'confirmed', 'succeeded');
    const bookings = await list('/bookings');
    assert.equal(bookings.filter(({ id }) => id === hold.id).length, 1, 'expected one owned booking');
    checkFields(bookings.find(({ id }) => id === hold.id), { status: 'confirmed', paymentState: 'succeeded' });
  });
  const canceled = await request(`/bookings/${hold.id}/cancel`, {
    method: 'POST', headers: { 'Idempotency-Key': randomUUID() },
  });
  assert.equal(canceled.id, hold.id);
  assert(['cancelled', 'cancellation_pending'].includes(canceled.status), 'unexpected cancellation status');
  assert(['refunded', 'canceled'].includes(canceled.paymentState), 'unexpected cancellation payment state');

  await t.test('reports an expired card as a failed payment and booking', {
    skip: !config.stripeWebhookSecret && 'set E2E_STRIPE_WEBHOOK_SECRET',
  }, async () => {
    const expired = await createHold({ ...item, slotRef: second.slotRef }, randomUUID());
    await sendStripeEvent(expired, 'payment_intent.payment_failed');
    const failed = await waitForBooking(expired.id, 'failed', 'failed');
    assert.equal(failed.failureReason, 'card_expired');
  });
});
