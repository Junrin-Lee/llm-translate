import { expect, type Page, test } from '@playwright/test';
import { BASE_URL, type LoadedExtension, launchWithExtension, seedSettings } from './support';

/** Ask the background to toggle Video Subtitle Translation on the fixture tab. */
async function toggleVideo(ext: Awaited<ReturnType<typeof launchWithExtension>>, url: string) {
  const [background] = ext.context.serviceWorkers();
  await background.evaluate(async (target) => {
    const [tab] = await chrome.tabs.query({ url: `${target}*` });
    if (!tab?.id) throw new Error('fixture tab not found');
    await chrome.tabs.sendMessage(tab.id, { type: 'translate-video' });
  }, url);
}

const isTranslationRequest = (url: string) => url.endsWith('/v1/chat/completions');

/**
 * Bodies of the translation requests the background sends to the mock provider
 * (Playwright reports the service worker's fetches on the context), in order.
 */
function recordTranslationRequests(ext: LoadedExtension): string[] {
  const sent: string[] = [];
  ext.context.on('request', (request) => {
    if (isTranslationRequest(request.url())) sent.push(request.postData() ?? '');
  });
  return sent;
}

/** Cue ids (`@@n@@` markers) a video batch request asks for. */
function askedCueIds(body: string): number[] {
  return [...body.matchAll(/@@(\d+)@@/g)].map((m) => Number(m[1]));
}

/** Jump the player to `time` and wait until the browser has settled there. */
async function seekTo(page: Page, time: number): Promise<void> {
  await page.evaluate(
    (t) =>
      new Promise<void>((resolve) => {
        const video = document.getElementById('player') as HTMLVideoElement;
        video.addEventListener('seeked', () => resolve(), { once: true });
        video.currentTime = t;
      }),
    time,
  );
}

const nativeTrackMode = (page: Page) =>
  page.evaluate(() => (document.getElementById('subs') as HTMLTrackElement).track.mode);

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
      siteRules: { autoTranslate: [], disableSelection: [], videoSubtitles: ['localhost'] },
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

test('switching the toggle off stops drawing and translating: seeking to cues still untranslated asks for nothing', async () => {
  const ext = await launchWithExtension();
  try {
    await seedSettings(ext);
    const sent = recordTranslationRequests(ext);
    // The second batch (the four late lines) is turned down, so those cues are
    // still untranslated when the switch goes off. A session left running
    // would give them another try on the seek below (ADR-0008: a jump retries
    // failed cues in the new window); a stopped one asks for nothing.
    await ext.context.route('**/v1/chat/completions', async (route) => {
      if ((route.request().postData() ?? '').includes('Late line')) {
        await route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({ error: { message: 'turned down by the test' } }),
        });
        return;
      }
      await route.continue();
    });
    const page = await ext.context.newPage();
    await page.goto(`${BASE_URL}/fixtures/video-many.html`);
    const toggle = page.locator('.llmt-video-toggle');
    const overlay = page.locator('.llmt-video');

    // No seek before the switch-off: the window opens wherever the playhead is
    // when the track has loaded, and a seek also gives failed cues another try,
    // either of which would move the batches this test counts. At 0 s the first
    // batch is cues 0–19 and Early line 01 is on screen.
    await toggle.click();
    await expect.poll(() => sent.length).toBeGreaterThanOrEqual(1);
    expect(askedCueIds(sent[0])).toEqual(Array.from({ length: 20 }, (_, i) => i));
    await expect(overlay.locator('.llmt-video__translation')).toContainText('[[MT]] Early line');
    await expect.poll(() => sent.length).toBe(2);
    expect(askedCueIds(sent[1])).toEqual([20, 21, 22, 23]);
    await expect(toggle).toHaveClass(/is-error/);

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(overlay).toHaveCount(0);
    expect(await nativeTrackMode(page)).toBe('showing');

    // The late cues come and go with the session gone: nothing drawn, nothing asked.
    await seekTo(page, 9);
    await page.evaluate(() => (document.getElementById('player') as HTMLVideoElement).play());
    await page.waitForTimeout(1500);
    await expect(overlay).toHaveCount(0);
    expect(sent).toHaveLength(2);
  } finally {
    await ext.context.close();
  }
});

