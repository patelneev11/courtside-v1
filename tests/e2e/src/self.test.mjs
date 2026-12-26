import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  key !== 'NODE_TEST_CONTEXT' && !key.startsWith('E2E_')));

function runSmoke(overrides = {}, args = ['test']) {
  return exec(process.execPath, [process.env.npm_execpath, ...args], {
    cwd: new URL('../', import.meta.url),
    env: { ...cleanEnv, ...overrides },
    timeout: 60_000,
  });
}

const form = ({ hideServerError, customValidation, disableInvalidSubmit }) => `<!doctype html>
<html lang="en">
<meta name="viewport" content="width=device-width, initial-scale=1">
<form ${customValidation ? 'novalidate' : ''}>
  <label>Email <input name="email" type="email" required></label>
  <label>Password <input name="password" type="password" required></label>
  <button type="submit">Sign up</button>
</form>
<p data-testid="signup-email-error" hidden>Enter a valid email</p>
<p data-testid="signup-password-error" hidden>Enter a password</p>
<p data-testid="signup-success" hidden>Account created</p>
<p data-testid="signup-server-error" role="alert" hidden>Could not sign up</p>
<script>
  if (${disableInvalidSubmit}) {
    document.forms[0].addEventListener('input', (event) => {
      const { email, password } = event.currentTarget.elements;
      event.currentTarget.querySelector('button').disabled = !email.validity.valid || !password.validity.valid;
      document.querySelector('[data-testid="signup-email-error"]').hidden = !email.validity.typeMismatch;
    });
  }
  document.forms[0].addEventListener('submit', async (event) => {
    event.preventDefault();
    const { email, password } = event.target.elements;
    if (email.validity.typeMismatch) {
      document.querySelector('[data-testid="signup-email-error"]').hidden = false;
      return;
    }
    if (password.validity.valueMissing) {
      document.querySelector('[data-testid="signup-password-error"]').hidden = false;
      return;
    }
    const payload = Object.fromEntries(new FormData(event.target));
    payload.touch = navigator.maxTouchPoints > 0;
    payload.width = innerWidth;
    const response = await fetch(location.pathname + '/submit', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const result = await response.json();
    if (response.status === 201 && result.created === true) {
      document.querySelector('[data-testid="signup-success"]').hidden = false;
    } else if (!${hideServerError}) {
      document.querySelector('[data-testid="signup-server-error"]').hidden = false;
    }
  });
</script>`;

function fixture(accounts) {
  let redirectedPosts = 0;
  return createServer(async (req, res) => {
    if (req.method === 'GET' && ['/web', '/mobile', '/quiet-web', '/redirect-web'].includes(req.url)) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(form({
        hideServerError: req.url === '/quiet-web',
        customValidation: req.url !== '/web',
        disableInvalidSubmit: req.url === '/mobile',
      }));
    } else if (req.method === 'POST' && req.url === '/redirect-web/submit') {
      res.writeHead(307, { location: '/redirect-web/final' }).end();
    } else if (req.method === 'POST' &&
        ['/web/submit', '/mobile/submit', '/quiet-web/submit', '/redirect-web/final'].includes(req.url)) {
      req.setEncoding('utf8');
      let body = '';
      for await (const data of req) body += data;
      if (req.url === '/redirect-web/final' && ++redirectedPosts === 2) {
        res.writeHead(500, { 'content-type': 'application/json', 'x-e2e-injected-500': '1' }).end('{}');
        return;
      }
      let payload;
      try {
        payload = JSON.parse(body);
      } catch {
        res.writeHead(400).end('{}');
        return;
      }
      const { email, password, touch, width } = payload;
      if (typeof email !== 'string' || !email.endsWith('@example.test') ||
          typeof password !== 'string' || password.length < 12 || accounts.has(email)) {
        res.writeHead(400).end('{}');
        return;
      }
      accounts.set(email, { path: req.url, touch, width });
      res.writeHead(201, { 'content-type': 'application/json' }).end('{"created":true}');
    } else {
      res.writeHead(404).end();
    }
  });
}

