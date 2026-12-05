import type { SubtitleCue } from './adapter';

export interface CueItem {
  id: number;
  text: string;
}

/**
 * Translate a batch of cues. `context` holds the source text of the cues just
 * before the batch. Resolves with id → translation; a missing id means the
 * model dropped that cue.
 */
export type TranslateCuesFn = (
  cues: CueItem[],
  context: string[],
  signal: AbortSignal,
) => Promise<Map<number, string>>;

export interface WindowTranslatorOptions {
  /** The whole track in playback order. */
  cues: SubtitleCue[];
  translate: TranslateCuesFn;
  /** How far ahead of the playhead to translate, in seconds (default 180). */
  windowSeconds?: number;
  /** Cues per request (default 20). */
  batchSize?: number;
  /** Preceding cues sent as context (default 3). */
  contextSize?: number;
  onTranslated: (index: number, text: string) => void;
  onError: (error: unknown) => void;
}

export interface WindowTranslator {
  /** Playhead moved (timeupdate). Fills whatever the window now uncovers. */
  tick(time: number): void;
  /** The user jumped. Same as tick, but failed cues inside the new window get another try. */
  seek(time: number): void;
  dispose(): void;
}

/**
 * Rolling-window pre-fetch (ADR-0008): keep the cues between the playhead and
 * `windowSeconds` ahead translated, in order, one request in flight at a time
 * so the cue about to show is never queued behind one minutes away. Nothing
 * beyond the window is requested, so stopping halfway spends roughly half.
 */
export function createWindowTranslator(opts: WindowTranslatorOptions): WindowTranslator {
  const { cues, translate, onTranslated, onError } = opts;
  const windowSeconds = opts.windowSeconds ?? 180;
  const batchSize = opts.batchSize ?? 20;
  const contextSize = opts.contextSize ?? 3;

  const done = new Set<number>();
  const failed = new Set<number>();
  /** The one batch in flight, with its own abort so a seek can drop just that request. */
  let current: { controller: AbortController; batch: CueItem[] } | null = null;
  let disposed = false;
  let playhead = 0;
  /**
   * Source text of the last `contextSize` cues actually sent since the window
   * (re)opened: the next batch carries them as context (ADR-0008), so a cue a
   * batch skipped does not push out one it sent. Null until the first batch
   * after a start or a seek; the cues before that batch in the track stand in.
   */
  let sent: string[] | null = null;

  function pending(index: number): boolean {
    return !done.has(index) && !failed.has(index);
  }

  /**
   * Whether a cue has not ended at `time`. Cues span [start, end), as the
   * overlay draws them: one ending exactly at the playhead is already over.
   */
  const notOver = (index: number, time: number) => cues[index].end > time;

  /** First pending cue still relevant at the playhead and inside the window. */
  function nextIndex(): number {
    const limit = playhead + windowSeconds;
    for (let i = 0; i < cues.length; i += 1) {
      const cue = cues[i];
      if (!notOver(i, playhead)) continue;
      if (cue.start > limit) return -1;
      if (pending(i)) return i;
    }
    return -1;
  }

  async function pump(): Promise<void> {
    if (current || disposed) return;
    const start = nextIndex();
    if (start === -1) return;
    const limit = playhead + windowSeconds;
    const batch: CueItem[] = [];
    for (let i = start; i < cues.length && batch.length < batchSize; i += 1) {
      if (cues[i].start > limit) break;
      // Overlapping cues: one after the first can already be over (a short
      // line inside a long one), and would be translated for nothing.
      if (pending(i) && notOver(i, playhead)) batch.push({ id: i, text: cues[i].text });
    }
    const context = sent ?? cues.slice(Math.max(0, start - contextSize), start).map((c) => c.text);
    sent =
      contextSize > 0 ? [...context, ...batch.map((item) => item.text)].slice(-contextSize) : [];

    const request = { controller: new AbortController(), batch };
    current = request;
    const { signal } = request.controller;
    try {
      const result = await translate(batch, context, signal);
      if (signal.aborted) return;
      for (const item of batch) {
        const text = result.get(item.id);
        if (text) {
          done.add(item.id);
          onTranslated(item.id, text);
        } else {
          failed.add(item.id);
        }
      }
    } catch (error) {
      // Aborted by dispose, or by a seek that already started the next batch;
      // the cues stay pending so coming back to them asks again.
      if (signal.aborted) return;
      for (const item of batch) failed.add(item.id);
      onError(error);
    } finally {
      if (current === request) current = null;
    }
    void pump();
  }

  return {
    tick(time) {
      playhead = time;
      void pump();
    },
    seek(time) {
      playhead = time;
      // A jump is the user's second chance: whatever failed inside the new
      // window is worth one more request.
      const limit = time + windowSeconds;
      const inWindow = (index: number) => notOver(index, time) && cues[index].start <= limit;
      for (const index of Array.from(failed)) {
        if (inWindow(index)) failed.delete(index);
      }
      // Unless the batch in flight holds the first cue the new position needs
      // and every pending cue showing there, it belongs to the window left
      // behind (or leaves out cues a seek back uncovered): drop it rather than
      // make the new position wait for it (ADR-0008: a jump reopens the window).
      if (current) {
        const asked = new Set(current.batch.map((item) => item.id));
        const first = nextIndex();
        const showing = (index: number) => cues[index].start <= time && notOver(index, time);
        const missing = cues.some(
          (_, index) => pending(index) && showing(index) && !asked.has(index),
        );
        if (!asked.has(first) || missing) {
          current.controller.abort();
          current = null;
        }
      }
      // A reopened window starts its context over from the new position; a
      // batch kept in flight carries on the run it belongs to.
      if (!current) sent = null;
      void pump();
    },
    dispose() {
      disposed = true;
      current?.controller.abort();
      current = null;
    },
  };
}