test('switching off while the track is still loading drops that start: nothing is asked or drawn', async () => {
  const ext = await launchWithExtension();
  // Hold the subtitle file so the start is still waiting on the track when the
  // user switches off; it arrives only afterwards.
  let releaseTrack = () => {};
  const trackHeld = new Promise<void>((resolve) => {
    releaseTrack = resolve;
  });
  try {
    await seedSettings(ext);
    const sent = recordTranslationRequests(ext);
    await ext.context.route('**/fixtures/subs.vtt', async (route) => {
      await trackHeld;
      await route.continue().catch(() => {});
    });
    const page = await ext.context.newPage();
    // The held track would also hold the load event.
    await page.goto(`${BASE_URL}/fixtures/video.html`, { waitUntil: 'domcontentloaded' });
    const toggle = page.locator('.llmt-video-toggle');

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true'); // detecting
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');

    releaseTrack();
    await page.waitForFunction(
      () => ((document.getElementById('subs') as HTMLTrackElement).track.cues?.length ?? 0) === 3,
    );
    // Give a start that ignored the switch-off time to reach the provider, and
    // play through the first cue.
    await seekTo(page, 1);
    await page.evaluate(() => (document.getElementById('player') as HTMLVideoElement).play());
    await page.waitForTimeout(2000);

    expect(sent).toHaveLength(0);
    await expect(page.locator('.llmt-video')).toHaveCount(0);
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(await nativeTrackMode(page)).toBe('showing');
  } finally {
    releaseTrack();
    await ext.context.close();
  }
});

test('a seek drops the batch left behind and translates the new position first', async () => {
  const ext = await launchWithExtension();
  // The first batch (the twenty early lines) gets no answer until released;
  // every later request goes straight through.
  let releaseFirst = () => {};
  const firstHeld = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  try {
    await seedSettings(ext);
    const sent = recordTranslationRequests(ext);
    const aborted: string[] = [];
    ext.context.on('requestfailed', (request) => {
      if (isTranslationRequest(request.url())) aborted.push(request.postData() ?? '');
    });
    let held = false;
    await ext.context.route('**/v1/chat/completions', async (route) => {
      if (!held) {
        held = true;
        await firstHeld;
      }
      // The request may have been aborted while it was held.
      await route.continue().catch(() => {});
    });

    const page = await ext.context.newPage();
    await page.goto(`${BASE_URL}/fixtures/video-many.html`);
    await page.locator('.llmt-video-toggle').click();
    const overlay = page.locator('.llmt-video');
    const original = overlay.locator('.llmt-video__original');
    const translation = overlay.locator('.llmt-video__translation');

    // The window opens at 0 s with one batch for cues 0–19, still unanswered.
    await expect.poll(() => sent.length).toBe(1);
    expect(askedCueIds(sent[0])).toEqual(Array.from({ length: 20 }, (_, i) => i));
    await expect(original).toContainText('Early line 01');
    await expect(translation).toHaveCount(0);

    // Past 8 s no cue of that batch is left in the window.
    await seekTo(page, 8.8);
    await expect.poll(() => aborted.length).toBe(1);
    expect(askedCueIds(aborted[0])).toEqual(askedCueIds(sent[0]));
    await expect.poll(() => sent.length).toBe(2);
    expect(askedCueIds(sent[1])).toEqual([20, 21, 22, 23]);
    await expect(original).toHaveText('Late line 21.');
    await expect(translation).toHaveText('[[MT]] Late line 21.');
    await expect(overlay).not.toContainText('Early line');

    // The dropped cues stayed pending: coming back to them asks again.
    await seekTo(page, 0.1);
    await expect(translation).toHaveText('[[MT]] Early line 01.');
    expect(askedCueIds(sent[2])).toEqual(askedCueIds(sent[0]));
  } finally {
    releaseFirst();
    await ext.context.close();
  }
});

test('a <track> cue shown again after seeking back is drawn again with its translation, without a new request', async () => {
  const ext = await launchWithExtension();
  try {
    await seedSettings(ext);
    const sent = recordTranslationRequests(ext);
    const page = await ext.context.newPage();
    await page.goto(`${BASE_URL}/fixtures/video-cues.html`);
    await page.locator('.llmt-video-toggle').click();
    const overlay = page.locator('.llmt-video');
    const original = overlay.locator('.llmt-video__original');
    const translation = overlay.locator('.llmt-video__translation');

    // No file to read ahead: each cue is translated as it shows.
    await seekTo(page, 1);
    await expect(original).toHaveText('All right, so here we are in front of the elephants.');
    await expect(translation).toContainText('[[MT]] All right');
    await seekTo(page, 4);
    await expect(original).toContainText('really long trunks');
    await expect(translation).toContainText('[[MT]] The cool thing');
    expect(sent).toHaveLength(2);

    // Back to the first cue: reported again, drawn with the translation it already has.
    await seekTo(page, 1);
    await expect(original).toHaveText('All right, so here we are in front of the elephants.');
    await expect(translation).toContainText('[[MT]] All right');
    await page.waitForTimeout(500);
    expect(sent).toHaveLength(2);
  } finally {
    await ext.context.close();
  }
});

