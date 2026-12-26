import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { chromium, devices } from 'playwright';
import { loadConfig } from './config.mjs';

const requestedTarget = process.argv[2];
const names = requestedTarget === undefined ? ['web', 'mobile'] : [requestedTarget];
assert(names.every((name) => name === 'web' || name === 'mobile'), 'Expected web or mobile');
const { targets, emailDomain, password, timeout, selectors } = loadConfig(names);

let browser;
before(async () => {
  browser = await chromium.launch({ timeout });
});
after(async () => {
  await browser?.close();
});

const uniqueEmail = () => `courtside-smoke-${randomUUID()}@${emailDomain}`;

async function fill(field, value, name) {
  try {
    await field.fill(value);
  } catch {
    assert.fail(`Could not fill the sign-up ${name} field; check its visibility and selector`);
  }
}

async function withForm(target, exercise) {
  const context = await browser.newContext({
    ...(target.name === 'mobile' ? devices['Pixel 7'] : {}),
    serviceWorkers: 'block',
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(timeout);
    page.setDefaultNavigationTimeout(timeout);
    const response = await page.goto(target.pageUrl, { waitUntil: 'domcontentloaded' });
    assert(response?.ok(), `Could not load ${target.name} sign-up page: HTTP ${response?.status()}`);
    const form = Object.fromEntries(Object.entries(selectors).map(([name, css]) =>
      [name, page.locator(`css=${css}`)]));
    await form.email.waitFor({ state: 'visible' });
    await form.success.waitFor({ state: 'hidden' });
    await exercise(page, form);
  } finally {
    await context.close();
  }
}

async function fillCredentials(form, { email = uniqueEmail(), secret = password } = {}) {
  await fill(form.email, email, 'email');
  await fill(form.password, secret, 'password');
}

async function submit(form) {
  await fillCredentials(form);
  await form.submit.click();
}

async function expectRejection(page, form, field, error, validity, overrides) {
  const signUpUrl = page.url();
  await error.waitFor({ state: 'hidden' });
  await field.evaluate((element, flag) => {
    element.addEventListener('invalid', () => {
      if (element.validity[flag]) element.dataset.e2eSignupInvalid = 'true';
    }, { once: true });
  }, validity);
  await fillCredentials(form, overrides);
  await form.submit.waitFor({ state: 'visible' });
  if (await form.submit.isDisabled()) {
    assert(await error.isVisible() || (page.url() === signUpUrl && await field.isVisible()),
      'Submit is disabled, but the sign-up form and field error are not visible');
  } else {
    await form.submit.click();
    if (await field.getAttribute('data-e2e-signup-invalid') !== 'true') {
      await error.waitFor({ state: 'visible' });
    }
  }
  assert.equal(await form.success.isVisible(), false, 'Sign-up incorrectly reported success');
}

for (const target of targets) {
  describe(`${target.name} sign-up`, () => {
    it('creates a new account and reaches visible sign-up confirmation', async () => {
      await withForm(target, async (_page, form) => {
        await submit(form);
        await form.success.waitFor({ state: 'visible' });
      });
    });

    it('rejects an invalid email', async () => {
      await withForm(target, async (page, form) => {
        await expectRejection(page, form, form.email, form.invalidEmail, 'typeMismatch', { email: 'not-an-email' });
      });
    });

    it('rejects a missing password', async () => {
      await withForm(target, async (page, form) => {
        await expectRejection(page, form, form.password, form.missingPassword, 'valueMissing', { secret: '' });
      });
    });

    it('shows an error when the sign-up server returns HTTP 500', async () => {
      await withForm(target, async (page, form) => {
        await form.serverError.waitFor({ state: 'hidden' });
        const isSignupUrl = (url) => url.origin + url.pathname === target.postUrl;
        const injectedHeader = 'x-e2e-injected-500';
        const intercepted = new Set();
        await page.route(isSignupUrl, async (route) => {
          const request = route.request();
          if (request.method() !== 'POST') {
            return route.fallback();
          }
          intercepted.add(request);
          const requestOrigin = request.headers().origin;
          await route.fulfill({
            status: 500,
            json: { code: 'INTERNAL_ERROR', message: 'Sign-up failed' },
            headers: {
              [injectedHeader]: '1',
              ...(requestOrigin ? {
                'access-control-allow-origin': requestOrigin,
                'access-control-allow-credentials': 'true',
              } : {}),
            },
          });
        });
        const [response] = await Promise.all([
          page.waitForResponse((response) =>
            isSignupUrl(new URL(response.url())) && response.request().method() === 'POST' &&
            response.status() === 500,
          ).catch(() => assert.fail(
            `Did not observe the injected HTTP 500 for ${target.postUrl}; check the sign-up POST configuration`)),
          submit(form),
        ]);
        assert(intercepted.has(response.request()) && response.headers()[injectedHeader] === '1',
          `HTTP 500 for ${target.postUrl} was not injected; configure the initial sign-up POST URL before any redirect`);
        await form.serverError.waitFor({ state: 'visible' });
        assert.equal(await form.success.isVisible(), false, 'Sign-up incorrectly reported success');
      });
    });
  });
}
