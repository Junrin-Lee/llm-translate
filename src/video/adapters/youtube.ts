import type { AdapterFactory, CueListener, SiteAdapter, SubtitleCue, TrackInfo } from '../adapter';
import { createHookBridge, type HookBridge } from '../youtube/bridge';
import { parseJson3 } from '../youtube/json3';
import type { YtCaptionTrack, YtPlayerState } from '../youtube/protocol';

/** How long to wait for the player to request its captions after CC is switched on. */
const CAPTURE_TIMEOUT_MS = 8000;
/** If the first CC toggle brought nothing, toggle again after this long. */
const CAPTURE_RETRY_MS = 2500;
/** Right after a page load the player ignores clicks for a moment; wait for media first. */
const PLAYER_READY_TIMEOUT_MS = 4000;
/** Caption DOM text must hold still this long before it counts as a cue (degraded path). */
const CAPTION_SETTLE_MS = 400;
/** Degraded-path cues have no end time; show each for this long at most. */
const LIVE_CUE_SECONDS = 6;
/** Statuses that say the signed URL itself was turned down, not that the server failed. */
const SIGNATURE_REJECTED = new Set([401, 403]);
/**
 * YouTube's own player markup. These names are the site's, not ours: unit
 * tests may mock them, and only the manual smoke checks them against the real
 * player (ADR-0008).
 */
const YT_PLAYER_SELECTORS = {
  player: '#movie_player',
  ccButton: '#movie_player .ytp-subtitles-button',
  captionWindow: '#movie_player .ytp-caption-window-container',
  captionSegment: '#movie_player .ytp-caption-segment',
} as const;

export interface YoutubeDeps {
  bridge?: HookBridge;
  fetch?: typeof fetch;
  captureTimeoutMs?: number;
}

/**
 * The spoken-language track: an auto-generated track names the language that
 * was spoken, and an uploaded track in that language beats it on quality. With
 * no auto-generated track, the first listed track is the uploader's original.
 */
export function pickOriginalTrack(tracks: YtCaptionTrack[]): YtCaptionTrack | null {
  if (tracks.length === 0) return null;
  const asr = tracks.find((t) => t.kind === 'asr');
  if (!asr) return tracks[0];
  // Uploaded tracks carry a region ('en-US') where the auto track does not ('en').
  const primary = (lang: string) => lang.split('-')[0];
  return tracks.find((t) => !t.kind && primary(t.lang) === primary(asr.lang)) ?? asr;
}

/**
 * Turn the player's own signed timedtext URL into one for `track`. Everything
 * else on the URL (signature, `pot`, client fields) must stay: the token is
 * bound to them and the endpoint answers an empty 200 without any of them.
 */
export function trackUrl(signed: string, track: YtCaptionTrack): string {
  const url = new URL(signed);
  url.searchParams.set('lang', track.lang);
  if (track.kind) url.searchParams.set('kind', track.kind);
  else url.searchParams.delete('kind');
  url.searchParams.delete('tlang');
  url.searchParams.set('fmt', 'json3');
  return url.toString();
}

function ccButton(): HTMLElement | null {
  return document.querySelector<HTMLElement>(YT_PLAYER_SELECTORS.ccButton);
}

function ccIsOn(): boolean {
  return ccButton()?.getAttribute('aria-pressed') === 'true';
}

function captionContainer(): HTMLElement | null {
  return document.querySelector<HTMLElement>(YT_PLAYER_SELECTORS.captionWindow);
}