test('a seek back ahead of the batch in flight drops it and translates the new position first', async () => {
  const ext = await launchWithExtension();
  // The first batch (the four late lines) gets no answer until released.
  let releaseFirst = () => {};
  const firstHeld = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  try {
    await seedSettings(ext);
    const sent = recordTranslationRequests(ext);
    const aborted: string[] = [];
    ext.context.on('requestfailed', (request) => {
      if (isTranslationRequest(request.url())) aborted.push(request.postData() ?? '');
    });
    let held = false;
    await ext.context.route('**/v1/chat/completions', async (route) => {
      if (!held) {
        held = true;
        await firstHeld;
      }
      await route.continue().catch(() => {});
    });

    const page = await ext.context.newPage();
    await page.goto(`${BASE_URL}/fixtures/video-many.html`);
    await seekTo(page, 8.8);
    await page.locator('.llmt-video-toggle').click();
    const translation = page.locator('.llmt-video .llmt-video__translation');

    // Opened at 8.8 s: the window starts at the late lines, still unanswered.
    await expect.poll(() => sent.length).toBe(1);
    expect(askedCueIds(sent[0])).toEqual([20, 21, 22, 23]);

    // Back to the start: the late lines are still inside the 180 s window, but
    // the early ones come first, so the batch in flight must not hold them up.
    await seekTo(page, 0.1);
    await expect.poll(() => aborted.length).toBe(1);
    expect(askedCueIds(aborted[0])).toEqual([20, 21, 22, 23]);
    await expect.poll(() => sent.length).toBeGreaterThanOrEqual(2);
    expect(askedCueIds(sent[1])).toEqual(Array.from({ length: 20 }, (_, i) => i));
    await expect(translation).toHaveText('[[MT]] Early line 01.');
  } finally {
    releaseFirst();
    await ext.context.close();
  }
});

test('overlapping <track> cues: seeking back to where only the first shows keeps it drawn with its translation', async () => {
  const ext = await launchWithExtension();
  try {
    await seedSettings(ext);
    const page = await ext.context.newPage();
    await page.goto(`${BASE_URL}/fixtures/video-overlap.html`);
    await page.locator('.llmt-video-toggle').click();
    const original = page.locator('.llmt-video .llmt-video__original');
    const translation = page.locator('.llmt-video .llmt-video__translation');

    // The overlay is up only once the session listens for cue changes; a
    // jump before that (the setting still being saved) would be missed.
    await expect(page.locator('.llmt-video')).toBeAttached();
    await seekTo(page, 1);
    await expect(translation).toHaveText('[[MT]] The first line stays up for a while.');
    // Both show at 4 s, each with its translation.
    await seekTo(page, 4);
    await expect(original).toHaveText([
      'The first line stays up for a while.',
      'The second line joins it.',
    ]);
    await expect(translation).toHaveText([
      '[[MT]] The first line stays up for a while.',
      '[[MT]] The second line joins it.',
    ]);
    // Back to 1 s: the second goes away, the first is still showing and stays drawn.
    await seekTo(page, 1);
    // Arrays, not strings: the second node may still be there for a moment
    // after the seek, and a string match fails at once on two elements.
    await expect(original).toHaveText(['The first line stays up for a while.']);
    await expect(translation).toHaveText(['[[MT]] The first line stays up for a while.']);
  } finally {
    await ext.context.close();
  }
});

test('overlapping <track> cues: first jump straight into the overlap, then back to where only the first shows', async () => {
  const ext = await launchWithExtension();
  try {
    await seedSettings(ext);
    const page = await ext.context.newPage();
    await page.goto(`${BASE_URL}/fixtures/video-overlap.html`);
    await page.locator('.llmt-video-toggle').click();
    const original = page.locator('.llmt-video .llmt-video__original');
    const translation = page.locator('.llmt-video .llmt-video__translation');

    // The overlay is up only once the session listens for cue changes; a
    // jump before that would be missed. Still the session's first position.
    await expect(page.locator('.llmt-video')).toBeAttached();
    // First jump lands inside the overlap: both cues show, each translated.
    await seekTo(page, 4);
    await expect(original).toHaveText([
      'The first line stays up for a while.',
      'The second line joins it.',
    ]);
    await expect(translation).toHaveText([
      '[[MT]] The first line stays up for a while.',
      '[[MT]] The second line joins it.',
    ]);
    // Drag back to where only the first shows: it stays drawn with its translation.
    await seekTo(page, 1);
    // Arrays, not strings: the second node may still be there for a moment
    // after the seek, and a string match fails at once on two elements.
    await expect(original).toHaveText(['The first line stays up for a while.']);
    await expect(translation).toHaveText(['[[MT]] The first line stays up for a while.']);
  } finally {
    await ext.context.close();
  }
});

