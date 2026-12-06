// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BgEvent, BgRequest } from '@/messaging/protocol';
import type { AppSettings } from '@/storage/schema';
import { DEFAULT_SETTINGS } from '@/storage/schema';
import type { CueListener, SiteAdapter, SubtitleCue, TrackInfo } from '@/video/adapter';

const fx = vi.hoisted(() => ({
  adapter: null as SiteAdapter | null,
  settings: null as AppSettings | null,
  onSettings: null as ((next: AppSettings) => void) | null,
  rpc: [] as Array<{ texts: string[]; targetLang: string }>,
  /** What `updateSettings` waits on; the test holds it to keep a save pending. */
  saving: null as Promise<void> | null,
  /** What the next translation request waits on before answering; cleared once taken. */
  gate: null as Promise<void> | null,
}));

vi.mock('@/messaging/port-client', () => ({
  runRpc: vi.fn(async (request: BgRequest): Promise<BgEvent> => {
    if (request.kind !== 'translate-video') throw new Error('unexpected request');
    const targetLang = request.vars.targetLang;
    fx.rpc.push({ texts: request.cues.map((c) => c.text), targetLang });
    const gate = fx.gate;
    fx.gate = null;
    await gate;
    return {
      type: 'video-result',
      cues: request.cues.map((c) => ({ id: c.id, text: `[${targetLang}] ${c.text}` })),
    };
  }),
}));
vi.mock('@/storage', () => ({
  getSettings: async () => fx.settings,
  updateSettings: async () => {
    await fx.saving;
  },
  watchSettings: (cb: (next: AppSettings) => void) => {
    fx.onSettings = cb;
  },
}));
vi.mock('@/ui/page/store', () => ({
  installHistoryPatch: () => {},
  LOCATION_EVENT: 'llmt-location-change',
}));
vi.mock('@/video/adapter', () => ({ findAdapter: () => fx.adapter }));
vi.mock('@/video/adapters/youtube', () => ({ youtubeAdapterFactory: {} }));
vi.mock('@/video/adapters/bilibili', () => ({ bilibiliAdapterFactory: {} }));
vi.mock('@/video/adapters/track', () => ({ trackAdapterFactory: {} }));

function settingsWith(targetLang: string, videoSubtitles: string[] = []): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    general: { ...DEFAULT_SETTINGS.general, targetLang },
    siteRules: { ...DEFAULT_SETTINGS.siteRules, videoSubtitles },
  };
}

/** A hand-driven adapter: the test decides when loadTrack settles and which cues show. */
function fakeAdapter(info: TrackInfo) {
  const video = document.createElement('video');
  let settle: { resolve: (cues: SubtitleCue[]) => void; reject: (e: Error) => void } | null = null;
  let loadStarted: () => void = () => {};
  const loading = new Promise<void>((r) => {
    loadStarted = r;
  });
  let listener: CueListener | null = null;
  const emit = (...shown: SubtitleCue[]) => listener?.(shown);
  const adapter: SiteAdapter = {
    id: 'track',
    video,
    detect: async () => info,
    loadTrack: () =>
      new Promise((resolve, reject) => {
        settle = { resolve, reject };
        loadStarted();
      }),
    observeCues: (l) => {
      listener = l;
      return () => {
        listener = null;
      };
    },
  };
  return {
    adapter,
    loading,
    resolve: (cues: SubtitleCue[]) => settle?.resolve(cues),
    reject: (e: Error) => settle?.reject(e),
    /** The player now shows these cues (none: it cleared). */
    emit,
  };
}

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0));
};

/** Each test gets a fresh store: its state lives at module level. */
async function loadStore() {
  vi.resetModules();
  return import('@/ui/video/store');
}

const CUE: SubtitleCue = { start: 0, end: 3, text: 'old video cue' };

afterEach(() => {
  fx.adapter = null;
  fx.onSettings = null;
  fx.rpc.length = 0;
  fx.saving = null;
  fx.gate = null;
});

