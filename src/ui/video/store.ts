import { runRpc } from '@/messaging/port-client';
import type { VideoCueItem } from '@/messaging/protocol';
import { getSettings, updateSettings, watchSettings } from '@/storage';
import type { AppSettings, PageMode } from '@/storage/schema';
import { installHistoryPatch, LOCATION_EVENT } from '@/ui/page/store';
import {
  type AdapterFactory,
  findAdapter,
  type SiteAdapter,
  type SubtitleCue,
} from '@/video/adapter';
import { bilibiliAdapterFactory } from '@/video/adapters/bilibili';
import { trackAdapterFactory } from '@/video/adapters/track';
import { youtubeAdapterFactory } from '@/video/adapters/youtube';
import { sameLanguage } from '@/video/language';
import {
  createLiveTranslator,
  createWindowTranslator,
  type LiveTranslator,
  type TranslateCuesFn,
  type WindowTranslator,
} from '@/video/orchestrator';

export type VideoStatus =
  /** Not running. */
  | 'idle'
  /** Loading the track before the overlay goes up. */
  | 'detecting'
  /** Overlay up, translating ahead of the playhead. */
  | 'active'
  /** Overlay up, but the last batch failed; originals still show. */
  | 'error'
  /** Asked to start, but the page has no video with a usable track. */
  | 'unavailable';

export interface ShownCue {
  cue: SubtitleCue;
  translation?: string;
}

export interface VideoState {
  status: VideoStatus;
  mode: PageMode;
  /**
   * A video with a subtitle track in another language than the target is on the
   * page, so the toggle is shown. Independent of whether translation runs.
   */
  available: boolean;
  /** Cues under the playhead right now, with translations where available. */
  shown: ShownCue[];
  /** Where the video is on screen, so the toggle and overlay can sit on it. */
  rect: { left: number; top: number; width: number; height: number } | null;
  /** Message of the last failure, when status is 'error'. */
  error?: string;
}

/** Site adapters in priority order; the generic one matches everywhere and comes last. */
const FACTORIES: readonly AdapterFactory[] = [
  youtubeAdapterFactory,
  bilibiliAdapterFactory,
  trackAdapterFactory,
];
/** DOM churn is coalesced before the page is probed again for a video. */
const PROBE_DELAY_MS = 500;
/**
 * Players finish wiring up (caption button, player response) well after the
 * <video> element and its media events exist, so a probe that found nothing
 * is repeated a few times at growing intervals before giving up until the
 * next DOM or media change.
 */
const PROBE_RETRY_LADDER_MS = [1500, 4000, 10000];

let state: VideoState = {
  status: 'idle',
  mode: 'bilingual',
  available: false,
  shown: [],
  rect: null,
};
const listeners = new Set<() => void>();

let settings: AppSettings | null = null;
/**
 * What the last probe found, with the URL it looked at. The adapter is bound to
 * that URL (bilibili's to its episode), so it is only reused on the same one.
 */
let candidate: { href: string; adapter: SiteAdapter } | null = null;
let adapter: SiteAdapter | null = null;
let cues: SubtitleCue[] = [];
const translations = new Map<string, string>();
let windowTranslator: WindowTranslator | null = null;
let liveTranslator: LiveTranslator | null = null;
let liveShown: SubtitleCue[] = [];
let detach: (() => void)[] = [];
let watching = false;
let probeTimer: ReturnType<typeof setTimeout> | null = null;
/**
 * The URL the store last looked at (set when a probe begins and once a start()
 * has its adapter), so a media reload on another URL counts as a navigation.
 * It says nothing about which URL the candidate belongs to: a probe still
 * detecting has already moved it on.
 */
let probedHref = '';
/** The URL the current session was started on; empty while none runs. */
let sessionHref = '';
/** What a navigation does, once watch() has set it up; a no-op before that. */
let navigated: () => void = () => {};
/**
 * Bumped by every start() and stop(). A start() that finds the number changed
 * after an await was switched off (or replaced) meanwhile and must not touch
 * anything: the session it was building no longer exists.
 */
let session = 0;
/**
 * Bumped on every navigation. A probe that finds it changed after detect()
 * looked at the previous page (its adapter is bound to that video or episode)
 * and must neither offer the toggle nor start.
 */
