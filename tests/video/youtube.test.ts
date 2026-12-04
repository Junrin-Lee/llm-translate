// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import {
  createYoutubeAdapter,
  pickOriginalTrack,
  trackUrl,
  YT_PLAYER_SELECTORS,
} from '@/video/adapters/youtube';
import { createHookBridge } from '@/video/youtube/bridge';
import { parseJson3 } from '@/video/youtube/json3';
import {
  CONTENT_SOURCE,
  HOOK_SOURCE,
  parseContentRequest,
  parseHookMessage,
  type YtPlayerState,
} from '@/video/youtube/protocol';

const SIGNED =
  'https://www.youtube.com/api/timedtext?v=abc&ei=E&expire=1&signature=S&key=K&lang=en&tlang=de&potc=1&pot=P&fmt=vtt&c=WEB&cver=2';

/** A signed URL for video `abc` that expires at `seconds` (Unix time). */
const signedUntil = (seconds: number) =>
  SIGNED.replace('expire=1', `expire=${Math.floor(seconds)}`);

describe('parseJson3', () => {
  it('reads uploaded-track events and keeps newlines as spaces', () => {
    const src = JSON.stringify({
      events: [
        { tStartMs: 1200, dDurationMs: 2160, segs: [{ utf8: 'All right, so here\nwe are' }] },
        { tStartMs: 5318, dDurationMs: 2656, segs: [{ utf8: 'the cool thing' }] },
      ],
    });
    expect(parseJson3(src)).toEqual([
      { start: 1.2, end: 3.36, text: 'All right, so here we are' },
      { start: 5.318, end: 7.974, text: 'the cool thing' },
    ]);
  });

  it('drops window-setup and aAppend events, joins word segments and clamps overlapping ends', () => {
    const src = JSON.stringify({
      events: [
        { tStartMs: 0, dDurationMs: 1614200 },
        { tStartMs: 17359, dDurationMs: 3961, segs: [{ utf8: 'hello' }, { utf8: ' everyone' }] },
        { tStartMs: 19590, dDurationMs: 1730, aAppend: 1, segs: [{ utf8: '\n' }] },
        { tStartMs: 19600, dDurationMs: 3839, segs: [{ utf8: 'the' }, { utf8: ' Sidetrack' }] },
      ],
    });
    expect(parseJson3(src)).toEqual([
      { start: 17.359, end: 19.6, text: 'hello everyone' },
      { start: 19.6, end: 23.439, text: 'the Sidetrack' },
    ]);
  });

  it('returns an empty list for malformed input', () => {
    expect(parseJson3('')).toEqual([]);
    expect(parseJson3('not json')).toEqual([]);
    expect(parseJson3('{}')).toEqual([]);
  });
});

describe('pickOriginalTrack', () => {
  it('prefers the uploaded track in the auto-generated language, then the auto-generated one', () => {
    const tracks = [{ lang: 'zh-CN' }, { lang: 'en' }, { lang: 'en', kind: 'asr' }, { lang: 'fr' }];
    expect(pickOriginalTrack(tracks)).toEqual({ lang: 'en' });
    // A regioned uploaded track still counts as the auto track's language.
    expect(
      pickOriginalTrack([{ lang: 'ar' }, { lang: 'en', kind: 'asr' }, { lang: 'en-US' }]),
    ).toEqual({
      lang: 'en-US',
    });
    expect(pickOriginalTrack([{ lang: 'zh-CN' }, { lang: 'en', kind: 'asr' }])).toEqual({
      lang: 'en',
      kind: 'asr',
    });
  });

  it('falls back to the first listed track and null for none', () => {
    expect(pickOriginalTrack([{ lang: 'de' }, { lang: 'en' }])).toEqual({ lang: 'de' });
    expect(pickOriginalTrack([])).toBeNull();
  });
});