describe('video store start()', () => {
  it('sends nothing when switched off while the whole track was still loading', async () => {
    fx.settings = settingsWith('zh-CN');
    const store = await loadStore();
    const fake = fakeAdapter({ lang: 'en', complete: true });
    fx.adapter = fake.adapter;
    const starting = store.start();
    await fake.loading;
    await store.setEnabled(false);
    fake.resolve([CUE]);
    await starting;
    await flush();
    expect(fx.rpc).toEqual([]);
    expect(store.getState().status).toBe('idle');
  });

  it('aborts the track load when switched off, before the native captions are put back', async () => {
    fx.settings = settingsWith('zh-CN');
    const store = await loadStore();
    const fake = fakeAdapter({ lang: 'en', complete: true });
    const order: string[] = [];
    let signal: AbortSignal | undefined;
    fx.adapter = {
      ...fake.adapter,
      loadTrack: (s) => {
        signal = s;
        s?.addEventListener('abort', () => order.push('abort'));
        return fake.adapter.loadTrack(s);
      },
      suppressNative: (on) => order.push(on ? 'hide' : 'restore'),
    };
    const starting = store.start();
    await fake.loading;
    expect(signal?.aborted).toBe(false);
    await store.setEnabled(false);
    expect(signal?.aborted).toBe(true);
    expect(order).toEqual(['hide', 'abort', 'restore']);
    fake.reject(new Error('aborted'));
    await starting;
  });

  it('settles quietly when the stale load fails after the switch went off', async () => {
    fx.settings = settingsWith('zh-CN');
    const store = await loadStore();
    const fake = fakeAdapter({ lang: 'en', complete: true });
    fx.adapter = fake.adapter;
    const starting = store.start();
    await fake.loading;
    await store.setEnabled(false);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fake.reject(new Error('track load failed'));
    await expect(starting).resolves.toBeUndefined();
    warn.mockRestore();
    expect(store.getState().status).toBe('idle');
    expect(fx.rpc).toEqual([]);
  });

  it('sends nothing when the track loads while the switch-off is still being saved', async () => {
    fx.settings = settingsWith('zh-CN', [location.hostname]);
    const store = await loadStore();
    const fake = fakeAdapter({ lang: 'en', complete: true });
    fx.adapter = fake.adapter;
    const starting = store.start();
    await fake.loading;
    let saved = () => {};
    fx.saving = new Promise<void>((r) => {
      saved = r;
    });
    const switchingOff = store.setEnabled(false);
    // The session is gone as soon as the switch goes off, not once it is saved.
    expect(store.getState().status).toBe('idle');
    fake.resolve([CUE]);
    await starting;
    await flush();
    expect(fx.rpc).toEqual([]);
    saved();
    await switchingOff;
    expect(store.getState().status).toBe('idle');
  });

  it('drops a start still detecting when the page navigates to another video', async () => {
    fx.settings = settingsWith('zh-CN');
    const store = await loadStore();
    let detected: (info: TrackInfo) => void = () => {};
    const fake = fakeAdapter({ lang: 'en', complete: true });
    fx.adapter = { ...fake.adapter, detect: async () => null };
    await store.watch();
    fx.adapter = {
      ...fake.adapter,
      detect: () =>
        new Promise<TrackInfo>((r) => {
          detected = r;
        }),
    };
    const starting = store.start();
    await flush();
    expect(store.getState().status).toBe('detecting');
    window.dispatchEvent(new Event('llmt-location-change'));
    expect(store.getState().status).toBe('idle');
    detected({ lang: 'en', complete: true });
    await starting;
    await flush();
    expect(fx.rpc).toEqual([]);
    expect(store.getState().status).toBe('idle');
    store.stop();
  });

  it('drops a passive probe still detecting when the page navigates, on a remembered site', async () => {
    fx.settings = settingsWith('zh-CN', [location.hostname]);
    const store = await loadStore();
    // Episode A: its probe is still waiting on the site API when the page moves on.
    let detected: (info: TrackInfo) => void = () => {};
    const episodeA = fakeAdapter({ lang: 'en', complete: false });
    fx.adapter = {
      ...episodeA.adapter,
      detect: () =>
        new Promise<TrackInfo>((r) => {
          detected = r;
        }),
    };
    const watching = store.watch();
    await flush();
    window.dispatchEvent(new Event('llmt-location-change'));
    fx.adapter = null; // episode B: not probed yet
    detected({ lang: 'en', complete: false });
    await watching;
    await flush();
    episodeA.emit({ start: 0, end: 3, text: 'episode A' });
    await flush();
    expect(fx.rpc).toEqual([]);
    expect(store.getState().status).toBe('idle');
    expect(store.getState().available).toBe(false);
    // A click before the next probe must not pick up episode A either.
    await store.start();
    episodeA.emit({ start: 1, end: 3, text: 'episode A again' });
    await flush();
    expect(fx.rpc).toEqual([]);
    store.stop();
    // This store's probe timers outlive the test and would find the next
    // test's adapter; forgetting the site keeps them from starting on it.
    fx.onSettings?.(settingsWith('zh-CN'));
  });

  // The site switches episodes from its own scripts: the URL changes, and the
  // media event that would tell us comes only later (or not before we act).
  describe('when the URL moves on with no navigation signal yet', () => {
    const home = location.href;
    const moveTo = (search: string) => history.replaceState(null, '', search);
    afterEach(() => history.replaceState(null, '', home));

    it('drops a passive probe whose detect() returns after the URL changed, on a remembered site', async () => {
      fx.settings = settingsWith('zh-CN', [location.hostname]);
      const store = await loadStore();
      moveTo('?p=1');
      let detected: (info: TrackInfo) => void = () => {};
      const episodeA = fakeAdapter({ lang: 'en', complete: true });
      fx.adapter = {
        ...episodeA.adapter,
        detect: () =>
          new Promise<TrackInfo>((r) => {
            detected = r;
          }),
      };
      const watching = store.watch();
      await flush();
      moveTo('?p=2'); // no LOCATION_EVENT, no media event yet
      fx.adapter = null; // episode B: not probed yet
      detected({ lang: 'en', complete: true });
      await watching;
      await flush();
      episodeA.resolve([{ start: 0, end: 3, text: 'episode A' }]);
      await flush();
      expect(fx.rpc).toEqual([]);
      expect(store.getState().status).toBe('idle');
      expect(store.getState().available).toBe(false);
      store.stop();
      fx.onSettings?.(settingsWith('zh-CN'));
    });

    it('does not reuse the candidate a probe found on the previous URL when the toggle is clicked', async () => {
      fx.settings = settingsWith('zh-CN');
      const store = await loadStore();
      moveTo('?p=1');
      const episodeA = fakeAdapter({ lang: 'en', complete: true });
      fx.adapter = episodeA.adapter;
      await store.watch();
      expect(store.getState().available).toBe(true);
      moveTo('?p=2');
      const episodeB = fakeAdapter({ lang: 'en', complete: true });
      fx.adapter = episodeB.adapter;
      const starting = store.start();
      await Promise.race([episodeA.loading, episodeB.loading]);
      episodeA.resolve([{ start: 0, end: 3, text: 'episode A' }]);
      episodeB.resolve([{ start: 0, end: 3, text: 'episode B' }]);
      await starting;
      await flush();
      expect(fx.rpc.map((r) => r.texts)).toEqual([['episode B']]);
      store.stop();
    });

    it("does not take the previous URL's candidate while a probe of the new URL is still detecting", async () => {
      fx.settings = settingsWith('zh-CN');
      const store = await loadStore();
      moveTo('?p=1');
      const episodeA = fakeAdapter({ lang: 'en', complete: true });
      fx.adapter = episodeA.adapter;
      await store.watch();
      expect(store.getState().available).toBe(true);
      moveTo('?p=2');
      // Episode B's <track> shows up before any media event: a DOM-driven
      // probe looks at the new URL and waits on the site for its answer.
      let detectedB: (info: TrackInfo) => void = () => {};
      const answerB = new Promise<TrackInfo>((r) => {
        detectedB = r;
      });
      const episodeB = fakeAdapter({ lang: 'en', complete: true });
      fx.adapter = { ...episodeB.adapter, detect: () => answerB };
      document.body.appendChild(document.createElement('track'));
      // Past the probe's DOM-churn delay: B's probe has started and is waiting.
      await new Promise((r) => setTimeout(r, 600));
      const starting = store.start();
      await flush();
      episodeA.resolve([{ start: 0, end: 3, text: 'episode A' }]);
      await flush();
      expect(fx.rpc).toEqual([]);
      detectedB({ lang: 'en', complete: true });
      await episodeB.loading;
      episodeB.resolve([{ start: 0, end: 3, text: 'episode B' }]);
      await starting;
      await flush();
      expect(fx.rpc.map((r) => r.texts)).toEqual([['episode B']]);
      store.stop();
      for (const node of document.body.querySelectorAll('track')) node.remove();
    });

    it("keeps a session started on the new URL when the old URL's probe returns late", async () => {
      fx.settings = settingsWith('zh-CN');
      const store = await loadStore();
      moveTo('?p=1');
      let detectedA: (info: TrackInfo) => void = () => {};
      const episodeA = fakeAdapter({ lang: 'en', complete: true });
      fx.adapter = {
        ...episodeA.adapter,
        detect: () =>
          new Promise<TrackInfo>((r) => {
            detectedA = r;
          }),
      };
      const watching = store.watch();
      await flush();
      moveTo('?p=2'); // no LOCATION_EVENT, no media event yet
      const episodeB = fakeAdapter({ lang: 'en', complete: true });
      fx.adapter = episodeB.adapter;
      const enabling = store.setEnabled(true);
      await episodeB.loading;
      episodeB.resolve([{ start: 0, end: 3, text: 'episode B' }]);
      await enabling;
      await flush();
      expect(store.getState().status).toBe('active');
      expect(fx.rpc.map((r) => r.texts)).toEqual([['episode B']]);
      // Episode A's probe answers now: its result is stale and must leave B alone.
      detectedA({ lang: 'en', complete: true });
      await watching;
      await flush();
      expect(store.getState().status).toBe('active');
      // The toggle stays up to switch B off (start() checked B's track itself).
      expect(store.getState().available).toBe(true);
      expect(fx.rpc.map((r) => r.texts)).toEqual([['episode B']]);
      store.stop();
      fx.onSettings?.(settingsWith('zh-CN'));
    });

    it('sends nothing when the URL changes while the track is loading', async () => {
      fx.settings = settingsWith('zh-CN');
      const store = await loadStore();
      moveTo('?p=1');
      const episodeA = fakeAdapter({ lang: 'en', complete: true });
      fx.adapter = episodeA.adapter;
      const starting = store.start();
      await episodeA.loading;
      moveTo('?p=2');
      fx.adapter = null;
      episodeA.resolve([{ start: 0, end: 3, text: 'episode A' }]);
      await starting;
      await flush();
      expect(fx.rpc).toEqual([]);
      expect(store.getState().status).toBe('idle');
      store.stop();
    });

    // bilibili's player, when another part is clicked, resets the same <video>
    // (abort, emptied, timeupdate at 0) and only pushes the new URL ~370 ms
    // later, after loadedmetadata; canplay comes after that (docs/issues/0010).
    const EPISODE_1: SubtitleCue[] = [
      { start: 0, end: 5, text: 'episode 1 first cue' },
      { start: 200, end: 205, text: 'episode 1 later cue' },
    ];
    const media = (video: HTMLVideoElement, type: string, time?: number) => {
      if (time !== undefined) video.currentTime = time;
      video.dispatchEvent(new Event(type));
    };

    it('asks for nothing from the old episode while the player resets the video before the URL changes', async () => {
      fx.settings = settingsWith('zh-CN');
      const store = await loadStore();
      moveTo('?p=1');
      const episode1 = fakeAdapter({ lang: 'en', complete: true });
      const video = episode1.adapter.video;
      document.body.appendChild(video);
      fx.adapter = episode1.adapter;
      await store.watch();
      video.currentTime = 100;
      const starting = store.start();
      await episode1.loading;
      episode1.resolve(EPISODE_1);
      await starting;
      await flush();
      expect(fx.rpc.map((r) => r.texts)).toEqual([['episode 1 later cue']]);

      // The click: the URL has not moved yet.
      media(video, 'abort');
      media(video, 'emptied', 0);
      media(video, 'timeupdate', 0);
      await flush();
      media(video, 'loadedmetadata');
      await flush();
      moveTo('?p=2');
      fx.adapter = null;
      media(video, 'canplay');
      media(video, 'playing');
      media(video, 'timeupdate', 0.2);
      await flush();
      expect(fx.rpc.map((r) => r.texts)).toEqual([['episode 1 later cue']]);
      expect(store.getState().status).toBe('idle');
      store.stop();
      video.remove();
    });

    it('keeps translating once the reset video plays again on the same URL', async () => {
      fx.settings = settingsWith('zh-CN');
      const store = await loadStore();
      moveTo('?p=1');
      const episode1 = fakeAdapter({ lang: 'en', complete: true });
      const video = episode1.adapter.video;
      document.body.appendChild(video);
      fx.adapter = episode1.adapter;
      await store.watch();
      video.currentTime = 100;
      const starting = store.start();
      await episode1.loading;
      episode1.resolve(EPISODE_1);
      await starting;
      await flush();

      // A reload of the same media (quality switch, an ad): no navigation.
      media(video, 'emptied', 0);
      media(video, 'timeupdate', 0);
      await flush();
      expect(fx.rpc.map((r) => r.texts)).toEqual([['episode 1 later cue']]);
      media(video, 'canplay');
      media(video, 'timeupdate', 0.2);
      await flush();
      expect(fx.rpc.map((r) => r.texts)).toEqual([
        ['episode 1 later cue'],
        ['episode 1 first cue'],
      ]);
      expect(store.getState().status).toBe('active');
      store.stop();
      video.remove();
    });

    it('does not load the old episode when started while the player resets the video', async () => {
      fx.settings = settingsWith('zh-CN');
      const store = await loadStore();
      moveTo('?p=1');
      const episode1 = fakeAdapter({ lang: 'en', complete: true });
      const video = episode1.adapter.video;
      document.body.appendChild(video);
      let loads1 = 0;
      fx.adapter = {
        ...episode1.adapter,
        loadTrack: (s) => {
          loads1 += 1;
          return episode1.adapter.loadTrack(s);
        },
      };
      await store.watch();
      expect(store.getState().available).toBe(true);

      // The click resets the video, then the shortcut asks to start.
      media(video, 'emptied', 0);
      const starting = store.start();
      await flush();
      expect(loads1).toBe(0);
      moveTo('?p=2');
      const episode2 = fakeAdapter({ lang: 'en', complete: true });
      fx.adapter = { ...episode2.adapter, video };
      media(video, 'loadedmetadata');
      media(video, 'canplay');
      await starting;
      await flush();
      expect(loads1).toBe(0);
      expect(fx.rpc).toEqual([]);
      store.stop();
      video.remove();
    });

    it('stops the session of the previous URL when the probe of an older one returns on a third', async () => {
      fx.settings = settingsWith('zh-CN');
      const store = await loadStore();
      moveTo('?p=1');
      let detected1: (info: TrackInfo | null) => void = () => {};
      const episode1 = fakeAdapter({ lang: 'en', complete: true });
      const video = episode1.adapter.video;
      fx.adapter = {
        ...episode1.adapter,
        detect: () =>
          new Promise<TrackInfo | null>((r) => {
            detected1 = r;
          }),
      };
      const watching = store.watch();
      await flush();
      moveTo('?p=2');
      const episode2 = fakeAdapter({ lang: 'en', complete: true });
      fx.adapter = { ...episode2.adapter, video };
      const enabling = store.setEnabled(true);
      await episode2.loading;
      episode2.resolve([
        { start: 0, end: 5, text: 'episode 2 initial cue' },
        { start: 200, end: 205, text: 'episode 2 later cue' },
      ]);
      await enabling;
      await flush();
      expect(fx.rpc.map((r) => r.texts)).toEqual([['episode 2 initial cue']]);

      moveTo('?p=3'); // no media event yet
      fx.adapter = null;
      detected1(null);
      await watching;
      await flush();
      media(video, 'timeupdate', 200);
      await flush();
      expect(fx.rpc.map((r) => r.texts)).toEqual([['episode 2 initial cue']]);
      expect(store.getState().status).toBe('idle');
      store.stop();
      fx.onSettings?.(settingsWith('zh-CN'));
    });
  });
});

