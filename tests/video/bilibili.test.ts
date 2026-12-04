// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import {
  BILI_CAPTION_SELECTORS,
  createBilibiliAdapter,
  parseSubtitleFile,
  parseVideoLocation,
  pickOriginalTrack,
  subtitleFileUrl,
  trackLanguage,
} from '@/video/adapters/bilibili';

const loc = (pathname: string, search = '') => ({ pathname, search });

describe('parseVideoLocation', () => {
  it('reads the BV id and the part number', () => {
    expect(parseVideoLocation(loc('/video/BV1GJ411x7h7/'))).toEqual({
      bvid: 'BV1GJ411x7h7',
      page: 1,
    });
    expect(parseVideoLocation(loc('/video/BV1Js411o76u', '?p=2&t=10'))).toEqual({
      bvid: 'BV1Js411o76u',
      page: 2,
    });
    expect(parseVideoLocation(loc('/video/BV1Js411o76u', '?p=abc'))?.page).toBe(1);
  });

  it('returns null off a video page', () => {
    expect(parseVideoLocation(loc('/'))).toBeNull();
    expect(parseVideoLocation(loc('/bangumi/play/ep1'))).toBeNull();
  });
});

describe('pickOriginalTrack / trackLanguage', () => {
  it('prefers the uploaded track in the auto-generated language, then the auto-generated one', () => {
    const tracks = [
      { lan: 'en-US', subtitle_url: 'a' },
      { lan: 'zh-CN', subtitle_url: 'b' },
      { lan: 'ai-zh', subtitle_url: 'c' },
    ];
    expect(pickOriginalTrack(tracks)?.lan).toBe('zh-CN');
    expect(pickOriginalTrack([tracks[0], tracks[2]])?.lan).toBe('ai-zh');
  });

  it('takes the first track without an auto-generated hint and null for none', () => {
    expect(pickOriginalTrack([{ lan: 'ja', subtitle_url: 'a' }])?.lan).toBe('ja');
    expect(pickOriginalTrack([])).toBeNull();
  });

  it('maps ai-zh to zh and leaves other tags alone', () => {
    expect(trackLanguage({ lan: 'ai-zh', subtitle_url: '' })).toBe('zh');
    expect(trackLanguage({ lan: 'en-US', subtitle_url: '' })).toBe('en-US');
  });
});

describe('subtitleFileUrl', () => {
  it('upgrades protocol-relative and plain http URLs to https', () => {
    expect(subtitleFileUrl('//aisubtitle.hdslb.com/bfs/x.json?auth_key=1')).toBe(
      'https://aisubtitle.hdslb.com/bfs/x.json?auth_key=1',
    );
    expect(subtitleFileUrl('http://aisubtitle.hdslb.com/bfs/x.json')).toBe(
      'https://aisubtitle.hdslb.com/bfs/x.json',
    );
    expect(subtitleFileUrl('https://aisubtitle.hdslb.com/bfs/x.json')).toBe(
      'https://aisubtitle.hdslb.com/bfs/x.json',
    );
  });
});

describe('parseSubtitleFile', () => {
  it('reads body items in time order and skips broken ones', () => {
    const src = JSON.stringify({
      font_size: 0.4,
      body: [
        { from: 22.7, to: 26.4, content: 'You know the rules', location: 2 },
        { from: 18.788, to: 22.475, content: ' Were no  strangers to love ' },
        { from: 30, to: 29, content: 'ends before it starts' },
        { from: 31, to: 32, content: '   ' },
        { from: 'x', to: 2, content: 'bad' },
      ],
    });
    expect(parseSubtitleFile(src)).toEqual([
      { start: 18.788, end: 22.475, text: 'Were no strangers to love' },
      { start: 22.7, end: 26.4, text: 'You know the rules' },
    ]);
  });

  it('returns an empty list for malformed input', () => {
    expect(parseSubtitleFile('')).toEqual([]);
    expect(parseSubtitleFile('{}')).toEqual([]);
  });
});

/** The class a single-class selector such as '.a-b' matches. */
const classOf = (selector: string) => selector.replace(/^\./, '');

