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

test('video subtitle translation overlays translated cues as the clip plays', async () => {
  const ext = await launchWithExtension();
  try {
    await seedSettings(ext);
    const page = await ext.context.newPage();
    const url = `${BASE_URL}/fixtures/video.html`;
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector('llm-translate-ui') !== null);

    await toggleVideo(ext, url);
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
    await toggleVideo(ext, url);
    await expect(overlay).toHaveCount(0);
    expect(
      await page.evaluate(() => (document.getElementById('subs') as HTMLTrackElement).track.mode),
    ).toBe('showing');
  } finally {
    await ext.context.close();
  }
});

test('replace mode shows the translation alone', async () => {
  const ext = await launchWithExtension();
  try {
    await seedSettings(ext, {
      general: { targetLang: 'zh-CN', selectionTrigger: 'icon', pageMode: 'replace', uiLang: 'en' },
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
  } finally {
    await ext.context.close();
  }
});