test('the full smoke suite exercises working web and touch-mobile sign-up and rejects bad submissions', async (t) => {
  const accounts = new Map();
  const server = fixture(accounts);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const env = {
    E2E_WEB_BASE_URL: base,
    E2E_WEB_SIGNUP_PATH: '/web',
    E2E_WEB_SIGNUP_POST_PATH: '/web/submit',
    E2E_MOBILE_BASE_URL: base,
    E2E_MOBILE_SIGNUP_PATH: '/mobile',
    E2E_MOBILE_SIGNUP_POST_PATH: '/mobile/submit',
  };

  const { stdout } = await runSmoke(env);
  assert.match(stdout, /# tests 8\b/);
  assert.match(stdout, /# pass 8\b/);
  assert.match(stdout, /# skipped 0\b/);
  assert.equal(accounts.size, 2, 'only the two successful submissions should reach the fixture');
  assert.deepEqual([...accounts.values()].map(({ path, touch, width }) => [path, touch, width < 500]), [
    ['/web/submit', false, false],
    ['/mobile/submit', true, true],
  ]);

  await t.test('npm test -- <target> runs only that target with only its URL set', async () => {
    for (const target of ['web', 'mobile']) {
      const prefix = `E2E_${target.toUpperCase()}_`;
      const only = Object.fromEntries(Object.entries(env).filter(([key]) => key.startsWith(prefix)));
      const { stdout } = await runSmoke(only, ['test', '--', target]);
      assert.match(stdout, /# tests 4\b/);
      assert.match(stdout, /# pass 4\b/);
    }
  });

  await t.test('fails when the UI hides the injected server error', async () => {
    await assert.rejects(runSmoke({
      ...env,
      E2E_WEB_SIGNUP_PATH: '/quiet-web',
      E2E_WEB_SIGNUP_POST_PATH: '/quiet-web/submit',
      E2E_TIMEOUT_MS: '3000',
    }), (error) => {
      assert.equal(error.code, 1);
      assert.match(error.stdout, /not ok 4 - shows an error when the sign-up server returns HTTP 500/);
      assert.match(error.stdout, /waiting for locator.*signup-server-error/);
      assert.match(error.stdout, /# fail 1\b/);
      return true;
    });
  });

  await t.test('rejects a real HTTP 500 after a POST redirect even if it carries the injection header', async () => {
    await assert.rejects(runSmoke({
      ...env,
      E2E_WEB_SIGNUP_PATH: '/redirect-web',
      E2E_WEB_SIGNUP_POST_PATH: '/redirect-web/final',
      E2E_TIMEOUT_MS: '3000',
    }), (error) => {
      assert.equal(error.code, 1);
      assert.match(error.stdout, /not ok 4 - shows an error when the sign-up server returns HTTP 500/);
      assert.match(error.stdout, /was not injected; configure the initial sign-up POST URL/);
      assert.match(error.stdout, /# fail 1\b/);
      return true;
    });
  });
});

test('test:live fails loudly when both target URLs are absent', async () => {
  await assert.rejects(runSmoke({}, ['run', 'test:live']), (error) => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /E2E configuration error: set E2E_WEB_BASE_URL and E2E_MOBILE_BASE_URL/);
    return true;
  });
});

test('npm test rejects an invalid target URL before launching Chromium', async () => {
  await assert.rejects(runSmoke({
    E2E_WEB_BASE_URL: 'file:///signup',
    E2E_MOBILE_BASE_URL: 'http://localhost:8081',
  }), (error) => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /E2E configuration error: E2E_WEB_BASE_URL must be an HTTP\(S\) origin/);
    return true;
  });
});

for (const [set, unset] of [['WEB', 'MOBILE'], ['MOBILE', 'WEB']]) {
  test(`npm test fails loudly when only the ${set.toLowerCase()} target URL is set`, async () => {
    await assert.rejects(runSmoke({ [`E2E_${set}_BASE_URL`]: 'http://localhost:3000' }), (error) => {
      assert.equal(error.code, 1);
      assert.match(error.stderr, new RegExp(`E2E configuration error: set E2E_${unset}_BASE_URL to`));
      assert.doesNotMatch(error.stdout, /offline self-tests/);
      return true;
    });
  });
}

test('npm test runs both live suites when all target URLs are set and fails if either fails', async () => {
  await assert.rejects(runSmoke({
    E2E_WEB_BASE_URL: 'file:///signup',
    E2E_MOBILE_BASE_URL: 'http://localhost:8081',
    E2E_API_BASE_URL: 'file:///api',
  }), (error) => {
    const output = error.stdout + error.stderr;
    assert.equal(error.code, 1);
    assert.match(output, /E2E_WEB_BASE_URL must be an HTTP\(S\) origin/);
    assert.match(output, /Phase 2 E2E configuration error: /);
    return true;
  });
});

for (const target of ['web', 'mobile']) {
  test(`npm test -- ${target} fails loudly when its target URL is absent`, async () => {
    await assert.rejects(runSmoke({}, ['test', '--', target]), (error) => {
      assert.equal(error.code, 1);
      assert.match(error.stderr, new RegExp(`E2E configuration error: set E2E_${target.toUpperCase()}_BASE_URL to`));
      assert.doesNotMatch(error.stdout, /offline self-tests/);
      return true;
    });
  });
}