export interface LiveTranslatorOptions {
  translate: TranslateCuesFn;
  contextSize?: number;
  /**
   * Whether a cue still needs a request, asked when it appears and again when
   * its turn comes; one translated before (shown again after a seek back) only
   * joins the context. Default: all do.
   */
  needsTranslation?: (cue: SubtitleCue) => boolean;
  onTranslated: (cue: SubtitleCue, text: string) => void;
  onError: (error: unknown) => void;
}

export interface LiveTranslator {
  /**
   * The player now shows `cues` (empty: it cleared). Cues new since the last
   * call join the context, and each one needing a translation waits its turn
   * behind the request in flight. A waiting cue no longer on screen is
   * dropped: its reply would land off screen.
   */
  show(cues: SubtitleCue[]): void;
  dispose(): void;
}

/**
 * Degraded path for adapters that cannot hand over the whole track: each cue is
 * translated as the player shows it, with the last few cues as context. The
 * latency is the round trip; nothing can be done about that here.
 */
export function createLiveTranslator(opts: LiveTranslatorOptions): LiveTranslator {
  const { translate, onTranslated, onError } = opts;
  const contextSize = opts.contextSize ?? 3;
  const needsTranslation = opts.needsTranslation ?? (() => true);
  const controller = new AbortController();
  /**
   * Cues waiting for a request, in the order they showed up. Every one still
   * on screen is worth asking for (overlapping cues show together); one that
   * left before its turn came would land off screen and is dropped.
   */
  let waiting: Array<{ cue: SubtitleCue; context: string[] }> = [];
  /** Every cue seen, translated or skipped, so context does not lose a line. */
  const recent: string[] = [];
  /** What the player showed at the last call. */
  let onScreen: SubtitleCue[] = [];
  let busy = false;

  const sameCue = (a: SubtitleCue, b: SubtitleCue) => a.start === b.start && a.text === b.text;

  async function drain(): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      for (let item = waiting.shift(); item; item = waiting.shift()) {
        if (controller.signal.aborted) return;
        const { cue, context } = item;
        // Its translation may have come in while it waited (it was in flight,
        // left the screen and showed again): nothing left to ask.
        if (!needsTranslation(cue)) continue;
        try {
          const result = await translate([{ id: 0, text: cue.text }], context, controller.signal);
          if (controller.signal.aborted) return;
          const text = result.get(0);
          if (text) onTranslated(cue, text);
        } catch (error) {
          if (controller.signal.aborted) return;
          onError(error);
        }
      }
    } finally {
      busy = false;
    }
  }

  return {
    show(cues) {
      const fresh = cues.filter((cue) => !onScreen.some((seen) => sameCue(seen, cue)));
      onScreen = cues;
      waiting = waiting.filter((item) => cues.some((cue) => sameCue(cue, item.cue)));
      for (const cue of fresh) {
        if (needsTranslation(cue)) waiting.push({ cue, context: [...recent] });
        recent.push(cue.text);
        if (recent.length > contextSize) recent.shift();
      }
      void drain();
    },
    dispose() {
      controller.abort();
      waiting = [];
    },
  };
}