describe('video store toggle', () => {
  it('keeps the toggle of a running session when a passive probe of the same URL says no track', async () => {
    fx.settings = settingsWith('zh-CN');
    const store = await loadStore();
    let detectedPassive: (info: TrackInfo | null) => void = () => {};
    const fake = fakeAdapter({ lang: 'en', complete: true });
    fx.adapter = {
      ...fake.adapter,
      detect: () =>
        new Promise<TrackInfo | null>((r) => {
          detectedPassive = r;
        }),
    };
    const watching = store.watch();
    await flush();
    fx.adapter = fake.adapter;
    const starting = store.start();
    await fake.loading;
    fake.resolve([CUE]);
    await starting;
    expect(store.getState().available).toBe(true);
    expect(store.getState().rect).not.toBeNull();

    detectedPassive(null);
    await watching;
    expect(store.getState().status).toBe('active');
    expect(store.getState().available).toBe(true);
    expect(store.getState().rect).not.toBeNull();
    store.stop();
  });

  it('shows a usable toggle while a shortcut start loads the track', async () => {
    fx.settings = settingsWith('zh-CN');
    const store = await loadStore();
    const fake = fakeAdapter({ lang: 'en', complete: true });
    fx.adapter = fake.adapter;
    const starting = store.start();
    await fake.loading;
    expect(store.getState().status).toBe('detecting');
    expect(store.getState().available).toBe(true);
    expect(store.getState().rect).not.toBeNull();
    fake.resolve([CUE]);
    await starting;
    store.stop();
  });
});

