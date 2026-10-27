import {
  CONTENT_SOURCE,
  HOOK_SOURCE,
  type HookMessage,
  isTimedtextUrl,
  parseContentRequest,
  type YtCaptionTrack,
  type YtPlayerState,
} from '@/video/youtube/protocol';

/**
 * Runs in the page's MAIN world on youtube.com (injected by the content script,
 * see ADR-0008 and plan §14 V6). It does two things the isolated world cannot:
 * read the player's caption track list, and see the `pot`-signed timedtext URL
 * the player requests. Without that token the captions endpoint answers 200
 * with an empty body. The URL is reported to the content script, which
 * re-fetches it for every track it needs.
 */
export default defineUnlistedScript(() => {
  const FLAG = '__llmtYoutubeHook';
  const w = window as unknown as Record<string, unknown>;
  if (w[FLAG]) return;
  w[FLAG] = true;

  let lastTimedtext: string | null = null;

  function post(message: HookMessage): void {
    window.postMessage(message, location.origin);
  }

  function seen(url: unknown): void {
    if (!isTimedtextUrl(url)) return;
    lastTimedtext = url;
    post({ source: HOOK_SOURCE, type: 'timedtext', url });
  }

  const originalFetch = window.fetch;
  window.fetch = function hookedFetch(input, init) {
    seen(typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url);
    return originalFetch.call(this, input, init);
  };
  const originalOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function hookedOpen(
    this: XMLHttpRequest,
    ...args: Parameters<XMLHttpRequest['open']>
  ) {
    seen(String(args[1]));
    return originalOpen.apply(this, args);
  } as XMLHttpRequest['open'];

  interface PlayerResponse {
    videoDetails?: { videoId?: string };
    captions?: {
      playerCaptionsTracklistRenderer?: {
        captionTracks?: Array<{
          languageCode?: string;
          kind?: string;
          name?: { simpleText?: string; runs?: Array<{ text?: string }> };
        }>;
      };
    };
  }

  function playerResponse(): PlayerResponse | null {
    const player = document.getElementById('movie_player') as
      | (HTMLElement & { getPlayerResponse?: () => PlayerResponse })
      | null;
    try {
      const live = player?.getPlayerResponse?.();
      if (live) return live;
    } catch {
      // fall through to the initial response
    }
    const initial = (window as unknown as { ytInitialPlayerResponse?: PlayerResponse })
      .ytInitialPlayerResponse;
    return initial ?? null;
  }

  function state(): YtPlayerState {
    const pr = playerResponse();
    const raw = pr?.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [];
    const tracks: YtCaptionTrack[] = [];
    for (const t of raw) {
      if (typeof t.languageCode !== 'string') continue;
      const track: YtCaptionTrack = { lang: t.languageCode };
      if (typeof t.kind === 'string') track.kind = t.kind;
      const name = t.name?.simpleText ?? t.name?.runs?.map((r) => r.text ?? '').join('');
      if (name) track.name = name;
      tracks.push(track);
    }
    return { videoId: pr?.videoDetails?.videoId ?? null, tracks, timedtext: lastTimedtext };
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const req = parseContentRequest(event.data);
    if (!req || req.source !== CONTENT_SOURCE) return;
    post({ source: HOOK_SOURCE, type: 'state', id: req.id, state: state() });
  });
});