let navigation = 0;
/** Aborted when the session ends, so an adapter drops work still pending for it. */
let sessionAbort: AbortController | null = null;
/**
 * Videos the page has reset (`emptied`) and not yet loaded again (`canplay` /
 * `playing`). bilibili resets the same <video> the moment another part is
 * clicked, and pushes the new URL only after the new media's metadata is in
 * (docs/issues/0010): until then the URL still names the old part.
 */
const resetting = new WeakSet<HTMLVideoElement>();
/**
 * Set while the session's video is reset under it. Requests wait on it, and a
 * start() waits before reading the track: whatever the media turns out to be
 * once it can play again (another part, or the same one reloaded) is decided
 * then, by the navigation check, against the URL of that moment.
 */
let hold: { video: HTMLVideoElement; settled: Promise<void>; release: () => void } | null = null;

function holdFor(video: HTMLVideoElement): Promise<void> {
  if (hold?.video !== video) {
    hold?.release();
    let release: () => void = () => {};
    const settled = new Promise<void>((resolve) => {
      release = resolve;
    });
    hold = { video, settled, release };
  }
  return hold.settled;
}

function releaseHold(): void {
  const held = hold;
  hold = null;
  held?.release();
}

const keyOf = (cue: SubtitleCue) => `${cue.start}:${cue.text}`;
const targetLang = () => settings?.general.targetLang ?? 'zh-CN';
const rememberedSites = () => settings?.siteRules.videoSubtitles ?? [];