describe('trackUrl', () => {
  it('keeps the signed URL intact and only swaps the track fields', () => {
    const url = new URL(trackUrl(SIGNED, { lang: 'de', kind: 'asr' }));
    expect(url.searchParams.get('lang')).toBe('de');
    expect(url.searchParams.get('kind')).toBe('asr');
    expect(url.searchParams.get('fmt')).toBe('json3');
    expect(url.searchParams.get('tlang')).toBeNull();
    for (const key of ['pot', 'potc', 'signature', 'c', 'cver', 'ei', 'expire', 'key']) {
      expect(url.searchParams.get(key)).toBe(new URL(SIGNED).searchParams.get(key));
    }
  });

  it('removes a stale kind for an uploaded track', () => {
    const url = new URL(trackUrl(`${SIGNED}&kind=asr`, { lang: 'en' }));
    expect(url.searchParams.get('kind')).toBeNull();
  });
});

describe('hook message protocol', () => {
  it('accepts only well-formed messages from the hook', () => {
    expect(parseHookMessage({ source: HOOK_SOURCE, type: 'timedtext', url: SIGNED })).toEqual({
      source: HOOK_SOURCE,
      type: 'timedtext',
      url: SIGNED,
    });
    expect(
      parseHookMessage({ source: HOOK_SOURCE, type: 'timedtext', url: 'https://evil.example/x' }),
    ).toBeNull();
    expect(parseHookMessage({ source: 'other', type: 'timedtext', url: SIGNED })).toBeNull();
    expect(parseHookMessage(null)).toBeNull();
    expect(parseHookMessage('string')).toBeNull();
  });

  it('sanitises a state message field by field', () => {
    const parsed = parseHookMessage({
      source: HOOK_SOURCE,
      type: 'state',
      id: 3,
      state: {
        videoId: 'abc',
        tracks: [{ lang: 'en', kind: 'asr' }, { lang: 5 }, 'junk', { lang: 'de', name: 'German' }],
        timedtext: 'https://evil.example/timedtext',
      },
    });
    expect(parsed).toEqual({
      source: HOOK_SOURCE,
      type: 'state',
      id: 3,
      state: {
        videoId: 'abc',
        tracks: [
          { lang: 'en', kind: 'asr' },
          { lang: 'de', name: 'German' },
        ],
        timedtext: null,
      },
    });
  });

  it('accepts only the get-state request from the content side', () => {
    expect(parseContentRequest({ source: CONTENT_SOURCE, type: 'get-state', id: 1 })).toEqual({
      source: CONTENT_SOURCE,
      type: 'get-state',
      id: 1,
    });
    expect(parseContentRequest({ source: CONTENT_SOURCE, type: 'other', id: 1 })).toBeNull();
    expect(parseContentRequest({ source: HOOK_SOURCE, type: 'get-state', id: 1 })).toBeNull();
  });
});

describe('createHookBridge', () => {
  it('injects once, answers get-state from the matching reply and ignores strangers', async () => {
    const inject = vi.fn(async () => undefined);
    const bridge = createHookBridge({ inject, win: window, timeoutMs: 200 });
    const state: YtPlayerState = { videoId: 'abc', tracks: [{ lang: 'en' }], timedtext: null };
    const seen: string[] = [];
    bridge.onTimedtext((url) => seen.push(url));

    const promise = bridge.getState();
    // Injection settles over a few microtasks before the request is posted.
    await new Promise((r) => setTimeout(r, 0));
    // A stranger's message and a reply to a different id must not satisfy it.
    // happy-dom's postMessage does not stamp `source`; dispatch as the browser would.
    const fromPage = (data: unknown) =>
      window.dispatchEvent(new MessageEvent('message', { data, source: window }));
    fromPage({ source: HOOK_SOURCE, type: 'state', id: 999, state });
    fromPage({ source: 'other', type: 'timedtext', url: SIGNED });
    fromPage({ source: HOOK_SOURCE, type: 'state', id: 1, state });
    fromPage({ source: HOOK_SOURCE, type: 'timedtext', url: SIGNED });
    expect(await promise).toEqual(state);
    await new Promise((r) => setTimeout(r, 20));
    expect(seen).toEqual([SIGNED]);

    await bridge.getState();
    expect(inject).toHaveBeenCalledTimes(1);
  });

  it('resolves null when the hook never answers', async () => {
    const bridge = createHookBridge({ inject: async () => undefined, win: window, timeoutMs: 30 });
    expect(await bridge.getState()).toBeNull();
  });
});

