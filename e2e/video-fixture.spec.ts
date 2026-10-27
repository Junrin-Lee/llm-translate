import { expect, test } from '@playwright/test';
import { BASE_URL, launchWithExtension, seedSettings } from './support';

/**
 * Guards the fixture itself: the mock server must hand out the WebM and the
 * WebVTT with media types Chromium accepts, and the <track> must load so the
 * adapter has cues to work with. The translated-overlay assertions arrive with
 * the orchestrator (plan §14, V4).
 */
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