test('a cue waiting behind the request in flight is not asked for once the player clears it', async () => {
  const ext = await launchWithExtension();
  // The first cue's request gets no answer until released.
  let releaseFirst = () => {};
  const firstHeld = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  try {
    await seedSettings(ext);
    const sent = recordTranslationRequests(ext);
    let held = false;
    await ext.context.route('**/v1/chat/completions', async (route) => {
      if (!held) {
        held = true;
        await firstHeld;
      }
      await route.continue().catch(() => {});
    });
    const page = await ext.context.newPage();
    await page.goto(`${BASE_URL}/fixtures/video-cues.html`);
    await page.locator('.llmt-video-toggle').click();
    const original = page.locator('.llmt-video .llmt-video__original');

    await seekTo(page, 1); // first cue: asked, held
    await expect.poll(() => sent.length).toBe(1);
    await seekTo(page, 4); // second cue: waits behind the first
    await expect(original).toContainText('really long trunks');
    await seekTo(page, 11); // past every cue: the player cleared
    await expect(original).toHaveCount(0);

    releaseFirst();
    await page.waitForTimeout(1500);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('front of the elephants');
  } finally {
    releaseFirst();
    await ext.context.close();
  }
});

test('changing the target language mid-playback restarts in the new language, and hides the toggle once the track matches', async () => {
  const ext = await launchWithExtension();
  try {
    await seedSettings(ext);
    const sent = recordTranslationRequests(ext);
    const page = await ext.context.newPage();
    await page.goto(`${BASE_URL}/fixtures/video.html`);
    const toggle = page.locator('.llmt-video-toggle');
    const overlay = page.locator('.llmt-video');
    const translation = overlay.locator('.llmt-video__translation');

    await toggle.click(); // remembered for the site
    await seekTo(page, 1);
    await expect(translation).toContainText('[[MT]]');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('into zh-CN.');

    // Target moves to ja: the old zh translations go away at once, the
    // remembered site starts again and asks for ja.
    await seedSettings(ext, {
      general: { targetLang: 'ja', selectionTrigger: 'icon', pageMode: 'bilingual', uiLang: 'en' },
      siteRules: { autoTranslate: [], disableSelection: [], videoSubtitles: ['localhost'] },
    });
    await expect.poll(() => sent.length).toBe(2);
    expect(sent[1]).toContain('into ja.');
    expect(sent[1]).not.toContain('zh-CN');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(translation).toContainText('[[MT]]');

    // Target equals the track language (en): nothing to translate, so no toggle,
    // no overlay, and the native captions are back.
    await seedSettings(ext, {
      general: { targetLang: 'en', selectionTrigger: 'icon', pageMode: 'bilingual', uiLang: 'en' },
      siteRules: { autoTranslate: [], disableSelection: [], videoSubtitles: ['localhost'] },
    });
    await expect(toggle).toHaveCount(0);
    await expect(overlay).toHaveCount(0);
    expect(await nativeTrackMode(page)).toBe('showing');
    const askedBefore = sent.length;
    await seekTo(page, 4);
    await page.waitForTimeout(1200);
    expect(sent).toHaveLength(askedBefore);
  } finally {
    await ext.context.close();
  }
});

test('a batch whose reply has no usable subtitle line shows the error state instead of an empty success', async () => {
  const ext = await launchWithExtension();
  try {
    await seedSettings(ext);
    const sent = recordTranslationRequests(ext);
    // The model answers, but drops every @@n@@ marker.
    await ext.context.route('**/v1/chat/completions', async (route) => {
      const stream = JSON.parse(route.request().postData() ?? '{}').stream === true;
      const text = 'Sorry, I cannot help with that.';
      if (stream) {
        await route.fulfill({
          status: 200,
          contentType: 'text/event-stream',
          body: `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`,
        });
      } else {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ choices: [{ message: { role: 'assistant', content: text } }] }),
        });
      }
    });
    const page = await ext.context.newPage();
    await page.goto(`${BASE_URL}/fixtures/video.html`);
    const toggle = page.locator('.llmt-video-toggle');
    await toggle.click();
    await seekTo(page, 1);

    await expect.poll(() => sent.length).toBeGreaterThan(0);
    await expect(page.locator('.llmt-video__error')).toBeVisible();
    await expect(toggle).toHaveClass(/is-error/);
    await expect(toggle).toHaveAttribute('title', /no usable subtitle lines/);
    // The original line stays on screen, with nothing passed off as a translation.
    await expect(page.locator('.llmt-video__original').first()).toContainText('elephants');
    await expect(page.locator('.llmt-video__translation')).toHaveCount(0);
  } finally {
    await ext.context.close();
  }
});
