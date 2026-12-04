import type { AdapterFactory, CueListener, SiteAdapter, SubtitleCue, TrackInfo } from '../adapter';

/** Caption DOM text must hold still this long before it counts as a cue (degraded path). */
const CAPTION_SETTLE_MS = 400;
/** Degraded-path cues have no end time; show each for this long at most. */
const LIVE_CUE_SECONDS = 6;

const VIEW_API = 'https://api.bilibili.com/x/web-interface/view';
/**
 * The anonymous subtitle channel. The player's own `x/player/wbi/v2` hides
 * subtitles from logged-out users (`need_login_subtitle`), but this one lists
 * them for anyone, with no cookie and no WBI signature (plan §14, verified
 * 2026-10-27).
 */
const DM_VIEW_API = 'https://api.bilibili.com/x/v2/dm/view';

export interface BiliSubtitleTrack {
  /** bilibili's own tag: 'zh-CN', 'en-US', or 'ai-zh' for auto-generated. */
  lan: string;
  lan_doc?: string;
  subtitle_url: string;
}

export interface BiliDeps {
  fetch?: typeof fetch;
  location?: Pick<Location, 'pathname' | 'search'>;
}

/** `/video/BV…` plus the `p` query for multi-part uploads. */
export function parseVideoLocation(
  location: Pick<Location, 'pathname' | 'search'>,
): { bvid: string; page: number } | null {
  const bvid = location.pathname.match(/\/video\/(BV[0-9A-Za-z]{10})/)?.[1];
  if (!bvid) return null;
  const p = Number(new URLSearchParams(location.search).get('p') ?? '1');
  return { bvid, page: Number.isInteger(p) && p > 0 ? p : 1 };
}

/**
 * The spoken-language track. An auto-generated track (`ai-xx`) names the
 * language that was spoken; an uploaded track in that language beats it on
 * quality. Without one there is nothing to go on, so the first listed track is
 * taken as the uploader's original.
 */
export function pickOriginalTrack(tracks: BiliSubtitleTrack[]): BiliSubtitleTrack | null {
  if (tracks.length === 0) return null;
  const ai = tracks.find((t) => t.lan.startsWith('ai-'));
  if (!ai) return tracks[0];
  const spoken = ai.lan.slice(3);
  return tracks.find((t) => !t.lan.startsWith('ai-') && t.lan.split('-')[0] === spoken) ?? ai;
}

/** 'ai-zh' → 'zh'; everything else is already a language tag. */
export function trackLanguage(track: BiliSubtitleTrack): string {
  return track.lan.startsWith('ai-') ? track.lan.slice(3) : track.lan;
}

/**
 * `subtitle_url` comes back protocol-relative or as plain `http://`, which the
 * https page refuses as mixed content; the CDN serves https just fine.
 */
