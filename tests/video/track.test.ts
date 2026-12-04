// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { findAdapter, pickVideo } from '@/video/adapter';
import { createTrackAdapter, pickTrackElement, trackAdapterFactory } from '@/video/adapters/track';

const VTT = 'WEBVTT\n\n00:00.000 --> 00:01.000\nHello\n\n00:01.000 --> 00:02.000\nWorld\n';

function videoWith(html: string): HTMLVideoElement {
  document.body.innerHTML = `<video id="v">${html}</video>`;
  return document.getElementById('v') as HTMLVideoElement;
}

const okFetch = (body = VTT) =>
  vi.fn(async (_input: string | URL | Request) => {
    return { ok: true, status: 200, text: async () => body } as Response;
  });

describe('pickTrackElement', () => {
  it('ignores non-subtitle kinds and prefers the default track', () => {
    const video = videoWith(
      '<track kind="chapters" src="c.vtt">' +
        '<track kind="subtitles" srclang="en" src="en.vtt">' +
        '<track kind="captions" srclang="de" src="de.vtt" default>',
    );
    expect(pickTrackElement(video)?.srclang).toBe('de');
  });

  it('falls back to the first subtitle track', () => {
    const video = videoWith(
      '<track kind="subtitles" srclang="en" src="en.vtt"><track kind="subtitles" srclang="fr" src="fr.vtt">',
    );
    expect(pickTrackElement(video)?.srclang).toBe('en');
  });

  it('returns null without any subtitle track', () => {
    expect(pickTrackElement(videoWith('<track kind="metadata" src="m.vtt">'))).toBeNull();
    expect(pickTrackElement(videoWith(''))).toBeNull();
  });
});

describe('createTrackAdapter', () => {
  it('reports the language and label, and complete when the track has a src', async () => {
    const video = videoWith('<track kind="subtitles" srclang="en" label="English" src="en.vtt">');
    const adapter = createTrackAdapter(video, { fetch: okFetch(), loadTimeoutMs: 0 });
    expect(adapter?.id).toBe('track');
    expect(await adapter?.detect()).toEqual({ lang: 'en', label: 'English', complete: true });
  });

  it('reports lang null when the page gives no srclang', async () => {
    const video = videoWith('<track kind="subtitles" src="x.vtt">');
    const adapter = createTrackAdapter(video, { fetch: okFetch(), loadTimeoutMs: 0 });
    expect((await adapter?.detect())?.lang).toBeNull();
  });

  it('falls back to fetching and parsing the file when the browser loads nothing', async () => {
    const video = videoWith('<track kind="subtitles" srclang="en" src="/subs.vtt">');
    const fetch = okFetch();
    const adapter = createTrackAdapter(video, { fetch, loadTimeoutMs: 0 });
    const cues = await adapter?.loadTrack();
    expect(cues).toEqual([
      { start: 0, end: 1, text: 'Hello' },
      { start: 1, end: 2, text: 'World' },
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0]?.[0])).toContain('/subs.vtt');
  });

  it('rejects when the file cannot be fetched', async () => {
    const video = videoWith('<track kind="subtitles" srclang="en" src="/missing.vtt">');
    const fetch = vi.fn(async (_input: string | URL | Request) => {
      return { ok: false, status: 404, text: async () => '' } as Response;
    });
    const adapter = createTrackAdapter(video, { fetch, loadTimeoutMs: 0 });
    await expect(adapter?.loadTrack()).rejects.toThrow('404');
  });

  it('returns null for a video without subtitle tracks', () => {
    expect(createTrackAdapter(videoWith(''))).toBeNull();
  });
});

describe('findAdapter / pickVideo', () => {
  it('returns null on a page without video', () => {
    document.body.innerHTML = '<p>no media</p>';
    expect(pickVideo(document)).toBeNull();
    expect(findAdapter([trackAdapterFactory], document, { hostname: 'example.com' })).toBeNull();
  });

  it('tries site factories in order and falls through to the generic one', () => {
    const video = videoWith('<track kind="subtitles" srclang="en" src="en.vtt">');
    const site = {
      id: 'youtube' as const,
      matches: (l: { hostname: string }) => l.hostname.endsWith('youtube.com'),
      create: vi.fn(() => null),
    };
    const adapter = findAdapter([site, trackAdapterFactory], document, {
      hostname: 'www.youtube.com',
    });
    expect(site.create).toHaveBeenCalledWith(video);
    expect(adapter?.id).toBe('track');
    expect(adapter?.video).toBe(video);
  });

  it('skips factories whose domain does not match', () => {
    videoWith('<track kind="subtitles" srclang="en" src="en.vtt">');
    const site = {
      id: 'bilibili' as const,
      matches: (l: { hostname: string }) => l.hostname.endsWith('bilibili.com'),
      create: vi.fn(() => null),
    };
    findAdapter([site, trackAdapterFactory], document, { hostname: 'example.com' });
    expect(site.create).not.toHaveBeenCalled();
  });
});

describe('createTrackAdapter observeCues', () => {
  /** A stand-in TextTrack: happy-dom has none, so cues are driven by hand. */
  function fakeTrack(video: HTMLVideoElement) {
    const element = video.querySelector('track') as HTMLTrackElement;
    const textTrack = Object.assign(new EventTarget(), {
      mode: 'showing' as TextTrackMode,
      cues: null,
      activeCues: [] as unknown as TextTrackCueList,
    });
    Object.defineProperty(element, 'track', { value: textTrack });
    const show = (...cues: Array<[number, number, string]>) => {
      textTrack.activeCues = cues.map(([startTime, endTime, text]) => ({
        startTime,
        endTime,
        text,
      })) as unknown as TextTrackCueList;
      textTrack.dispatchEvent(new Event('cuechange'));
    };
    return { show };
  }

  it('reports every active cue whenever the set changes, including after a seek back', () => {
    const video = videoWith('<track kind="subtitles" srclang="en" src="en.vtt">');
    const { show } = fakeTrack(video);
    const adapter = createTrackAdapter(video, { fetch: okFetch(), loadTimeoutMs: 0 });
    const seen: string[][] = [];
    const off = adapter?.observeCues((shown) => seen.push(shown.map((c) => c.text)));
    show([0, 1, 'Hello']);
    show([0, 1, 'Hello'], [0.5, 2, 'World']); // overlap: both show
    show([0, 1, 'Hello'], [0.5, 2, 'World']); // same set again: nothing new to say
    show([0, 1, 'Hello']); // dragged back to where only the first shows
    show();
    show([0, 1, 'Hello']); // the user dragged back
    expect(seen).toEqual([['Hello'], ['Hello', 'World'], ['Hello'], [], ['Hello']]);
    off?.();
  });
});