function setState(patch: Partial<VideoState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getState(): VideoState {
  return state;
}

/** A session exists: detecting, loading its track, or running. */
const running = () => state.status !== 'idle' && state.status !== 'unavailable';

const translate: TranslateCuesFn = async (items, context, signal) => {
  // The player is swapping the media under the session: its cues may belong
  // to the part being left. Wait until the media can play again.
  while (hold) await hold.settled;
  signal.throwIfAborted();
  // Every request belongs to the URL its session started on. One moved on
  // without a signal yet (the site navigates from its own scripts): that is
  // the navigation, and nothing goes out for the page left behind.
  if (location.href !== sessionHref) {
    stop();
    navigated();
    throw new DOMException('The page moved to another video', 'AbortError');
  }
  const event = await runRpc(
    {
      kind: 'translate-video',
      feature: 'video',
      cues: items,
      context,
      vars: { targetLang: targetLang() },
    },
    65_000,
    signal,
  );
  if (event.type === 'video-result') {
    return new Map(event.cues.map((c: VideoCueItem) => [c.id, c.text]));
  }
  if (event.type === 'error') throw new Error(event.message);
  throw new Error('Unexpected background response');
};

function rectOf(video: HTMLVideoElement): VideoState['rect'] {
  const r = video.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

/** Recompute the overlay for the current playhead (and the rect for both overlay and toggle). */
function refresh(): void {
  const video = (adapter ?? candidate?.adapter)?.video;
  if (!video) return;
  if (!adapter) {
    setState({ rect: rectOf(video) });
    return;
  }
  // Players build their caption layer late; hiding is idempotent, so ask again.
  adapter.suppressNative?.(true);
  const time = video.currentTime;
  // While the media is swapped, its playhead says nothing about these cues.
  const active = hold
    ? []
    : windowTranslator
      ? cues.filter((c) => c.start <= time && time < c.end)
      : liveShown.filter((c) => c.start <= time && time < c.end);
  setState({
    rect: rectOf(video),
    shown: active.map((cue) => ({ cue, translation: translations.get(keyOf(cue)) })),
  });
}

function onError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  console.warn('[llm-translate] video subtitles:', message);
  setState({ status: 'error', error: message });
}

function listen<K extends keyof HTMLVideoElementEventMap>(
  video: HTMLVideoElement,
  type: K,
  handler: () => void,
): void {
  video.addEventListener(type, handler);
  detach.push(() => video.removeEventListener(type, handler));
}

/**
 * Look for a video with a subtitle track not already in the target language.
 * Runs on load and after DOM or URL changes; it reads attributes only and never
 * starts a translation on its own unless this site was switched on before.
 */
async function probe(): Promise<void> {
  if (adapter) return;
  const href = location.href;
  probedHref = href;
  const page = navigation;
  const found = findAdapter(FACTORIES, document, location);
  const info = found ? await found.detect() : null;
  if (page !== navigation) return;
  // Sites switch episodes from their own scripts, and the media event that
  // reports it can come after detect() has answered for the previous one.
  // The answer is about the old page and is dropped. Navigation cleanup is
  // due only for what still belongs to the old URL: a session started there,
  // or, with none running, a toggle no probe has confirmed for the new URL.
  // A session is measured against the URL of now, not the one this probe
  // looked at: one started on the new URL is left alone, one started on any
  // other (a part already left too) is not.
  if (location.href !== href) {
    const leftBehind = running()
      ? sessionHref !== '' && sessionHref !== location.href
      : candidate?.href !== location.href;
    if (leftBehind) navigated();
    return;
  }
  // A session took over while detect() ran (a shortcut started it): it has
  // checked the track itself, and the toggle it put up stays.
  if (adapter) return;
  const available = !!found && !!info && !sameLanguage(info.lang, targetLang());
  candidate = available && found ? { href, adapter: found } : null;
  setState({ available, rect: candidate ? rectOf(candidate.adapter.video) : null });
  if (available && rememberedSites().includes(location.hostname)) void start();
}

function scheduleProbe(): void {
  if (probeTimer) clearTimeout(probeTimer);
  probeTimer = setTimeout(() => {
    probeTimer = null;
    void probe();
  }, PROBE_DELAY_MS);
}

/**
 * Passive setup for the content script: load settings, probe for a video, keep
 * probing as the page changes, and keep the rect fresh while a video is known.
 */
export async function watch(): Promise<void> {
  if (watching) return;
  watching = true;
  settings = await getSettings();
  setState({ mode: settings.general.videoMode ?? 'bilingual' });
  watchSettings((next) => {
    const langChanged = next.general.targetLang !== targetLang();
    settings = next;
    setState({ mode: next.general.videoMode ?? 'bilingual' });
    // Translations held so far are in the old language, and the toggle may not
    // belong on this video any more: drop the session and let the probe decide
    // again (a remembered site starts again in the new language on its own).
    if (langChanged && running()) stop();
    if (langChanged) {
      // Until the probe has looked again the video may already be in the new
      // language: no toggle to click in the meantime.
      candidate = null;
      setState({ available: false });
    }
    if (!adapter) scheduleProbe();
  });

  installHistoryPatch();
  const onNavigate = () => {
    // A SPA moved to another video: whatever ran belongs to the old one, even a
    // start still detecting (it has no adapter yet but would attach to the old video).
    if (running()) stop();
    // So does what a probe found, and any probe still detecting: until the
    // next probe looks at the new page there is no video to offer or start.
    navigation += 1;
    candidate = null;
    setState({ available: false, rect: null });
    scheduleProbe();
  };
  navigated = onNavigate;
  window.addEventListener(LOCATION_EVENT, onNavigate);
  // The history patch above only sees pushState calls made from this world.
  // Sites navigate from their own scripts and keep the same <video> element,
  // so a media element loading a new source (capture phase: media events do
  // not bubble) is the reliable signal; YouTube also announces its own.
  const onMediaLoad = (event: Event) => {
    // Only media elements fire these; which one is all that matters here.
    const media = event.target as HTMLVideoElement | null;
    if (media && event.type === 'emptied') {
      resetting.add(media);
      if (adapter?.video === media) void holdFor(media);
    }
    if (location.href !== probedHref) onNavigate();
    else scheduleProbe();
    // Playable again: the navigation check above has had its say first, so
    // what the hold released is the same URL's media.
    if (media && (event.type === 'canplay' || event.type === 'playing')) {
      resetting.delete(media);
      if (hold?.video === media) releaseHold();
    }
  };
  for (const type of ['loadedmetadata', 'emptied', 'canplay', 'play', 'playing']) {
    document.addEventListener(type, onMediaLoad, true);
  }
  document.addEventListener('yt-navigate-finish', onNavigate);
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of Array.from(record.addedNodes)) {
        if (!(node instanceof Element)) continue;
        if (node.matches('video, track') || node.querySelector('video, track')) {
          scheduleProbe();
          return;
        }
      }
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  const onLayout = () => refresh();
  window.addEventListener('resize', onLayout);
  window.addEventListener('scroll', onLayout, true);
  document.addEventListener('fullscreenchange', () => {
    followFullscreen();
    refresh();
  });

  await probe();
  for (const delay of PROBE_RETRY_LADDER_MS) {
    setTimeout(() => {
      if (!adapter && !getState().available) void probe();
    }, delay);
  }
}

