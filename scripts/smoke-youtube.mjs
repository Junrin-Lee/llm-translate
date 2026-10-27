#!/usr/bin/env node
/**
 * Manual smoke for the YouTube adapter (plan §14 V6). Not part of CI: it needs
 * the real youtube.com. Builds nothing — run `wxt build --mode e2e` first.
 *
 *   node scripts/smoke-youtube.mjs [videoUrl] [--no-hook] [--headless]
 *
 * Launches Chromium with the e2e build loaded, points the extension at the
 * local mock LLM (started here), opens the video, switches the subtitle toggle
 * on and reports whether translated cues appeared. `--no-hook` blocks the
 * MAIN-world hook so the degraded DOM path is exercised instead.
 */
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const DIR = dirname(fileURLToPath(import.meta.url));
const EXTENSION_PATH = resolve(DIR, '../.output/chrome-mv3-e2e');
const MOCK_PORT = Number(process.env.MOCK_PORT ?? 8787);
const BASE_URL = `http://localhost:${MOCK_PORT}`;

const args = process.argv.slice(2);
const videoUrl =
  args.find((a) => !a.startsWith('--')) ?? 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
const noHook = args.includes('--no-hook');
const headless = args.includes('--headless');
// Known limit (2026-10-27): YouTube refuses its proof-of-origin token to
// Playwright's Chromium, so the captions endpoint answers an empty 200 even to
// the player itself and both paths report no cues here; branded Chrome 137+
// no longer loads unpacked extensions from the command line. Keep this as the
// harness for when either changes; until then load the e2e build unpacked in
// your own Chrome and watch a captioned video. The hook, the signed-URL reuse
// and the json3 parse were verified by hand in a real browser (plan §14 V6).
const channel =
  args.find((a) => a.startsWith('--channel='))?.slice('--channel='.length) ?? 'chromium';

const mock = spawn(process.execPath, [resolve(DIR, '../e2e/mock-llm.mjs')], {
  stdio: ['ignore', 'ignore', 'inherit'],
  env: { ...process.env, MOCK_PORT: String(MOCK_PORT) },
});
await new Promise((r) => setTimeout(r, 500));

const context = await chromium.launchPersistentContext('', {
  channel,
  headless,
  args: [`--disable-extensions-except=${EXTENSION_PATH}`, `--load-extension=${EXTENSION_PATH}`],
});
try {
  let [background] = context.serviceWorkers();
  if (!background) background = await context.waitForEvent('serviceworker');
  const extensionId = new URL(background.url()).host;

  const seed = await context.newPage();
  await seed.goto(`chrome-extension://${extensionId}/options.html`);
  await seed.evaluate((value) => chrome.storage.local.set({ settings: value }), {
    version: 2,
    providers: [
      {
        id: 'mock-provider',
        name: 'Mock',
        protocol: 'openai',
        baseUrl: `${BASE_URL}/v1`,
        apiKey: 'test-key',
      },
    ],
    models: [{ id: 'mock', name: 'Mock', providerId: 'mock-provider', model: 'mock-model' }],
    defaults: { global: 'mock' },
    general: { targetLang: 'zh-CN', selectionTrigger: 'icon', pageMode: 'bilingual', uiLang: 'en' },
    siteRules: { autoTranslate: [], disableSelection: [] },
    prompts: {},
  });
  await seed.close();

  const page = await context.newPage();
  if (noHook) await page.route('**/youtube-hook.js', (route) => route.abort());
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('[page error]', m.text().slice(0, 200));
  });
  // Diagnostics: every captions request the page makes, with its body size.
  page.on('response', async (res) => {
    const url = res.url();
    if (!url.includes('/api/timedtext')) return;
    const u = new URL(url);
    let size = -1;
    try {
      size = (await res.body()).length;
    } catch {}
    console.log(
      `[timedtext] ${res.status()} ${size}B lang=${u.searchParams.get('lang')} kind=${u.searchParams.get('kind')} fmt=${u.searchParams.get('fmt')} pot=${u.searchParams.has('pot')} from=${res.request().frame() === page.mainFrame() ? 'page' : 'other'}`,
    );
  });
  await page.goto(videoUrl, { waitUntil: 'domcontentloaded' });

  const toggle = page.locator('.llmt-video-toggle');
  await toggle.waitFor({ state: 'visible', timeout: 20_000 });
  console.log('toggle visible:', await toggle.textContent());
  // Click through the DOM: Playwright's hit-testing is flaky over the player chrome.
  await page.evaluate(() => {
    const host = document.querySelector('llm-translate-ui');
    host?.shadowRoot?.querySelector('.llmt-video-toggle')?.click();
  });
  await page.evaluate(() => document.querySelector('video')?.play());

  const translation = page.locator('.llmt-video__translation').first();
  const started = Date.now();
  try {
    await translation.waitFor({ state: 'visible', timeout: 30_000 });
    console.log(
      `translated cue after ${Date.now() - started} ms:`,
      await translation.textContent(),
    );
    console.log('original:', await page.locator('.llmt-video__original').first().textContent());
  } catch {
    console.log(
      'no translated cue within 30 s; toggle says:',
      await toggle.textContent(),
      await toggle.getAttribute('title'),
    );
  }
  const probe = await page.evaluate(() => ({
    ccPressed: document
      .querySelector('#movie_player .ytp-subtitles-button')
      ?.getAttribute('aria-pressed'),
    ccDisplay: document.querySelector('#movie_player .ytp-subtitles-button')
      ? getComputedStyle(document.querySelector('#movie_player .ytp-subtitles-button')).display
      : null,
    segments: document.querySelectorAll('#movie_player .ytp-caption-segment').length,
    container: !!document.querySelector('#movie_player .ytp-caption-window-container'),
    currentTime: document.querySelector('video')?.currentTime,
    paused: document.querySelector('video')?.paused,
    hookFlag: !!window.__llmtYoutubeHook,
  }));
  console.log('probe:', JSON.stringify(probe));
  const hidden = await page.evaluate(
    () => document.querySelector('#movie_player .ytp-caption-window-container')?.style.visibility,
  );
  console.log('native captions hidden:', hidden === 'hidden');
  if (!headless) {
    console.log('leaving the browser open for 20 s for a look…');
    await page.waitForTimeout(20_000);
  }
} finally {
  await context.close();
  mock.kill();
}
