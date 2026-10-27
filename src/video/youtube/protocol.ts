/**
 * Messages between the MAIN-world hook on youtube.com and the content script,
 * carried over window.postMessage. Both sides check `source` and the shapes
 * below before trusting anything (the page can post whatever it likes).
 */

export const HOOK_SOURCE = 'llmt-yt';
export const CONTENT_SOURCE = 'llmt-yt-req';

/** One caption track as the player reports it. */
export interface YtCaptionTrack {
  lang: string;
  /** 'asr' for auto-generated; absent for uploaded tracks. */
  kind?: string;
  name?: string;
}

/** What the hook knows about the current player. */
export interface YtPlayerState {
  videoId: string | null;
  tracks: YtCaptionTrack[];
  /** The last timedtext URL the player itself requested, with its `pot`. */
  timedtext: string | null;
}

export type HookMessage =
  | { source: typeof HOOK_SOURCE; type: 'timedtext'; url: string }
  | { source: typeof HOOK_SOURCE; type: 'state'; id: number; state: YtPlayerState };

export type ContentRequest = { source: typeof CONTENT_SOURCE; type: 'get-state'; id: number };

const TIMEDTEXT_ORIGIN = 'https://www.youtube.com/api/timedtext';

export function isTimedtextUrl(url: unknown): url is string {
  return typeof url === 'string' && url.startsWith(TIMEDTEXT_ORIGIN);
}

function isTrack(value: unknown): value is YtCaptionTrack {
  if (typeof value !== 'object' || value === null) return false;
  const t = value as Record<string, unknown>;
  return (
    typeof t.lang === 'string' &&
    (t.kind === undefined || typeof t.kind === 'string') &&
    (t.name === undefined || typeof t.name === 'string')
  );
}

export function parseHookMessage(data: unknown): HookMessage | null {
  if (typeof data !== 'object' || data === null) return null;
  const m = data as Record<string, unknown>;
  if (m.source !== HOOK_SOURCE) return null;
  if (m.type === 'timedtext' && isTimedtextUrl(m.url)) {
    return { source: HOOK_SOURCE, type: 'timedtext', url: m.url };
  }
  if (m.type === 'state' && typeof m.id === 'number' && typeof m.state === 'object' && m.state) {
    const s = m.state as Record<string, unknown>;
    const tracks = Array.isArray(s.tracks) ? s.tracks.filter(isTrack) : [];
    const timedtext = isTimedtextUrl(s.timedtext) ? s.timedtext : null;
    const videoId = typeof s.videoId === 'string' ? s.videoId : null;
    return { source: HOOK_SOURCE, type: 'state', id: m.id, state: { videoId, tracks, timedtext } };
  }
  return null;
}

export function parseContentRequest(data: unknown): ContentRequest | null {
  if (typeof data !== 'object' || data === null) return null;
  const m = data as Record<string, unknown>;
  if (m.source !== CONTENT_SOURCE || m.type !== 'get-state' || typeof m.id !== 'number') {
    return null;
  }
  return { source: CONTENT_SOURCE, type: 'get-state', id: m.id };
}
