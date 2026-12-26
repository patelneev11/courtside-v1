const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function configError(message) {
  return new Error(`Phase 2 E2E configuration error: ${message}. See tests/e2e/.env.example.`);
}

export function loadPhase2Config(env = process.env) {
  if (Object.values(env).some((value) => /(?:sk|pk|rk)_live_/.test(value))) {
    throw configError('live Stripe keys are not allowed');
  }

  const value = (key, required = false) => {
    const entry = env[key];
    if (entry === undefined && !required) return undefined;
    if (!entry || !/^\S+$/.test(entry)) throw configError(`set ${key} to a non-empty value without whitespace`);
    return entry;
  };
  const optionalId = (key) => {
    const entry = value(key);
    if (entry && !ID.test(entry)) throw configError(`${key} must be a UUID`);
    return entry;
  };

  const base = value('E2E_API_BASE_URL', true);
  let url;
  try {
    url = new URL(base);
  } catch {
    throw configError('E2E_API_BASE_URL must be an HTTP(S) origin');
  }
  if (!/^https?:\/\/[^/\\?#]+\/?$/i.test(base) || url.username || url.password || url.pathname !== '/') {
    throw configError('E2E_API_BASE_URL must be an HTTP(S) origin without credentials, path, query or fragment');
  }
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw configError('E2E_API_BASE_URL must use HTTPS for non-loopback hosts');
  }
  const timeoutValue = value('E2E_TIMEOUT_MS') ?? '15000';
  const timeout = Number(timeoutValue);
  if (!/^\d+$/.test(timeoutValue) || timeout < 1 || timeout > 2_147_483_647) {
    throw configError('E2E_TIMEOUT_MS must be a positive integer in milliseconds (max 2147483647)');
  }

  return {
    baseUrl: url.origin,
    playerToken: value('E2E_PLAYER_TOKEN', true),
    coachToken: value('E2E_COACH_TOKEN', true),
    minorCoachToken: value('E2E_MINOR_COACH_TOKEN'),
    minorCoachId: optionalId('E2E_MINOR_COACH_USER_ID'),
    integratedClubId: optionalId('E2E_INTEGRATED_CLUB_ID'),
    externalClubId: optionalId('E2E_EXTERNAL_CLUB_ID'),
    stripeWebhookSecret: value('E2E_STRIPE_WEBHOOK_SECRET'),
    unavailableClubId: optionalId('E2E_UNAVAILABLE_CLUB_ID'),
    timeout,
  };
}