describe('video store live path', () => {
  it('reuses a translation it already has when a cue shows again after a seek back', async () => {
    fx.settings = settingsWith('zh-CN');
    const store = await loadStore();
    const fake = fakeAdapter({ lang: 'en', complete: false });
    fx.adapter = fake.adapter;
    await store.start();
    fake.emit(CUE);
    await flush();
    fake.emit();
    fake.emit(CUE);
    await flush();
    expect(fx.rpc).toHaveLength(1);
    expect(store.getState().shown).toEqual([{ cue: CUE, translation: '[zh-CN] old video cue' }]);
    store.stop();
  });

  it('does not ask for a waiting cue the player replaced with one it already translated', async () => {
    fx.settings = settingsWith('zh-CN');
    const store = await loadStore();
    const fake = fakeAdapter({ lang: 'en', complete: false });
    fx.adapter = fake.adapter;
    await store.start();
    const seen: SubtitleCue = { start: 0, end: 30, text: 'seen before' };
    const a: SubtitleCue = { start: 0, end: 30, text: 'A' };
    const b: SubtitleCue = { start: 0, end: 30, text: 'B' };
    fake.emit(seen);
    await flush();
    let answer = () => {};
    fx.gate = new Promise<void>((r) => {
      answer = r;
    });
    fake.emit(a); // in flight, held
    await flush();
    fake.emit(b); // waiting behind it
    fake.emit(seen); // a seek back: already translated, b is off screen
    answer();
    await flush();
    expect(fx.rpc.map((r) => r.texts)).toEqual([['seen before'], ['A']]);
    expect(store.getState().shown).toEqual([{ cue: seen, translation: '[zh-CN] seen before' }]);
    store.stop();
  });

  it('shows every cue still active after a seek back from overlapping cues', async () => {
    fx.settings = settingsWith('zh-CN');
    const store = await loadStore();
    const fake = fakeAdapter({ lang: 'en', complete: false });
    fx.adapter = fake.adapter;
    await store.start();
    const a: SubtitleCue = { start: 0, end: 15, text: 'A' };
    const b: SubtitleCue = { start: 10, end: 20, text: 'B' };
    const at = (time: number) => {
      fake.adapter.video.currentTime = time;
    };
    at(5);
    fake.emit(a);
    await flush();
    at(12);
    fake.emit(a, b);
    await flush();
    expect(store.getState().shown).toEqual([
      { cue: a, translation: '[zh-CN] A' },
      { cue: b, translation: '[zh-CN] B' },
    ]);
    at(5);
    fake.emit(a);
    await flush();
    expect(store.getState().shown).toEqual([{ cue: a, translation: '[zh-CN] A' }]);
    expect(fx.rpc.map((r) => r.texts)).toEqual([['A'], ['B']]);
    store.stop();
  });

  it('translates both cues when playback first lands where two overlap, and keeps the first after a seek back', async () => {
    fx.settings = settingsWith('zh-CN');
    const store = await loadStore();
    const fake = fakeAdapter({ lang: 'en', complete: false });
    fx.adapter = fake.adapter;
    await store.start();
    const a: SubtitleCue = { start: 0, end: 15, text: 'A' };
    const b: SubtitleCue = { start: 10, end: 20, text: 'B' };
    fake.adapter.video.currentTime = 12;
    fake.emit(a, b);
    await flush();
    expect(fx.rpc.map((r) => r.texts)).toEqual([['A'], ['B']]);
    expect(store.getState().shown).toEqual([
      { cue: a, translation: '[zh-CN] A' },
      { cue: b, translation: '[zh-CN] B' },
    ]);
    fake.adapter.video.currentTime = 5;
    fake.emit(a);
    await flush();
    expect(store.getState().shown).toEqual([{ cue: a, translation: '[zh-CN] A' }]);
    expect(fx.rpc).toHaveLength(2);
    store.stop();
  });
});

