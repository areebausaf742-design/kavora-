#!/usr/bin/env node

/**
 * Browser-level regression for the disconnected Plugins marketplace.
 *
 * Start the Next.js dev server first, then run:
 *   npm run test:plugins:e2e
 *
 * Playwright's bundled browser is used by default. Set
 * PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH when using a system Chromium build.
 * The API and GitHub authorization endpoints are intercepted deliberately: this
 * verifies the real page, empty-list rendering, click behavior, and callback URI
 * without requiring production credentials or contacting GitHub.
 */

import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const baseUrl = (process.env.KAVORA_PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000').replace(
  /\/$/,
  '',
);
const expectedCallbackUrl =
  process.env.KAVORA_EXPECTED_GITHUB_CALLBACK_URL ??
  'https://kavora-lyart.vercel.app/api/tools?action=plugin.connection.callback&provider=github';
const screenshotPath = path.resolve(
  process.env.KAVORA_PLAYWRIGHT_SCREENSHOT ??
    'artifacts/plugins-playwright/plugins-disconnected.png',
);

const emptySnapshot = {
  ok: true,
  action: 'plugin.connections.list',
  ownerId: '00000000-0000-4000-8000-000000000001',
  readiness: {
    authConfigured: true,
    persistenceConfigured: true,
    encryptionConfigured: true,
    serverProvidersEnabled: true,
  },
  providers: ['github', 'supabase', 'vercel', 'linear', 'figma'].map((id) => ({
    id,
    displayName: id[0].toUpperCase() + id.slice(1),
    configured: true,
    defaultScopes: [],
    notes: '',
  })),
  connections: [],
};

let browser;
try {
  const launchOptions = { headless: true };
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    launchOptions.executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }
  browser = await chromium.launch(launchOptions);

  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.addInitScript(() => {
    localStorage.setItem(
      'sb-testref-auth-token',
      JSON.stringify({
        access_token: 'playwright-synthetic-access-token',
        refresh_token: 'playwright-synthetic-refresh-token',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        user: {
          id: '00000000-0000-4000-8000-000000000001',
          email: 'qa@example.test',
          user_metadata: {},
        },
      }),
    );
  });

  const page = await context.newPage();
  const pageErrors = [];
  let listRequestCount = 0;
  let observedAuthorizationUrl = null;
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.route('**/api/tools**', async (route) => {
    const request = route.request();
    const requestUrl = new URL(request.url());
    if (
      request.method() === 'GET' &&
      requestUrl.searchParams.get('action') === 'plugin.connections.list'
    ) {
      listRequestCount += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(emptySnapshot),
      });
      return;
    }

    if (request.method() === 'POST') {
      const payload = request.postDataJSON();
      assert.equal(payload.action, 'plugin.connection.start');
      assert.equal(payload.provider, 'github');
      const authorizationUrl = new URL('https://github.com/login/oauth/authorize');
      authorizationUrl.searchParams.set('client_id', 'playwright-test-client');
      authorizationUrl.searchParams.set('redirect_uri', expectedCallbackUrl);
      authorizationUrl.searchParams.set('state', 'playwright-state');
      authorizationUrl.searchParams.set('code_challenge', 'playwright-challenge');
      authorizationUrl.searchParams.set('code_challenge_method', 'S256');
      authorizationUrl.searchParams.set('scope', 'offline_access');

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          action: 'plugin.connection.start',
          provider: 'github',
          authorizationUrl: authorizationUrl.toString(),
        }),
      });
      return;
    }

    await route.continue();
  });

  // Keep the test deterministic and never submit a real OAuth authorization.
  await page.route('https://github.com/login/oauth/authorize**', async (route) => {
    observedAuthorizationUrl = route.request().url();
    await route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><title>Mock GitHub OAuth</title><main>OAuth redirect intercepted</main>',
    });
  });

  const response = await page.goto(`${baseUrl}/plugins`, { waitUntil: 'domcontentloaded' });
  assert(response, 'Plugins page navigation did not return a response');
  assert.equal(response.status(), 200, 'Plugins page should return HTTP 200');
  await page.getByRole('heading', { name: 'GitHub', exact: true }).waitFor({ state: 'visible' });

  assert.equal(listRequestCount > 0, true, 'The page should request connection status');
  assert.equal(
    await page.getByText('Could not load connection status', { exact: true }).count(),
    0,
    'An empty connections array must not render the error banner',
  );
  assert.equal(
    await page.getByText('Status unavailable', { exact: true }).count(),
    0,
    'An empty connections array must not render Status unavailable',
  );

  const githubCard = page
    .locator('.kv-plugin-card')
    .filter({ has: page.getByRole('heading', { name: 'GitHub', exact: true }) });
  await githubCard.getByText('Not connected', { exact: true }).waitFor({ state: 'visible' });
  const connectButton = githubCard.getByRole('button', { name: 'Connect', exact: true });
  assert.equal(await connectButton.isEnabled(), true, 'GitHub Connect should be enabled');

  await mkdir(path.dirname(screenshotPath), { recursive: true });
  await page.screenshot({ path: screenshotPath, fullPage: true });
  await connectButton.click();
  await page.waitForURL(
    (url) => url.origin === 'https://github.com' && url.pathname === '/login/oauth/authorize',
    { timeout: 10_000 },
  );

  assert(observedAuthorizationUrl, 'GitHub OAuth navigation was not intercepted');
  const authorizationUrl = new URL(observedAuthorizationUrl);
  assert.equal(authorizationUrl.searchParams.get('client_id'), 'playwright-test-client');
  assert.equal(authorizationUrl.searchParams.get('redirect_uri'), expectedCallbackUrl);
  assert.deepEqual(pageErrors, [], 'The Plugins page should not throw browser runtime errors');

  console.log('PASS: /plugins returned HTTP 200 and loaded the GitHub card.');
  console.log(
    'PASS: API connections: [] rendered Not connected with no connection-status error banner.',
  );
  console.log(
    'PASS: GitHub Connect was enabled and navigated to the GitHub OAuth authorize endpoint.',
  );
  console.log(`PASS: GitHub redirect_uri exactly matched ${expectedCallbackUrl}`);
  console.log(`Screenshot: ${screenshotPath}`);
} catch (error) {
  console.error('FAIL: Playwright Plugins marketplace verification failed.');
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
}