/**
 * Only descendants of the fullscreen element are painted while it is up, so the
 * UI host moves inside the player's container for the duration (a bare
 * <video> going fullscreen has no room for anything else; nothing to do then).
 */
function followFullscreen(): void {
  const host = document.querySelector('llm-translate-ui');
  if (!host) return;
  const fs = document.fullscreenElement;
  if (fs && !(fs instanceof HTMLVideoElement) && !fs.contains(host)) fs.appendChild(host);
  else if (!fs && host.parentElement !== document.body) document.body.appendChild(host);
}

/** Start on this page's main video. No-op while already running. */
export async function start(): Promise<void> {
  if (running()) return;
  const id = ++session;
  const live = () => id === session;
  sessionAbort = new AbortController();
  const { signal } = sessionAbort;
  setState({ status: 'detecting', error: undefined });
  settings ??= await getSettings();
  if (!live()) return;

  // The session belongs to this URL. A site that switches episodes from its
  // own scripts may report it (media event) only after we have looked, so
  // the URL is checked again after every wait up to the first request: a
  // change drops this start and lets the probe look at the new page.
  const href = location.href;
  sessionHref = href;
  const moved = () => {
    if (location.href === href) return false;
    stop();
    navigated();
    return true;
  };
  // A candidate is bound to the URL its probe ran on (bilibili's to its
  // episode); one found on another URL is no use here, even while a probe of
  // this URL is still detecting.
  const found =
    candidate?.href === href ? candidate.adapter : findAdapter(FACTORIES, document, location);
  const info = found ? await found.detect() : null;
  if (!live() || moved()) return;
  if (!found || !info) {
    cleanup();
    setState({ status: 'unavailable' });
    return;
  }
  if (sameLanguage(info.lang, targetLang())) {
    // Nothing to translate (the target changed since the toggle was shown, or
    // a shortcut asked): hide the toggle as the probe would.
    candidate = null;
    setState({ status: 'idle', available: false });
    return;
  }
  adapter = found;
  probedHref = href;
  // This start has checked the track itself, so the toggle belongs here even
  // when no probe has answered for this URL (started by shortcut meanwhile),
  // and on this player: the rect of another page's would leave it unplaced.
  setState({ available: true, rect: rectOf(found.video) });

  const video = adapter.video;
  adapter.suppressNative?.(true);
  listen(video, 'timeupdate', () => {
    windowTranslator?.tick(video.currentTime);
    refresh();
  });
  listen(video, 'seeking', () => {
    windowTranslator?.seek(video.currentTime);
    refresh();
  });

  const recover = () => {
    if (getState().status === 'error') setState({ status: 'active', error: undefined });
  };

  const startWindow = (track: SubtitleCue[]) => {
    cues = track;
    windowTranslator = createWindowTranslator({
      cues,
      translate,
      onTranslated: (index, text) => {
        translations.set(keyOf(cues[index]), text);
        recover();
        refresh();
      },
      onError,
    });
    windowTranslator.tick(video.currentTime);
  };

  // Started while the player swaps the media (a part was just clicked, and
  // its URL is not out yet): read no track until it can play again, by when
  // the navigation check has told the new part from a reload of this one.
  if (resetting.has(video)) {
    await holdFor(video);
    if (!live() || moved()) return;
  }

  let whole: SubtitleCue[] = [];
  if (info.complete) {
    try {
      whole = await adapter.loadTrack(signal);
    } catch (error) {
      if (!live()) return;
      // The track said it was complete but could not be read: fall through to
      // the cue-by-cue path rather than giving up.
      onError(error);
    }
    if (!live() || moved()) return;
  }

  if (whole.length > 0) {
    startWindow(whole);
  } else {
    const liveOne = createLiveTranslator({
      translate,
      // A cue shown again (seek back) already has its translation here.
      needsTranslation: (cue) => !translations.has(keyOf(cue)),
      onTranslated: (cue, text) => {
        translations.set(keyOf(cue), text);
        recover();
        refresh();
      },
      onError,
    });
    liveTranslator = liveOne;
    const stopObserving = adapter.observeCues((shown) => {
      liveShown = shown;
      // Clearing and cache hits count too: a cue still waiting that left the
      // screen must not be asked for once the request in flight returns.
      liveOne.show(shown);
      refresh();
    });
    detach.push(stopObserving);

    if (info.complete) {
      // The whole-track read failed, most likely a page-load race (the player
      // ignored our CC nudge). Retry a few times as playback goes on, driven by
      // timeupdate so it works whether or not the video was already playing,
      // and trade the cue-by-cue path for the window as soon as one succeeds.
      const current = adapter;
      const ladder = [2000, 8000, 20000];
      const failedAt = Date.now();
      let attempt = 0;
      let retrying = false;
      const retryWholeTrack = async () => {
        if (retrying || hold || attempt >= ladder.length) return;
        if (Date.now() - failedAt < ladder[attempt]) return;
        retrying = true;
        attempt += 1;
        try {
          const track = await current.loadTrack(signal);
          if (!live() || track.length === 0) return;
          video.removeEventListener('timeupdate', retryWholeTrack);
          stopObserving();
          liveOne.dispose();
          liveTranslator = null;
          liveShown = [];
          startWindow(track);
          recover();
          refresh();
        } catch (error) {
          console.warn('[llm-translate] video subtitles: whole-track retry failed:', error);
        } finally {
          retrying = false;
        }
      };
      video.addEventListener('timeupdate', retryWholeTrack);
      detach.push(() => video.removeEventListener('timeupdate', retryWholeTrack));
    }
  }

  // Read through getState(): the early-return guard above narrowed `state` for
  // TypeScript, but setState has reassigned it since.
  if (getState().status === 'detecting') setState({ status: 'active' });
  refresh();
}