describe('video store target language change', () => {
  it('restarts in the new language instead of mixing old and new translations', async () => {
    fx.settings = settingsWith('zh-CN');
    const store = await loadStore();
    const fake = fakeAdapter({ lang: 'en', complete: true });
    fx.adapter = fake.adapter;
    await store.watch();
    const starting = store.setEnabled(true);
    await fake.loading;
    fake.resolve([CUE]);
    await starting;
    await flush();
    expect(fx.rpc).toEqual([{ texts: ['old video cue'], targetLang: 'zh-CN' }]);

    const next = fakeAdapter({ lang: 'en', complete: true });
    fx.adapter = next.adapter;
    fx.onSettings?.(settingsWith('ja', [location.hostname]));
    // The old session is gone at once: no zh-CN line stays on screen.
    expect(store.getState().shown).toEqual([]);
    await next.loading; // the probe found the video again and the remembered site restarted it
    next.resolve([CUE]);
    await flush();
    expect(fx.rpc.at(-1)).toEqual({ texts: ['old video cue'], targetLang: 'ja' });
    store.stop();
  });

  it('hides the toggle and stops when the target becomes the track language', async () => {
    fx.settings = settingsWith('zh-CN');
    const store = await loadStore();
    const fake = fakeAdapter({ lang: 'en', complete: false });
    fx.adapter = fake.adapter;
    await store.watch();
    expect(store.getState().available).toBe(true);
    await store.setEnabled(true);
    expect(store.getState().status).toBe('active');

    fx.onSettings?.(settingsWith('en', [location.hostname]));
    expect(store.getState().status).toBe('idle');
    await new Promise((r) => setTimeout(r, 700));
    expect(store.getState().available).toBe(false);
    expect(store.getState().status).toBe('idle');
  });

  it('start() does nothing for a track already in the target language', async () => {
    fx.settings = settingsWith('en');
    const store = await loadStore();
    const fake = fakeAdapter({ lang: 'en-US', complete: false });
    fx.adapter = fake.adapter;
    await store.start();
    fake.emit(CUE);
    await flush();
    expect(fx.rpc).toEqual([]);
    expect(store.getState().status).toBe('idle');
    expect(store.getState().available).toBe(false);
  });

  it('hides the toggle at once on a language change, so a click before the probe cannot start', async () => {
    fx.settings = settingsWith('zh-CN');
    const store = await loadStore();
    const fake = fakeAdapter({ lang: 'en', complete: false });
    fx.adapter = fake.adapter;
    await store.watch();
    await store.setEnabled(true);
    fake.emit(CUE);
    await flush();
    expect(fx.rpc).toEqual([{ texts: ['old video cue'], targetLang: 'zh-CN' }]);

    fx.onSettings?.(settingsWith('en', [location.hostname]));
    // Until the probe has looked again, the toggle may not belong on this video.
    expect(store.getState().available).toBe(false);
    // A click that still lands (or a shortcut) checks the language itself.
    await store.setEnabled(true);
    fake.emit({ ...CUE, start: 1 });
    await flush();
    expect(fx.rpc.filter((r) => r.targetLang === 'en')).toEqual([]);
    expect(store.getState().status).toBe('idle');
    expect(store.getState().available).toBe(false);
    store.stop();
  });
});
