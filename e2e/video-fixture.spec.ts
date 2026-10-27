import { expect, test } from '@playwright/test';
import { BASE_URL, launchWithExtension, seedSettings } from './support';

/** Ask the background to toggle Video Subtitle Translation on the fixture tab. */
async function toggleVideo(ext: Awaited<ReturnType<typeof launchWithExtension>>, url: string) {
  const [background] = ext.context.serviceWorkers();
  await background.evaluate(async (target) => {
    const [tab] = await chrome.tabs.query({ url: `${target}*` });
    if (!tab?.id) throw new Error('fixture tab not found');
    await chrome.tabs.sendMessage(tab.id, { type: 'translate-video' });
  }, url);
}

test('the video fixture serves a playable clip whose <track> loads its cues', async () => {
  const ext = await launchWithExtension();
  try {
    await seedSettings(ext);
    const page = await ext.context.newPage();
    await page.goto(`${BASE_URL}/fixtures/video.html`);

    const state = await page.evaluate(async () => {
      const video = document.getElementById('player') as HTMLVideoElement;
      const track = (document.getElementById('subs') as HTMLTrackElement).track;
      track.mode = 'hidden';
      const deadline = Date.now() + 10_000;
      while ((track.cues?.length ?? 0) === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      while (video.readyState < 1 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      return {
        cues: track.cues?.length ?? 0,
        firstText: (track.cues?.[0] as VTTCue | undefined)?.text ?? '',
        language: track.language,
        duration: video.duration,
      };
    });

    expect(state.cues).toBe(3);
    expect(state.firstText).toContain('elephants');
    expect(state.language).toBe('en');
    expect(state.duration).toBeGreaterThan(10);
  } finally {
    await ext.context.close();
  }
});

test('the toggle appears over a video whose track is not in the target language, and runs translation', async () => {
  const ext = await launchWithExtension();
  try {
    await seedSettings(ext);
    const page = await ext.context.newPage();
    const url = `${BASE_URL}/fixtures/video.html`;
    await page.goto(url);

    // Off by default: the toggle is there, the overlay is not.
    const toggle = page.locator('.llmt-video-toggle');
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.llmt-video')).toHaveCount(0);

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await page.evaluate(() => (document.getElementById('player') as HTMLVideoElement).play());

    // Bilingual: the original line and its [[MT]] translation, over the video.
    const overlay = page.locator('.llmt-video');
    await expect(overlay).toBeVisible();
    const translation = overlay.locator('.llmt-video__translation');
    await expect(translation.first()).toContainText('[[MT]]');
    await expect(translation.first()).toContainText('elephants');
    await expect(overlay.locator('.llmt-video__original').first()).toContainText('elephants');

    // The native caption rendering is suppressed while the overlay runs, and
    // restored when it stops.
    expect(
      await page.evaluate(() => (document.getElementById('subs') as HTMLTrackElement).track.mode),
    ).toBe('hidden');
    await toggle.click();
    await expect(overlay).toHaveCount(0);
    expect(
      await page.evaluate(() => (document.getElementById('subs') as HTMLTrackElement).track.mode),
    ).toBe('showing');
  } finally {
    await ext.context.close();
  }
});

test('switching the toggle on is remembered for the site and starts on its own next time', async () => {
  const ext = await launchWithExtension();
  try {
    await seedSettings(ext);
    const page = await ext.context.newPage();
    const url = `${BASE_URL}/fixtures/video.html`;
    await page.goto(url);
    await page.locator('.llmt-video-toggle').click();
    await expect(page.locator('.llmt-video-toggle')).toHaveAttribute('aria-pressed', 'true');

    await page.reload();
    await expect(page.locator('.llmt-video-toggle')).toHaveAttribute('aria-pressed', 'true');
    await page.evaluate(() => (document.getElementById('player') as HTMLVideoElement).play());
    await expect(page.locator('.llmt-video__translation').first()).toContainText('[[MT]]');

    // The settings page lists the site; switching off removes it again.
    const options = await ext.context.newPage();
    await options.goto(`chrome-extension://${ext.extensionId}/options.html#translation`);
    await expect(options.locator('.sitelist__host', { hasText: 'localhost' })).toBeVisible();
    await options.close();

    await page.locator('.llmt-video-toggle').click();
    await page.reload();
    await expect(page.locator('.llmt-video-toggle')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.llmt-video')).toHaveCount(0);
  } finally {
    await ext.context.close();
  }
});

test('no toggle when the track is already in the target language', async () => {
  const ext = await launchWithExtension();
  try {
    await seedSettings(ext, {
      general: { targetLang: 'en', selectionTrigger: 'icon', pageMode: 'bilingual', uiLang: 'en' },
    });
    const page = await ext.context.newPage();
    await page.goto(`${BASE_URL}/fixtures/video.html`);
    await page.waitForFunction(() => document.querySelector('llm-translate-ui') !== null);
    await page.waitForTimeout(800);
    await expect(page.locator('.llmt-video-toggle')).toHaveCount(0);
  } finally {
    await ext.context.close();
  }
});

test('the translate-video message still toggles it, and translation-only mode shows the translation alone', async () => {
  const ext = await launchWithExtension();
  try {
    await seedSettings(ext, {
      general: {
        targetLang: 'zh-CN',
        selectionTrigger: 'icon',
        // The page mode must not leak into the overlay: only videoMode counts.
        pageMode: 'bilingual',
        videoMode: 'replace',
        uiLang: 'en',
      },
    });
    const page = await ext.context.newPage();
    const url = `${BASE_URL}/fixtures/video.html`;
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector('llm-translate-ui') !== null);
    await toggleVideo(ext, url);
    await page.evaluate(() => (document.getElementById('player') as HTMLVideoElement).play());

    const overlay = page.locator('.llmt-video');
    await expect(overlay.locator('.llmt-video__translation').first()).toContainText('[[MT]]');
    await expect(overlay.locator('.llmt-video__original')).toHaveCount(0);

    // The in-player mode button flips it back to bilingual without a reload.
    await page.locator('.llmt-video-mode').click();
    await expect(overlay.locator('.llmt-video__original').first()).toContainText('elephants');
  } finally {
    await ext.context.close();
  }
});

test('a media reload on a new URL (SPA navigation) restarts detection and keeps translating', async () => {
  const ext = await launchWithExtension();
  try {
    await seedSettings(ext);
    const page = await ext.context.newPage();
    await page.goto(`${BASE_URL}/fixtures/video.html`);
    await page.locator('.llmt-video-toggle').click();
    await page.evaluate(() => (document.getElementById('player') as HTMLVideoElement).play());
    await expect(page.locator('.llmt-video__translation').first()).toContainText('[[MT]]');

    // The site swaps the URL from its own scripts and reloads the same <video>.
    await page.evaluate(() => {
      history.pushState(null, '', '/fixtures/video.html?v=second');
      const video = document.getElementById('player') as HTMLVideoElement;
      video.src = '/fixtures/blank.webm?second';
      void video.play();
    });
    // Remembered for the site, so it comes back on its own for the new media.
    await expect(page.locator('.llmt-video-toggle')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.llmt-video__translation').first()).toContainText('[[MT]]');
  } finally {
    await ext.context.close();
  }
});