export function subtitleFileUrl(raw: string): string {
  if (raw.startsWith('//')) return `https:${raw}`;
  return raw.replace(/^http:\/\//, 'https://');
}

/** The subtitle file: `{ body: [{ from, to, content }] }`, times in seconds. */
export function parseSubtitleFile(source: string): SubtitleCue[] {
  let parsed: { body?: Array<{ from?: number; to?: number; content?: string }> };
  try {
    parsed = JSON.parse(source) as typeof parsed;
  } catch {
    return [];
  }
  const body = Array.isArray(parsed.body) ? parsed.body : [];
  const cues: SubtitleCue[] = [];
  for (const item of body) {
    if (typeof item.from !== 'number' || typeof item.to !== 'number') continue;
    const text = (item.content ?? '').replace(/\s+/g, ' ').trim();
    if (!text || item.to < item.from) continue;
    cues.push({ start: item.from, end: item.to, text });
  }
  cues.sort((a, b) => a.start - b.start);
  return cues;
}

function subtitleWrap(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.bpx-player-subtitle-wrap');
}

function nativeCaptionText(): string {
  const major = document.querySelector('.bili-subtitle-x-subtitle-panel-major-group');
  return (major?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

export function createBilibiliAdapter(
  video: HTMLVideoElement,
  deps: BiliDeps = {},
): SiteAdapter | null {
  const loc = deps.location ?? location;
  const where = parseVideoLocation(loc);
  if (!where) return null;
  const doFetch = deps.fetch ?? globalThis.fetch.bind(globalThis);

  let tracks: BiliSubtitleTrack[] | null = null;
  let chosen: BiliSubtitleTrack | null = null;
  let hiddenNative = false;

  async function getJson<T>(url: string): Promise<T> {
    const res = await doFetch(url, { credentials: 'omit' });
    if (!res.ok) throw new Error(`bilibili api ${res.status}`);
    return (await res.json()) as T;
  }

  async function listTracks(): Promise<BiliSubtitleTrack[]> {
    if (tracks) return tracks;
    const view = await getJson<{
      code: number;
      data?: { aid?: number; cid?: number; pages?: Array<{ cid?: number }> };
    }>(`${VIEW_API}?bvid=${encodeURIComponent(where?.bvid ?? '')}`);
    if (view.code !== 0 || !view.data?.aid) throw new Error(`bilibili view api code ${view.code}`);
    const cid = view.data.pages?.[(where?.page ?? 1) - 1]?.cid ?? view.data.cid;
    if (!cid) throw new Error('bilibili video has no cid');
    const dm = await getJson<{
      code: number;
      data?: { subtitle?: { subtitles?: unknown[] } };
    }>(`${DM_VIEW_API}?aid=${view.data.aid}&oid=${cid}&type=1`);
    if (dm.code !== 0) throw new Error(`bilibili dm api code ${dm.code}`);
    const raw = dm.data?.subtitle?.subtitles ?? [];
    tracks = raw.filter(
      (t): t is BiliSubtitleTrack =>
        typeof t === 'object' &&
        t !== null &&
        typeof (t as BiliSubtitleTrack).lan === 'string' &&
        typeof (t as BiliSubtitleTrack).subtitle_url === 'string',
    );
    return tracks;
  }

  return {
    id: 'bilibili',
    video,
    async detect(): Promise<TrackInfo | null> {
      try {
        chosen = pickOriginalTrack(await listTracks());
      } catch {
        // API unreachable: the native layer may still carry captions the
        // degraded path can read; the language is unknown then.
        return subtitleWrap() ? { lang: null, complete: false } : null;
      }
      // An empty anonymous list does not prove the player has no captions (a
      // logged-in viewer may see some); if one is on screen, read it off the DOM.
      if (!chosen) return nativeCaptionText() ? { lang: null, complete: false } : null;
      const info: TrackInfo = { lang: trackLanguage(chosen), complete: true };
      if (chosen.lan_doc) info.label = chosen.lan_doc;
      return info;
    },
    async loadTrack(): Promise<SubtitleCue[]> {
      chosen ??= pickOriginalTrack(await listTracks());
      if (!chosen) throw new Error('no subtitle track');
      const res = await doFetch(subtitleFileUrl(chosen.subtitle_url), { credentials: 'omit' });
      if (!res.ok) throw new Error(`subtitle fetch failed: ${res.status}`);
      const cues = parseSubtitleFile(await res.text());
      if (cues.length === 0) throw new Error('subtitle file had no cues');
      return cues;
    },
    observeCues(listener: CueListener): () => void {
      let lastEmitted = '';
      let timer: ReturnType<typeof setTimeout> | null = null;
      const settle = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          const text = nativeCaptionText();
          if (text === lastEmitted) return;
          lastEmitted = text;
          const start = video.currentTime;
          // Empty text: the player cleared its caption area (see CueListener).
          listener(text ? [{ start, end: start + LIVE_CUE_SECONDS, text }] : []);
        }, CAPTION_SETTLE_MS);
      };
      const observer = new MutationObserver(settle);
      const root = subtitleWrap() ?? document.body;
      observer.observe(root, { childList: true, subtree: true, characterData: true });
      // A caption already up (say, switched on while paused) changes nothing
      // in the DOM until playback resumes: read it once now.
      settle();
      return () => {
        observer.disconnect();
        if (timer) clearTimeout(timer);
      };
    },
    suppressNative(on: boolean): void {
      const wrap = subtitleWrap();
      if (on) {
        if (wrap) {
          wrap.style.visibility = 'hidden';
          hiddenNative = true;
        }
        return;
      }
      if (hiddenNative && wrap) wrap.style.visibility = '';
      hiddenNative = false;
    },
  };
}

export const bilibiliAdapterFactory: AdapterFactory = {
  id: 'bilibili',
  matches: (location) => /(^|\.)bilibili\.com$/.test(location.hostname),
  create: (video) => createBilibiliAdapter(video),
};