describe('createYoutubeAdapter', () => {
  /** The id or class named by the last part of a selector (`#a .b` gives `b`). */
  const lastName = (selector: string) => (selector.split(' ').at(-1) ?? '').replace(/^[#.]/, '');

  // A mock of the player's markup, built from the adapter's own selectors so no
  // site class name is pinned here; the real player's DOM is checked by the
  // manual smoke (ADR-0008).
  function player(): HTMLVideoElement {
    const root = document.createElement('div');
    root.id = lastName(YT_PLAYER_SELECTORS.player);
    const video = document.createElement('video');
    video.id = 'v';
    const button = document.createElement('button');
    button.className = lastName(YT_PLAYER_SELECTORS.ccButton);
    button.setAttribute('aria-pressed', 'false');
    const captions = document.createElement('div');
    captions.className = lastName(YT_PLAYER_SELECTORS.captionWindow);
    root.append(video, button, captions);
    document.body.replaceChildren(root);
    return video;
  }

  const ccButton = () => document.querySelector(YT_PLAYER_SELECTORS.ccButton) as HTMLElement;
  const captionWindow = () =>
    document.querySelector(YT_PLAYER_SELECTORS.captionWindow) as HTMLElement;

  /** Put caption segments on the caption window, as the player draws them. */
  function showCaption(...texts: string[]): void {
    captionWindow().replaceChildren(
      ...texts.map((text) => {
        const segment = document.createElement('span');
        segment.className = lastName(YT_PLAYER_SELECTORS.captionSegment);
        segment.textContent = text;
        return segment;
      }),
    );
  }

  const bridgeWith = (state: YtPlayerState | null, timedtext: string[] = []) => {
    const listeners = new Set<(url: string) => void>();
    return {
      bridge: {
        getState: async () => state,
        onTimedtext: (l: (url: string) => void) => {
          listeners.add(l);
          for (const url of timedtext) setTimeout(() => l(url), 0);
          return () => listeners.delete(l);
        },
      },
    };
  };

  it('returns null off the watch page', () => {
    document.body.innerHTML = '<video id="v"></video>';
    expect(
      createYoutubeAdapter(document.getElementById('v') as HTMLVideoElement, bridgeWith(null)),
    ).toBeNull();
  });

  it('detects the original track and loads it through the signed URL', async () => {
    const video = player();
    const state: YtPlayerState = {
      videoId: 'abc',
      tracks: [{ lang: 'zh-CN' }, { lang: 'en', kind: 'asr', name: 'English (auto)' }],
      timedtext: null,
    };
    const fetch = vi.fn(async (_input: string | URL | Request) => {
      const body = JSON.stringify({
        events: [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'hi' }] }],
      });
      return { ok: true, status: 200, text: async () => body } as Response;
    });
    const captured = signedUntil(Date.now() / 1000 + 3600);
    const adapter = createYoutubeAdapter(video, { ...bridgeWith(state, [captured]), fetch });
    expect(await adapter?.detect()).toEqual({
      lang: 'en',
      label: 'English (auto)',
      complete: true,
    });
    const cues = await adapter?.loadTrack();
    expect(cues).toEqual([{ start: 0, end: 1, text: 'hi' }]);
    const requested = new URL(String(fetch.mock.calls[0]?.[0]));
    expect(requested.searchParams.get('lang')).toBe('en');
    expect(requested.searchParams.get('kind')).toBe('asr');
    expect(requested.searchParams.get('pot')).toBe('P');
    // CC was switched on to make the player request its captions.
    expect(ccButton().getAttribute('aria-pressed')).toBe('false');
  });

  it('stays silent while the player still answers for the previous video', async () => {
    const video = player();
    window.history.replaceState(null, '', '/watch?v=new1234');
    const stale: YtPlayerState = { videoId: 'old5678', tracks: [{ lang: 'en' }], timedtext: null };
    const adapter = createYoutubeAdapter(video, bridgeWith(stale));
    expect(await adapter?.detect()).toBeNull();
    window.history.replaceState(null, '', '/watch?v=old5678');
    expect(await adapter?.detect()).toEqual({ lang: 'en', complete: true });
    window.history.replaceState(null, '', '/');
  });

  it('rejects when the token is refused (empty body) so the store can fall back', async () => {
    const video = player();
    const state: YtPlayerState = {
      videoId: 'abc',
      tracks: [{ lang: 'en' }],
      timedtext: signedUntil(Date.now() / 1000 + 3600),
    };
    const fetch = vi.fn(async (_input: string | URL | Request) => {
      return { ok: true, status: 200, text: async () => '' } as Response;
    });
    const adapter = createYoutubeAdapter(video, { ...bridgeWith(state), fetch });
    await expect(adapter?.loadTrack()).rejects.toThrow('empty');
  });

  const okJson3 = () =>
    ({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'hi' }] }] }),
    }) as Response;

  it('captures a fresh URL on the retry after the cached one was refused', async () => {
    const video = player();
    Object.defineProperty(video, 'readyState', { value: 1 });
    const refused = signedUntil(Date.now() / 1000 + 3600);
    const fresh = `${signedUntil(Date.now() / 1000 + 3600)}&fresh=1`;
    const state: YtPlayerState = { videoId: 'abc', tracks: [{ lang: 'en' }], timedtext: refused };
    const fetch = vi.fn(async (input: string | URL | Request) =>
      String(input).includes('fresh=1')
        ? okJson3()
        : ({ ok: true, status: 200, text: async () => '' } as Response),
    );
    const adapter = createYoutubeAdapter(video, {
      ...bridgeWith(state, [fresh]),
      fetch,
      captureTimeoutMs: 200,
    });
    await expect(adapter?.loadTrack()).rejects.toThrow('empty');
    expect(await adapter?.loadTrack()).toEqual([{ start: 0, end: 1, text: 'hi' }]);
    expect(String(fetch.mock.calls[1]?.[0])).toContain('fresh=1');
  });

  it('retries the same signed URL after a transient server error', async () => {
    const video = player();
    Object.defineProperty(video, 'readyState', { value: 1 });
    const signed = signedUntil(Date.now() / 1000 + 3600);
    const state: YtPlayerState = { videoId: 'abc', tracks: [{ lang: 'en' }], timedtext: signed };
    let calls = 0;
    const fetch = vi.fn(async (_input: string | URL | Request) => {
      calls += 1;
      return calls === 1 ? ({ ok: false, status: 503 } as Response) : okJson3();
    });
    // The player never asks again: only the cached URL can bring the captions.
    const adapter = createYoutubeAdapter(video, {
      ...bridgeWith(state),
      fetch,
      captureTimeoutMs: 50,
    });
    await expect(adapter?.loadTrack()).rejects.toThrow('503');
    expect(await adapter?.loadTrack()).toEqual([{ start: 0, end: 1, text: 'hi' }]);
    expect(String(fetch.mock.calls[1]?.[0])).toBe(String(fetch.mock.calls[0]?.[0]));
  });

  it('captures a new URL after the endpoint refuses the signature (403)', async () => {
    const video = player();
    Object.defineProperty(video, 'readyState', { value: 1 });
    const signed = signedUntil(Date.now() / 1000 + 3600);
    const fresh = `${signedUntil(Date.now() / 1000 + 3600)}&fresh=1`;
    const state: YtPlayerState = { videoId: 'abc', tracks: [{ lang: 'en' }], timedtext: signed };
    const fetch = vi.fn(async (input: string | URL | Request) =>
      String(input).includes('fresh=1') ? okJson3() : ({ ok: false, status: 403 } as Response),
    );
    const adapter = createYoutubeAdapter(video, {
      ...bridgeWith(state, [fresh]),
      fetch,
      captureTimeoutMs: 200,
    });
    await expect(adapter?.loadTrack()).rejects.toThrow('403');
    expect(await adapter?.loadTrack()).toEqual([{ start: 0, end: 1, text: 'hi' }]);
  });

  it('waits past captured URLs it cannot use for one that fits this video', async () => {
    const video = player();
    Object.defineProperty(video, 'readyState', { value: 1 });
    const refused = signedUntil(Date.now() / 1000 + 3600);
    const expired = `${signedUntil(Date.now() / 1000 - 60)}&expired=1`;
    const otherVideo = `${refused.replace('v=abc', 'v=xyz')}&other=1`;
    const fresh = `${signedUntil(Date.now() / 1000 + 3600)}&fresh=1`;
    const state: YtPlayerState = { videoId: 'abc', tracks: [{ lang: 'en' }], timedtext: refused };
    const fetch = vi.fn(async (input: string | URL | Request) =>
      String(input).includes('fresh=1')
        ? okJson3()
        : ({ ok: true, status: 200, text: async () => '' } as Response),
    );
    // While CC toggles, the player reports the old URL again before the new one.
    const adapter = createYoutubeAdapter(video, {
      ...bridgeWith(state, [refused, expired, otherVideo, fresh]),
      fetch,
      captureTimeoutMs: 200,
    });
    await expect(adapter?.loadTrack()).rejects.toThrow('empty');
    expect(await adapter?.loadTrack()).toEqual([{ start: 0, end: 1, text: 'hi' }]);
    expect(fetch.mock.calls.map((c) => String(c[0]))).toEqual([
      expect.not.stringContaining('fresh=1'),
      expect.stringContaining('fresh=1'),
    ]);
  });

  it('does not reuse a cached URL whose expire time has passed', async () => {
    const video = player();
    Object.defineProperty(video, 'readyState', { value: 1 });
    const expired = signedUntil(Date.now() / 1000 - 60);
    const fresh = `${signedUntil(Date.now() / 1000 + 3600)}&fresh=1`;
    const state: YtPlayerState = { videoId: 'abc', tracks: [{ lang: 'en' }], timedtext: expired };
    const fetch = vi.fn(async (_input: string | URL | Request) => okJson3());
    const adapter = createYoutubeAdapter(video, {
      ...bridgeWith(state, [fresh]),
      fetch,
      captureTimeoutMs: 200,
    });
    await adapter?.loadTrack();
    expect(String(fetch.mock.calls[0]?.[0])).toContain('fresh=1');
  });

  it('cancels the capture and its pending CC clicks when the load is aborted', async () => {
    vi.useFakeTimers();
    try {
      const video = player();
      Object.defineProperty(video, 'readyState', { value: 1 });
      const button = ccButton();
      button.addEventListener('click', () => {
        const on = button.getAttribute('aria-pressed') === 'true';
        button.setAttribute('aria-pressed', String(!on));
      });
      // The player never reports its captions: the capture keeps waiting.
      const state: YtPlayerState = { videoId: 'abc', tracks: [{ lang: 'en' }], timedtext: null };
      const adapter = createYoutubeAdapter(video, bridgeWith(state));
      if (!adapter) throw new Error('no adapter');
      const controller = new AbortController();
      const loading = adapter.loadTrack(controller.signal);
      const settled = loading.then(
        () => 'resolved',
        () => 'rejected',
      );
      await vi.advanceTimersByTimeAsync(100);
      expect(button.getAttribute('aria-pressed')).toBe('true'); // switched on to capture
      // Translation goes off: the caller aborts, then puts CC back.
      controller.abort();
      adapter.suppressNative?.(false);
      expect(button.getAttribute('aria-pressed')).toBe('false');
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await settled).toBe('rejected');
      // Neither the retry nudge nor the capture timeout touched CC again.
      expect(button.getAttribute('aria-pressed')).toBe('false');
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels the delayed re-click of an off-then-on nudge when the load is aborted', async () => {
    vi.useFakeTimers();
    try {
      const video = player();
      Object.defineProperty(video, 'readyState', { value: 1 });
      const button = ccButton();
      button.setAttribute('aria-pressed', 'true'); // the user had CC on
      let clicks = 0;
      button.addEventListener('click', () => {
        clicks += 1;
        const on = button.getAttribute('aria-pressed') === 'true';
        button.setAttribute('aria-pressed', String(!on));
      });
      const state: YtPlayerState = { videoId: 'abc', tracks: [{ lang: 'en' }], timedtext: null };
      const adapter = createYoutubeAdapter(video, bridgeWith(state));
      if (!adapter) throw new Error('no adapter');
      const controller = new AbortController();
      const settled = adapter.loadTrack(controller.signal).then(
        () => 'resolved',
        () => 'rejected',
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(button.getAttribute('aria-pressed')).toBe('false'); // off, on again in 300 ms
      controller.abort();
      adapter.suppressNative?.(false);
      expect(button.getAttribute('aria-pressed')).toBe('true'); // back as the user had it
      const clicksAtStop = clicks;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await settled).toBe('rejected');
      // Neither the 300 ms re-click nor the retry nudge fired afterwards.
      expect(clicks).toBe(clicksAtStop);
      expect(button.getAttribute('aria-pressed')).toBe('true');
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives up waiting for the media when the load is aborted before it has metadata', async () => {
    vi.useFakeTimers();
    try {
      const video = player();
      Object.defineProperty(video, 'readyState', { value: 0 }); // no metadata yet
      const removed: string[] = [];
      const remove = video.removeEventListener.bind(video);
      video.removeEventListener = ((type: string, ...rest: [EventListener]) => {
        removed.push(type);
        remove(type, ...rest);
      }) as typeof video.removeEventListener;
      const state: YtPlayerState = { videoId: 'abc', tracks: [{ lang: 'en' }], timedtext: null };
      const adapter = createYoutubeAdapter(video, bridgeWith(state));
      if (!adapter) throw new Error('no adapter');
      const controller = new AbortController();
      let outcome = 'pending';
      adapter.loadTrack(controller.signal).then(
        () => {
          outcome = 'resolved';
        },
        () => {
          outcome = 'rejected';
        },
      );
      await vi.advanceTimersByTimeAsync(100);
      expect(outcome).toBe('pending'); // waiting on loadedmetadata
      controller.abort();
      await vi.advanceTimersByTimeAsync(0);
      // Settled at once, its listener gone, with no timer left to run out.
      expect(outcome).toBe('rejected');
      expect(removed).toContain('loadedmetadata');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('falls back to the CC button when the hook does not answer', async () => {
    const video = player();
    const adapter = createYoutubeAdapter(video, bridgeWith(null));
    expect(await adapter?.detect()).toEqual({ lang: null, complete: false });
    await expect(adapter?.loadTrack()).rejects.toThrow('hook unavailable');
  });

  it('reports the caption already on screen when observing starts, with no DOM change', async () => {
    const video = player();
    showCaption('paused caption');
    const adapter = createYoutubeAdapter(video, bridgeWith(null));
    if (!adapter) throw new Error('no adapter');
    // Paused: the player will not touch its caption layer until playback resumes.
    const cues: string[] = [];
    const off = adapter.observeCues((shown) => cues.push(shown.map((c) => c.text).join(' ')));
    await vi.waitFor(() => expect(cues).toEqual(['paused caption']), { timeout: 2000 });
    off();
  });

  it('emits a cue once the caption DOM settles, and hides/restores the native captions', async () => {
    const video = player();
    const adapter = createYoutubeAdapter(video, bridgeWith(null));
    if (!adapter) throw new Error('no adapter');
    const cues: string[] = [];
    const off = adapter.observeCues((shown) => cues.push(shown.map((c) => c.text).join(' ')));
    const container = captionWindow();
    showCaption('hello');
    await new Promise((r) => setTimeout(r, 50));
    showCaption('hello there');
    // Poll rather than sleep a fixed time: the 400 ms settle delay leaves too
    // little margin under a loaded test run.
    await vi.waitFor(() => expect(cues).toEqual(['hello there']), { timeout: 3000 });
    // The player clearing its caption area is reported as an empty cue, once.
    showCaption();
    await vi.waitFor(() => expect(cues).toEqual(['hello there', '']), { timeout: 3000 });
    off();

    adapter.suppressNative?.(true);
    expect(container.style.visibility).toBe('hidden');
    adapter.suppressNative?.(false);
    expect(container.style.visibility).toBe('');
  });
});