function cleanup(): void {
  windowTranslator?.dispose();
  liveTranslator?.dispose();
  windowTranslator = null;
  liveTranslator = null;
  for (const off of detach) off();
  detach = [];
  // Cancel what the adapter still has scheduled for this session (YouTube's
  // CC nudges) before the native captions are put back, or a late click
  // would switch them on again afterwards.
  sessionAbort?.abort();
  sessionAbort = null;
  // What waited on the media wakes to find its session gone.
  releaseHold();
  adapter?.suppressNative?.(false);
  adapter = null;
  sessionHref = '';
  cues = [];
  liveShown = [];
  translations.clear();
}

export function stop(): void {
  session += 1;
  cleanup();
  setState({ status: 'idle', shown: [], error: undefined });
}

/**
 * The toggle: remember the choice for this domain, then start or stop. The
 * remembered list is what makes the next video on the same site start on its own.
 */
export async function setEnabled(on: boolean): Promise<void> {
  // Off takes effect before the save: a track that loads while it is pending
  // must find its session already gone.
  if (!on) stop();
  settings ??= await getSettings();
  const host = location.hostname;
  const current = rememberedSites();
  const has = current.includes(host);
  const next = on ? (has ? current : [...current, host]) : current.filter((h) => h !== host);
  if (next !== current) {
    settings = { ...settings, siteRules: { ...settings.siteRules, videoSubtitles: next } };
    await updateSettings({ siteRules: settings.siteRules });
  }
  if (on) await start();
}

/** Bilingual or translation-only for the overlay; its own setting, not the page's. */
export async function setVideoMode(mode: PageMode): Promise<void> {
  settings ??= await getSettings();
  setState({ mode });
  settings = { ...settings, general: { ...settings.general, videoMode: mode } };
  await updateSettings({ general: settings.general });
}

export function toggle(): void {
  void setEnabled(!running());
}
