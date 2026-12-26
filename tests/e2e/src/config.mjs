const SELECTORS = {
  email: ['E2E_EMAIL_SELECTOR', 'input[name="email"]'],
  password: ['E2E_PASSWORD_SELECTOR', 'input[name="password"]'],
  submit: ['E2E_SUBMIT_SELECTOR', 'button[type="submit"]'],
  invalidEmail: ['E2E_INVALID_EMAIL_SELECTOR', '[data-testid="signup-email-error"]'],
  missingPassword: ['E2E_MISSING_PASSWORD_SELECTOR', '[data-testid="signup-password-error"]'],
  serverError: ['E2E_SERVER_ERROR_SELECTOR', '[data-testid="signup-server-error"]'],
  success: ['E2E_SUCCESS_SELECTOR', '[data-testid="signup-success"]'],
};

function configError(message) {
  return new Error(`E2E configuration error: ${message}. See tests/e2e/.env.example.`);
}

function origin(value, key) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw configError(`${key} must be an HTTP(S) origin`);
  }
  if (!/^https?:\/\//i.test(value) || !['http:', 'https:'].includes(url.protocol) ||
      url.username || url.password || url.pathname !== '/' || url.href !== url.origin + '/') {
    throw configError(`${key} must be an HTTP(S) origin without credentials, path, query or fragment`);
  }
  return url.origin;
}

function pathname(value, key) {
  if (!/^\/(?!\/)[^\s?#\\]*$/.test(value)) {
    throw configError(`${key} must be an absolute path such as /signup (without query or fragment)`);
  }
  return new URL(value, 'https://example.test').pathname;
}

export function loadConfig(names, env = process.env) {
  const prefixes = names.map((name) => `E2E_${name.toUpperCase()}`);
  const missing = prefixes.map((prefix) => `${prefix}_BASE_URL`).filter((key) => !env[key]?.trim());
  if (missing.length) {
    throw configError(`set ${missing.join(' and ')} to the local or staging target origin`);
  }

  const emailDomain = env.E2E_TEST_EMAIL_DOMAIN ?? 'example.test';
  if (emailDomain.length > 253 ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(emailDomain)) {
    throw configError('E2E_TEST_EMAIL_DOMAIN must be a valid sandbox email domain');
  }
  const password = env.E2E_TEST_PASSWORD ?? 'Courtside-E2E!7uM4pQ';
  if (!password.trim()) {
    throw configError('E2E_TEST_PASSWORD must not be blank when set');
  }
  const timeoutValue = env.E2E_TIMEOUT_MS ?? '15000';
  const timeout = Number(timeoutValue);
  if (!/^\d+$/.test(timeoutValue) || timeout < 1 || timeout > 2_147_483_647) {
    throw configError('E2E_TIMEOUT_MS must be a positive integer in milliseconds (max 2147483647)');
  }
  const selectors = Object.fromEntries(Object.entries(SELECTORS).map(([name, [key, fallback]]) => {
    const selector = env[key] ?? fallback;
    if (!selector.trim()) {
      throw configError(`${key} must be a non-empty CSS selector`);
    }
    return [name, selector];
  }));

  const targets = prefixes.map((prefix, index) => {
    const baseKey = `${prefix}_BASE_URL`;
    const pathKey = `${prefix}_SIGNUP_PATH`;
    const postBaseKey = `${prefix}_SIGNUP_POST_BASE_URL`;
    const postPathKey = `${prefix}_SIGNUP_POST_PATH`;
    const base = origin(env[baseKey], baseKey);
    const path = pathname(env[pathKey] ?? '/signup', pathKey);
    const postBase = origin(env[postBaseKey] ?? base, postBaseKey);
    const postPath = pathname(env[postPathKey] ?? path, postPathKey);
    return { name: names[index], pageUrl: base + path, postUrl: postBase + postPath };
  });
  return { targets, emailDomain, password, timeout, selectors };
}