describe('createBilibiliAdapter', () => {
  // A mock of the player's caption markup, built from the adapter's own
  // selectors so no site class name is pinned here; the real player's DOM is
  // checked by the manual smoke (ADR-0008).
  function player(): HTMLVideoElement {
    const container = document.createElement('div');
    const video = document.createElement('video');
    video.id = 'v';
    const layer = document.createElement('div');
    layer.className = classOf(BILI_CAPTION_SELECTORS.layer);
    container.append(video, layer);
    document.body.replaceChildren(container);
    return video;
  }

  const captionLayer = () => document.querySelector(BILI_CAPTION_SELECTORS.layer) as HTMLElement;

  /** Put a caption on the layer: the major line, and optionally a second line under it. */
  function showCaption(major: string, minor?: string): void {
    const line = (className: string, text: string) => {
      const div = document.createElement('div');
      div.className = className;
      const span = document.createElement('span');
      span.textContent = text;
      div.appendChild(span);
      return div;
    };
    const lines = [line(classOf(BILI_CAPTION_SELECTORS.majorLine), major)];
    if (minor) lines.push(line('other-line', minor));
    captionLayer().replaceChildren(...lines);
  }

  const json = (value: unknown) =>
    ({
      ok: true,
      status: 200,
      json: async () => value,
      text: async () => JSON.stringify(value),
    }) as Response;

  function apiFetch(subtitles: unknown[], file: unknown = { body: [] }) {
    return vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('https://api.bilibili.com/x/web-interface/view')) {
        return json({ code: 0, data: { aid: 80433022, cid: 1, pages: [{ cid: 1 }, { cid: 2 }] } });
      }
      if (url.startsWith('https://api.bilibili.com/x/v2/dm/view')) {
        return json({ code: 0, data: { subtitle: { subtitles } } });
      }
      if (url.startsWith('https://aisubtitle.hdslb.com/')) return json(file);
      return { ok: false, status: 404, json: async () => ({}), text: async () => '' } as Response;
    });
  }

  it('returns null off a video page', () => {
    expect(createBilibiliAdapter(player(), { location: loc('/') })).toBeNull();
  });

  it('lists tracks through view + dm/view with the part cid, then loads the https file', async () => {
    const fetch = apiFetch(
      [
        {
          lan: 'zh-CN',
          lan_doc: '中文（中国）',
          subtitle_url: '//aisubtitle.hdslb.com/bfs/a.json',
        },
        {
          lan: 'en-US',
          lan_doc: 'English(US)',
          subtitle_url: 'http://aisubtitle.hdslb.com/bfs/b.json',
        },
      ],
      { body: [{ from: 1, to: 2, content: 'hi' }] },
    );
    const adapter = createBilibiliAdapter(player(), {
      fetch,
      location: loc('/video/BV1GJ411x7h7/', '?p=2'),
    });
    expect(await adapter?.detect()).toEqual({
      lang: 'zh-CN',
      label: '中文（中国）',
      complete: true,
    });
    expect(await adapter?.loadTrack()).toEqual([{ start: 1, end: 2, text: 'hi' }]);
    const urls = fetch.mock.calls.map((c) => String(c[0]));
    expect(urls[0]).toContain('bvid=BV1GJ411x7h7');
    expect(urls[1]).toContain('aid=80433022&oid=2&type=1');
    expect(urls[2]).toBe('https://aisubtitle.hdslb.com/bfs/a.json');
    // Every request is anonymous.
    for (const call of fetch.mock.calls) expect(call[1]).toEqual({ credentials: 'omit' });
  });

  it('reports no track when the video has no subtitles', async () => {
    const adapter = createBilibiliAdapter(player(), {
      fetch: apiFetch([]),
      location: loc('/video/BV1GJ411x7h7/'),
    });
    expect(await adapter?.detect()).toBeNull();
  });

  it('falls back to the native layer when the list is empty but the player shows captions', async () => {
    player();
    showCaption('你好');
    const adapter = createBilibiliAdapter(document.getElementById('v') as HTMLVideoElement, {
      fetch: apiFetch([]),
      location: loc('/video/BV1GJ411x7h7/'),
    });
    expect(await adapter?.detect()).toEqual({ lang: null, complete: false });
  });

  it('falls back to the native layer when the API is unreachable', async () => {
    const fetch = vi.fn(async (_input: string | URL | Request) => {
      throw new Error('offline');
    });
    const adapter = createBilibiliAdapter(player(), {
      fetch,
      location: loc('/video/BV1GJ411x7h7/'),
    });
    expect(await adapter?.detect()).toEqual({ lang: null, complete: false });
    await expect(adapter?.loadTrack()).rejects.toThrow('offline');
  });

  it('reports the caption already on screen when observing starts, with no DOM change', async () => {
    const video = player();
    showCaption('暂停中的字幕');
    const adapter = createBilibiliAdapter(video, {
      fetch: apiFetch([]),
      location: loc('/video/BV1GJ411x7h7/'),
    });
    if (!adapter) throw new Error('no adapter');
    // Paused: the player will not touch its caption layer until playback resumes.
    const cues: string[] = [];
    const off = adapter.observeCues((shown) => cues.push(shown.map((c) => c.text).join(' ')));
    await vi.waitFor(() => expect(cues).toEqual(['暂停中的字幕']), { timeout: 2000 });
    off();
  });

  it('emits a cue once the native caption text settles, and hides/restores the layer', async () => {
    const video = player();
    const adapter = createBilibiliAdapter(video, {
      fetch: apiFetch([]),
      location: loc('/video/BV1GJ411x7h7/'),
    });
    if (!adapter) throw new Error('no adapter');
    const cues: string[] = [];
    const off = adapter.observeCues((shown) => cues.push(shown.map((c) => c.text).join(' ')));
    const wrap = captionLayer();
    showCaption('你好', 'hello');
    // Poll rather than sleep a fixed time: the 400 ms settle delay leaves too
    // little margin under a loaded test run.
    await vi.waitFor(() => expect(cues).toEqual(['你好']), { timeout: 3000 });
    wrap.replaceChildren();
    await vi.waitFor(() => expect(cues).toEqual(['你好', '']), { timeout: 3000 });
    off();

    adapter.suppressNative?.(true);
    expect(wrap.style.visibility).toBe('hidden');
    adapter.suppressNative?.(false);
    expect(wrap.style.visibility).toBe('');
  });
});
