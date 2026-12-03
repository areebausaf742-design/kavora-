#!/usr/bin/env node
/**
 * Voice & dictation UX audit (Playwright).
 *
 * The sandbox that authored this change cannot download browser binaries
 * (cdn.playwright.dev is egress-blocked), so the dictation UI is verified by
 * jsdom tests in tests/voice-dictation-ui.test.tsx. This script carries the
 * visual layer: run it in any environment with `npx playwright install
 * chromium` available and it drives the real composer flow with a stubbed
 * SpeechRecognition, captures the states the major AI products set as the
 * bar (live caption, waveform, confidence hint, stop control), and writes
 * screenshots + an accessibility checklist to artifacts/voice-ux-audit/.
 *
 * Usage:
 *   npm run dev                      # terminal 1
 *   node scripts/voice-ux-audit.mjs  # terminal 2 (BASE_URL=http://localhost:3000)
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:3000';
const OUT_DIR = path.resolve('artifacts/voice-ux-audit');

/** A deterministic in-page SpeechRecognition stub: no real microphone needed. */
const RECOGNITION_STUB = `
  window.__dictation = { instances: [] };
  class StubRecognition {
    constructor() {
      this.continuous = false;
      this.interimResults = false;
      this.lang = '';
      this.maxAlternatives = 1;
      this.onresult = null;
      this.onerror = null;
      this.onend = null;
      window.__dictation.instances.push(this);
    }
    start() {}
    stop() {}
    abort() {}
    emit(event) { this.onresult && this.onresult(event); }
    emitEnd() { this.onend && this.onend(); }
  }
  window.SpeechRecognition = StubRecognition;
  window.webkitSpeechRecognition = StubRecognition;
`;

const resultEvent = (resultIndex, results) => ({
  resultIndex,
  results: results.map((r, offset) => ({
    isFinal: r.isFinal,
    length: 1,
    0: { transcript: r.transcript, confidence: r.confidence },
    [offset]: { transcript: r.transcript, confidence: r.confidence },
  })),
});

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  await page.addInitScript(RECOGNITION_STUB);

  const checks = [];
  const check = (name, ok, detail = '') => {
    checks.push({ name, ok, detail });
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  };

  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  await page.screenshot({ path: path.join(OUT_DIR, '01-home.png'), fullPage: false });

  // 1. The dictation button is present in the composer rail.
  const mic = page.getByTestId('dictation-button');
  check('dictation button visible', await mic.isVisible().catch(() => false));

  // 2. Start a session; the live bar appears with waveform + caption.
  await mic.click();
  const bar = page.getByTestId('dictation-bar');
  await bar.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
  check('live dictation bar visible', await bar.isVisible().catch(() => false));
  check('waveform rendered', (await bar.locator('.kv-composer-dictation-wave-bar').count()) === 7);
  await page.screenshot({ path: path.join(OUT_DIR, '02-listening.png') });

  // 3. Interim caption streams in while "speaking".
  await page.evaluate(
    ([event]) => {
      const instance = window.__dictation.instances.at(-1);
      instance.emit(event);
    },
    [resultEvent(0, [{ transcript: 'hello wor', confidence: 0.4, isFinal: false }])],
  );
  await page
    .waitForFunction(
      () =>
        document.querySelector('[data-testid="dictation-bar"]')?.textContent?.includes('hello wor'),
      null,
      {
        timeout: 3000,
      },
    )
    .catch(() => {});
  check(
    'interim caption live',
    (await bar.textContent().catch(() => ''))?.includes('hello wor') ?? false,
  );
  await page.screenshot({ path: path.join(OUT_DIR, '03-interim.png') });

  // 4. A finalized segment commits into the composer draft (fillers stripped).
  await page.evaluate(
    ([event]) => {
      const instance = window.__dictation.instances.at(-1);
      instance.emit(event);
    },
    [
      resultEvent(0, [
        { transcript: 'um write the report period', confidence: 0.92, isFinal: true },
      ]),
    ],
  );
  await page
    .waitForFunction(
      () => document.querySelector('#composer-message')?.value?.includes('Write the report'),
      null,
      { timeout: 3000 },
    )
    .catch(() => {});
  const draft = await page.inputValue('#composer-message').catch(() => '');
  check('draft receives faithful transcript', draft.includes('Write the report'), draft);

  // 5. Low-confidence segments surface the proofreading hint.
  await page.evaluate(
    ([event]) => {
      const instance = window.__dictation.instances.at(-1);
      instance.emit(event);
    },
    [resultEvent(1, [{ transcript: 'obfuscated tail', confidence: 0.3, isFinal: true }])],
  );
  await page
    .waitForFunction(
      () =>
        document
          .querySelector('[data-testid="dictation-bar"]')
          ?.textContent?.includes('Check wording'),
      null,
      { timeout: 3000 },
    )
    .catch(() => {});
  check(
    'confidence hint visible',
    (await bar.textContent().catch(() => ''))?.includes('Check wording') ?? false,
  );
  await page.screenshot({ path: path.join(OUT_DIR, '04-confidence.png') });

  // 6. Stop control ends the session.
  await page
    .getByTestId('dictation-stop')
    .click()
    .catch(() => {});
  await page
    .waitForFunction(() => !document.querySelector('[data-testid="dictation-bar"]'), null, {
      timeout: 3000,
    })
    .catch(() => {});
  check(
    'stop hides the bar',
    (await page
      .getByTestId('dictation-bar')
      .isVisible()
      .catch(() => false)) === false,
  );

  // 7. Hotkey (Ctrl/Cmd+Shift+M) restarts a session.
  await page.keyboard.press('Control+Shift+M');
  await page
    .waitForFunction(() => window.__dictation.instances.length >= 2, null, { timeout: 3000 })
    .catch(() => {});
  check(
    'hotkey restarts dictation',
    (await page.evaluate(() => window.__dictation.instances.length)) >= 2,
  );
  await page.keyboard.press('Control+Shift+M');

  // 8. Settings: dictation card + language sheet.
  await page.goto(`${BASE_URL}/settings/voice`, { waitUntil: 'networkidle' });
  await page.screenshot({ path: path.join(OUT_DIR, '05-settings-voice.png'), fullPage: true });
  check(
    'settings dictation card',
    (await page
      .getByText('Voice dictation')
      .isVisible()
      .catch(() => false)) === true,
  );

  // 9. Shortcuts dialog lists the dictation hotkey.
  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  await page.keyboard.press('Control+/');
  await page
    .waitForFunction(() => document.body.textContent?.includes('Dictate by voice'), null, {
      timeout: 3000,
    })
    .catch(() => {});
  check(
    'shortcuts dialog lists dictation',
    (await page
      .getByText('Dictate by voice')
      .isVisible()
      .catch(() => false)) === true,
  );
  await page.screenshot({ path: path.join(OUT_DIR, '06-shortcuts.png') });

  await writeFile(
    path.join(OUT_DIR, 'report.json'),
    JSON.stringify({ baseUrl: BASE_URL, ranAt: new Date().toISOString(), checks }, null, 2),
  );
  await browser.close();

  const failed = checks.filter((entry) => !entry.ok);
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
  if (failed.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
