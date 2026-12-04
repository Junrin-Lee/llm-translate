import type { CueListener } from '../adapter';

/** Caption DOM text must hold still this long before it counts as a cue (degraded path). */
const CAPTION_SETTLE_MS = 400;
/** Degraded-path cues have no end time; show each for this long at most. */
const LIVE_CUE_SECONDS = 6;

export interface CaptionDomOptions {
  /** The subtree the player draws its captions into. */
  root: Node;
  /** The caption text on screen now, whitespace-collapsed; '' when none. */
  readText: () => string;
  /** Where the playhead is when a cue is read. */
  video: HTMLVideoElement;
  listener: CueListener;
  settleMs?: number;
}

/**
 * Degraded path shared by the site adapters: watch the player's own caption
 * DOM and report its text as a cue once it holds still. Knows nothing about a
 * site's markup; the adapter passes where to look and how to read it.
 *
 * The caption already on screen is read once at the start: a paused player
 * changes nothing in the DOM until playback resumes. Returns a disposer.
 */
export function observeCaptionText(opts: CaptionDomOptions): () => void {
  const { root, readText, video, listener } = opts;
  const settleMs = opts.settleMs ?? CAPTION_SETTLE_MS;
  let lastEmitted = '';
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** The text the running timer is waiting on. */
  let settling = '';
  const settle = () => {
    // The whole player is watched, so a caption layer it rebuilds is still
    // seen; but only a change in the caption text restarts the wait, or the
    // rest of the player's churn (progress bar, tooltips) would put it off.
    const now = readText();
    if (now === (timer ? settling : lastEmitted)) return;
    if (timer) clearTimeout(timer);
    settling = now;
    timer = setTimeout(() => {
      timer = null;
      const text = readText();
      if (text === lastEmitted) return;
      lastEmitted = text;
      const start = video.currentTime;
      // Empty text: the player cleared its caption area (see CueListener).
      listener(text ? [{ start, end: start + LIVE_CUE_SECONDS, text }] : []);
    }, settleMs);
  };
  const observer = new MutationObserver(settle);
  observer.observe(root, { childList: true, subtree: true, characterData: true });
  settle();
  return () => {
    observer.disconnect();
    if (timer) clearTimeout(timer);
  };
}
