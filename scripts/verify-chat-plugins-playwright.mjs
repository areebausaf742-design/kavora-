#!/usr/bin/env node
// Start the app first; optionally set KAVORA_PLAYWRIGHT_BASE_URL and
// PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH. The real route is probed before the
// browser receives a deterministic empty authenticated snapshot.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const baseUrl = (process.env.KAVORA_PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000').replace(
  /\/$/,
  '',
);
const apiPath = '/api/tools?action=plugin.connections.list';
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
      : {}),
  });
  const context = await browser.newContext();
  // Do not mock this probe: a guest can receive 401/503, but not a missing route.
  const probe = await context.request.get(`${baseUrl}${apiPath}`);
  assert.notEqual(probe.status(), 404, 'The actual plugin status endpoint must exist');
  assert.match(
    probe.headers()['content-type'] ?? '',
    /application\/json/,
    'Plugin status must be served by the API',
  );

  const page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  let requests = 0;
  await page.route('**/api/tools?action=plugin.connections.list', async (route) => {
    requests++;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        action: 'plugin.connections.list',
        readiness: {
          authConfigured: true,
          persistenceConfigured: true,
          encryptionConfigured: true,
          serverProvidersEnabled: true,
        },
        providers: [],
        connections: [],
      }),
    });
  });
  const response = await page.goto(`${baseUrl}/chat`, { waitUntil: 'domcontentloaded' });
  assert.equal(response?.status(), 200, '/chat must load');
  await page.getByRole('button', { name: 'More options' }).click();
  await page.getByRole('menuitem', { name: 'Plugins' }).click();
  await page.getByText('No plugins connected.', { exact: true }).waitFor();
  assert.ok(requests > 0, 'The picker must request plugin connection status');
  assert.equal(await page.getByText(/Connected plugins could not be loaded/).count(), 0);
  assert.deepEqual(pageErrors, [], 'Chat must not throw uncaught runtime errors');
  if (consoleErrors.length > 0) {
    console.log(`NOTE: ${consoleErrors.length} console error(s) observed (non-fatal):`);
    for (const message of consoleErrors) console.log(`  - ${message}`);
  }
  console.log(
    `PASS: /chat and plugin picker render; real plugin status endpoint returned ${probe.status()} (not 404).`,
  );
} catch (error) {
  console.error('FAIL: Chat plugin verification failed.', error);
  process.exitCode = 1;
} finally {
  await browser?.close();
}
