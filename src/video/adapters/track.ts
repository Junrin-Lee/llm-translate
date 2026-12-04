import type { AdapterFactory, CueListener, SiteAdapter, SubtitleCue, TrackInfo } from '../adapter';
import { parseWebVtt } from '../webvtt';

/** How long to wait for the browser to load a `<track>` before fetching it ourselves. */
const TRACK_LOAD_TIMEOUT_MS = 3000;

const SUBTITLE_KINDS = new Set(['subtitles', 'captions']);

interface TrackDeps {
  /** Injectable for tests; the content script's fetch runs with the page's origin. */
  fetch?: typeof fetch;
  loadTimeoutMs?: number;
}

/**
 * Choose the `<track>` to translate: the one the page marked `default`, else the
 * one already showing, else the first subtitle/caption track.
 */
export function pickTrackElement(video: HTMLVideoElement): HTMLTrackElement | null {
  const tracks = Array.from(video.querySelectorAll('track')).filter((t) =>
    SUBTITLE_KINDS.has(t.kind || 'subtitles'),
  );
  if (tracks.length === 0) return null;
  return (
    tracks.find((t) => t.hasAttribute('default')) ??
    tracks.find((t) => t.track?.mode === 'showing') ??
    tracks[0]
  );
}

function cueFromVtt(cue: TextTrackCue): SubtitleCue | null {
  const text = (cue as VTTCue).text;
  if (typeof text !== 'string') return null;
  const plain = text
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return null;
  return { start: cue.startTime, end: cue.endTime, text: plain };
}

/**
 * Generic adapter for pages that ship subtitles as `<video><track>`. The
 * browser is asked to load the track first (it already handles `crossorigin`
 * the way the page author intended); if that yields nothing in time, the file
 * is fetched and parsed as WebVTT from the page's origin.
 */
export function createTrackAdapter(
  video: HTMLVideoElement,
  deps: TrackDeps = {},
): SiteAdapter | null {
  const picked = pickTrackElement(video);
  if (!picked) return null;
  // Re-bound as a non-null const so the closures below keep the narrowing.
  const element: HTMLTrackElement = picked;
  const textTrack = element.track;
  const doFetch = deps.fetch ?? globalThis.fetch.bind(globalThis);
  const loadTimeoutMs = deps.loadTimeoutMs ?? TRACK_LOAD_TIMEOUT_MS;

  /** Browsers only load a track whose mode is not `disabled`; `hidden` loads it silently. */
  function ensureLoading(): void {
    if (textTrack && textTrack.mode === 'disabled') textTrack.mode = 'hidden';
  }

  let modeBeforeSuppress: TextTrackMode | null = null;
  function suppressNative(on: boolean): void {
    if (!textTrack) return;
    if (on) {
      if (modeBeforeSuppress === null) modeBeforeSuppress = textTrack.mode;
      // 'hidden' keeps cues loading and cuechange firing; only the drawing stops.
      textTrack.mode = 'hidden';
    } else if (modeBeforeSuppress !== null) {
      textTrack.mode = modeBeforeSuppress;
      modeBeforeSuppress = null;
    }
  }

  function cuesFromTextTrack(): SubtitleCue[] {
    const list = textTrack?.cues;
    if (!list || list.length === 0) return [];
    const cues: SubtitleCue[] = [];
    for (let i = 0; i < list.length; i += 1) {
      const cue = cueFromVtt(list[i]);
      if (cue) cues.push(cue);
    }
    return cues;
  }

  function waitForBrowserLoad(): Promise<SubtitleCue[]> {
    const ready = cuesFromTextTrack();
    if (ready.length > 0) return Promise.resolve(ready);
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        element.removeEventListener('load', done);
        element.removeEventListener('error', done);
        resolve(cuesFromTextTrack());
      };
      const timer = setTimeout(done, loadTimeoutMs);
      element.addEventListener('load', done);
      element.addEventListener('error', done);
      ensureLoading();
    });
  }

  return {
    id: 'track',
    video,
    async detect(): Promise<TrackInfo | null> {
      const lang = element.srclang || textTrack?.language || null;
      const info: TrackInfo = { lang: lang || null, complete: !!element.src };
      if (element.label) info.label = element.label;
      return info;
    },
    async loadTrack(): Promise<SubtitleCue[]> {
      const fromBrowser = await waitForBrowserLoad();
      if (fromBrowser.length > 0) return fromBrowser;
      if (!element.src) throw new Error('track has no src');
      const res = await doFetch(element.src);
      if (!res.ok) throw new Error(`track fetch failed: ${res.status}`);
      return parseWebVtt(await res.text());
    },
    observeCues(listener: CueListener): () => void {
      if (!textTrack) return () => {};
      ensureLoading();
      // Only cues still active since the last change are skipped: one that went
      // away and comes back (a seek back) is reported again.
      let showing = new Set<string>();
      const onChange = () => {
        const active = textTrack.activeCues;
        if (!active) return;
        if (active.length === 0) {
          showing = new Set();
          // Nothing showing any more (see CueListener).
          const now = video.currentTime;
          listener({ start: now, end: now, text: '' });
          return;
        }
        const current = new Set<string>();
        for (let i = 0; i < active.length; i += 1) {
          const cue = cueFromVtt(active[i]);
          if (!cue) continue;
          const key = `${cue.start}:${cue.text}`;
          current.add(key);
          if (!showing.has(key)) listener(cue);
        }
        showing = current;
      };
      textTrack.addEventListener('cuechange', onChange);
      return () => textTrack.removeEventListener('cuechange', onChange);
    },
    suppressNative,
  };
}

export const trackAdapterFactory: AdapterFactory = {
  id: 'track',
  matches: () => true,
  create: (video) => createTrackAdapter(video),
};