function captionText(): string {
  const segments = document.querySelectorAll(YT_PLAYER_SELECTORS.captionSegment);
  return Array.from(segments)
    .map((s) => s.textContent ?? '')
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The page needs one hook and one message channel, however many adapters probing creates. */
let sharedBridge: HookBridge | null = null;

export function createYoutubeAdapter(
  video: HTMLVideoElement,
  deps: YoutubeDeps = {},
): SiteAdapter | null {
  if (!document.querySelector(YT_PLAYER_SELECTORS.player)) return null;
  sharedBridge ??= createHookBridge();
  const bridge = deps.bridge ?? sharedBridge;
  const doFetch = deps.fetch ?? globalThis.fetch.bind(globalThis);
  const captureTimeoutMs = deps.captureTimeoutMs ?? CAPTURE_TIMEOUT_MS;

  let chosen: YtCaptionTrack | null = null;
  let ccWasOn: boolean | null = null;
  let hiddenNative = false;
  /** A signed URL the endpoint already refused; the hook keeps reporting it until the player asks again. */
  let refused: string | null = null;

  /** Switch CC on if it is off, remembering the user's state for stop(). */
  function ensureCcOn(): void {
    if (ccWasOn === null) ccWasOn = ccIsOn();
    if (!ccIsOn()) ccButton()?.click();
  }

  /**
   * The player only requests the track when CC goes on; if it was already on
   * when the hook arrived, that request happened before we could see it, so
   * toggle it off and on again.
   */
  /** Toggle CC so the player (re)requests its track: off-then-on when it is already on. */
  function nudgeCc(signal?: AbortSignal): void {
    const button = ccButton();
    if (!button) return;
    if (ccIsOn()) {
      button.click();
      // A load given up in between must not switch CC back on behind the
      // caller, which has already restored the user's own state.
      setTimeout(() => {
        if (!signal?.aborted) button.click();
      }, 300);
    } else {
      button.click();
    }
  }

  /** Resolve once the media has metadata (the player answers clicks by then), or give up waiting. */
  function waitForPlayerReady(): Promise<void> {
    if (video.readyState >= 1) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        video.removeEventListener('loadedmetadata', done);
        resolve();
      };
      const timer = setTimeout(done, PLAYER_READY_TIMEOUT_MS);
      video.addEventListener('loadedmetadata', done);
    });
  }

  /** The cached URL is only worth reusing for this video, before `expire`, and if not refused. */
  function reusable(url: string | null, videoId: string | null): url is string {
    if (!url || url === refused) return false;
    const params = new URL(url).searchParams;
    if (params.get('v') !== videoId) return false;
    const expire = Number(params.get('expire'));
    return !(expire > 0 && expire * 1000 <= Date.now());
  }

  async function waitForSignedUrl(state: YtPlayerState, signal?: AbortSignal): Promise<string> {
    const current = state.timedtext;
    if (reusable(current, state.videoId)) return current;
    await waitForPlayerReady();
    if (signal?.aborted) throw new Error('caption capture cancelled');
    return new Promise((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        clearTimeout(retry);
        off();
        signal?.removeEventListener('abort', cancel);
      };
      const cancel = () => {
        finish();
        reject(new Error('caption capture cancelled'));
      };
      const timer = setTimeout(() => {
        finish();
        reject(new Error('YouTube did not request its captions in time'));
      }, captureTimeoutMs);
      const off = bridge.onTimedtext((url) => {
        // Toggling CC can replay the URL just refused (or one for another
        // video, or past `expire`) before the new one; keep waiting for that.
        if (!reusable(url, state.videoId)) return;
        finish();
        resolve(url);
      });
      if (ccWasOn === null) ccWasOn = ccIsOn();
      nudgeCc(signal);
      // A click that landed before the player was listening is silently lost;
      // one more nudge covers the page-load race.
      const retry = setTimeout(() => nudgeCc(signal), CAPTURE_RETRY_MS);
      signal?.addEventListener('abort', cancel, { once: true });
    });
  }

  return {
    id: 'youtube',
    video,
    async detect(): Promise<TrackInfo | null> {
      const state = await bridge.getState();
      if (state) {
        // Right after a SPA navigation the player can still answer for the
        // previous video; say nothing until it has caught up (the store
        // probes again when the media loads).
        const wanted = new URLSearchParams(location.search).get('v');
        if (wanted && state.videoId && state.videoId !== wanted) return null;
        chosen = pickOriginalTrack(state.tracks);
        if (!chosen) return null;
        const info: TrackInfo = { lang: chosen.lang, complete: true };
        if (chosen.name) info.label = chosen.name;
        return info;
      }
      // Hook unavailable: the CC button still tells us captions exist, and the
      // degraded path can read them off the player; the language is unknown.
      const button = ccButton();
      if (!button || getComputedStyle(button).display === 'none') return null;
      return { lang: null, complete: false };
    },
    async loadTrack(signal?: AbortSignal): Promise<SubtitleCue[]> {
      const state = await bridge.getState();
      if (!state) throw new Error('YouTube hook unavailable');
      chosen ??= pickOriginalTrack(state.tracks);
      if (!chosen) throw new Error('no caption track');
      const signed = await waitForSignedUrl(state, signal);
      const res = await doFetch(trackUrl(signed, chosen), { signal });
      if (!res.ok) {
        // Only a rejected signature makes the URL worthless; a server hiccup
        // (5xx, 429) is retried with the same URL, which the player may never resend.
        if (SIGNATURE_REJECTED.has(res.status)) refused = signed;
        throw new Error(`captions fetch failed: ${res.status}`);
      }
      const body = await res.text();
      if (!body) {
        // The token behind this URL is spent; the next attempt captures a new one.
        refused = signed;
        throw new Error('captions came back empty (token rejected)');
      }
      const cues = parseJson3(body);
      if (cues.length === 0) throw new Error('captions had no cues');
      return cues;
    },
    observeCues(listener: CueListener): () => void {
      ensureCcOn();
      let lastEmitted = '';
      let timer: ReturnType<typeof setTimeout> | null = null;
      const observer = new MutationObserver(() => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          const text = captionText();
          if (text === lastEmitted) return;
          lastEmitted = text;
          const start = video.currentTime;
          // Empty text: the player cleared its caption area (see CueListener).
          listener(text ? [{ start, end: start + LIVE_CUE_SECONDS, text }] : []);
        }, CAPTION_SETTLE_MS);
      });
      const root = document.querySelector(YT_PLAYER_SELECTORS.player) ?? document.body;
      observer.observe(root, { childList: true, subtree: true, characterData: true });
      return () => {
        observer.disconnect();
        if (timer) clearTimeout(timer);
      };
    },
    suppressNative(on: boolean): void {
      const container = captionContainer();
      if (on) {
        // The caption layer is built after the player; callers ask again on
        // every refresh, so a missing container now is not a problem.
        if (container && container.style.visibility !== 'hidden') {
          container.style.visibility = 'hidden';
          hiddenNative = true;
        }
        return;
      }
      if (hiddenNative && container) container.style.visibility = '';
      hiddenNative = false;
      // Put CC back the way the user had it.
      if (ccWasOn !== null && ccIsOn() !== ccWasOn) ccButton()?.click();
      ccWasOn = null;
    },
  };
}

export const youtubeAdapterFactory: AdapterFactory = {
  id: 'youtube',
  matches: (location) => /(^|\.)youtube\.com$/.test(location.hostname),
  create: (video) => createYoutubeAdapter(video),
};
