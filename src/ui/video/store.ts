import { runRpc } from '@/messaging/port-client';
import type { VideoCueItem } from '@/messaging/protocol';
import { getSettings, watchSettings } from '@/storage';
import type { PageMode } from '@/storage/schema';
import {
  type AdapterFactory,
  findAdapter,
  type SiteAdapter,
  type SubtitleCue,
} from '@/video/adapter';
import { trackAdapterFactory } from '@/video/adapters/track';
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
  /** Looking for a video and a track. */
  | 'detecting'
  /** Overlay up, translating ahead of the playhead. */
  | 'active'
  /** Overlay up, but the last batch failed; originals still show. */
  | 'error'
  /** The page has no video with a usable track. */
  | 'unavailable';

export interface ShownCue {
  cue: SubtitleCue;
  translation?: string;
}

export interface VideoState {
  status: VideoStatus;
  mode: PageMode;
  /** Cues under the playhead right now, with translations where available. */
  shown: ShownCue[];
  /** Where the video is on screen, so the overlay can sit on it. */
  rect: { left: number; top: number; width: number; height: number } | null;
  /** Message of the last failure, when status is 'error'. */
  error?: string;
}

/** Site adapters in priority order; the generic one matches everywhere and comes last. */
const FACTORIES: readonly AdapterFactory[] = [trackAdapterFactory];

let state: VideoState = { status: 'idle', mode: 'bilingual', shown: [], rect: null };
const listeners = new Set<() => void>();

let adapter: SiteAdapter | null = null;
let cues: SubtitleCue[] = [];
const translations = new Map<string, string>();
let windowTranslator: WindowTranslator | null = null;
let liveTranslator: LiveTranslator | null = null;
let liveShown: SubtitleCue[] = [];
let detach: (() => void)[] = [];
let targetLang = 'zh-CN';
let unwatchSettings: (() => void) | null = null;

const keyOf = (cue: SubtitleCue) => `${cue.start}:${cue.text}`;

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

const translate: TranslateCuesFn = async (items, context, signal) => {
  const event = await runRpc(
    { kind: 'translate-video', feature: 'video', cues: items, context, vars: { targetLang } },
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

/** Recompute what the overlay shows for the current playhead. */
function refresh(): void {
  if (!adapter) return;
  const time = adapter.video.currentTime;
  const active = windowTranslator
    ? cues.filter((c) => c.start <= time && time < c.end)
    : liveShown.filter((c) => c.start <= time && time < c.end);
  setState({
    rect: rectOf(adapter.video),
    shown: active.map((cue) => ({ cue, translation: translations.get(keyOf(cue)) })),
  });
}

function onError(error: unknown): void {
  setState({ status: 'error', error: error instanceof Error ? error.message : String(error) });
}

function listen<K extends keyof HTMLVideoElementEventMap>(
  video: HTMLVideoElement,
  type: K,
  handler: () => void,
): void {
  video.addEventListener(type, handler);
  detach.push(() => video.removeEventListener(type, handler));
}

/** Start on this page's main video. No-op while already running. */
export async function start(): Promise<void> {
  if (state.status !== 'idle' && state.status !== 'unavailable') return;
  setState({ status: 'detecting', error: undefined });

  const settings = await getSettings();
  targetLang = settings.general.targetLang;
  setState({ mode: settings.general.pageMode });
  unwatchSettings = watchSettings((next) => {
    targetLang = next.general.targetLang;
    setState({ mode: next.general.pageMode });
  });

  adapter = findAdapter(FACTORIES, document, location);
  const info = adapter ? await adapter.detect() : null;
  if (!adapter || !info) {
    cleanup();
    setState({ status: 'unavailable' });
    return;
  }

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
  const onLayout = () => refresh();
  window.addEventListener('resize', onLayout);
  window.addEventListener('scroll', onLayout, true);
  detach.push(() => window.removeEventListener('resize', onLayout));
  detach.push(() => window.removeEventListener('scroll', onLayout, true));

  const recover = () => {
    if (state.status === 'error') setState({ status: 'active', error: undefined });
  };

  if (info.complete) {
    try {
      cues = await adapter.loadTrack();
    } catch (error) {
      // The track said it was complete but could not be read: fall through to
      // the cue-by-cue path rather than giving up.
      cues = [];
      onError(error);
    }
  }

  if (cues.length > 0) {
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
  } else {
    liveTranslator = createLiveTranslator({
      translate,
      onTranslated: (cue, text) => {
        translations.set(keyOf(cue), text);
        recover();
        refresh();
      },
      onError,
    });
    const live = liveTranslator;
    detach.push(
      adapter.observeCues((cue) => {
        liveShown = [...liveShown.filter((c) => c.end > cue.start - 30), cue];
        live.push(cue);
        refresh();
      }),
    );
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
  adapter?.suppressNative?.(false);
  adapter = null;
  cues = [];
  liveShown = [];
  translations.clear();
  unwatchSettings?.();
  unwatchSettings = null;
}

export function stop(): void {
  cleanup();
  setState({ status: 'idle', shown: [], rect: null, error: undefined });
}

export function toggle(): void {
  if (state.status === 'idle' || state.status === 'unavailable') void start();
  else stop();
}
