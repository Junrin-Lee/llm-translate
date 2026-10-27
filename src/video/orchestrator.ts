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
  const controller = new AbortController();
  let inFlight = false;
  let playhead = 0;

  function pending(index: number): boolean {
    return !done.has(index) && !failed.has(index);
  }

  /** First pending cue still relevant at the playhead and inside the window. */
  function nextIndex(): number {
    const limit = playhead + windowSeconds;
    for (let i = 0; i < cues.length; i += 1) {
      const cue = cues[i];
      if (cue.end < playhead) continue;
      if (cue.start > limit) return -1;
      if (pending(i)) return i;
    }
    return -1;
  }

  async function pump(): Promise<void> {
    if (inFlight || controller.signal.aborted) return;
    const start = nextIndex();
    if (start === -1) return;
    const limit = playhead + windowSeconds;
    const batch: CueItem[] = [];
    for (let i = start; i < cues.length && batch.length < batchSize; i += 1) {
      if (cues[i].start > limit) break;
      if (pending(i)) batch.push({ id: i, text: cues[i].text });
    }
    const context = cues.slice(Math.max(0, start - contextSize), start).map((c) => c.text);

    inFlight = true;
    try {
      const result = await translate(batch, context, controller.signal);
      if (controller.signal.aborted) return;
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
      if (controller.signal.aborted) return;
      for (const item of batch) failed.add(item.id);
      onError(error);
    } finally {
      inFlight = false;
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
      for (const index of Array.from(failed)) {
        if (cues[index].end >= time && cues[index].start <= limit) failed.delete(index);
      }
      void pump();
    },
    dispose() {
      controller.abort();
    },
  };
}

export interface LiveTranslatorOptions {
  translate: TranslateCuesFn;
  contextSize?: number;
  onTranslated: (cue: SubtitleCue, text: string) => void;
  onError: (error: unknown) => void;
}

export interface LiveTranslator {
  /** A cue just started showing. Translated one at a time, in arrival order. */
  push(cue: SubtitleCue): void;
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
  const controller = new AbortController();
  const queue: SubtitleCue[] = [];
  const recent: string[] = [];
  let busy = false;

  async function drain(): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      while (queue.length > 0 && !controller.signal.aborted) {
        const cue = queue.shift() as SubtitleCue;
        try {
          const result = await translate(
            [{ id: 0, text: cue.text }],
            [...recent],
            controller.signal,
          );
          if (controller.signal.aborted) return;
          const text = result.get(0);
          if (text) onTranslated(cue, text);
        } catch (error) {
          if (controller.signal.aborted) return;
          onError(error);
        }
        recent.push(cue.text);
        if (recent.length > contextSize) recent.shift();
      }
    } finally {
      busy = false;
    }
  }

  return {
    push(cue) {
      queue.push(cue);
      void drain();
    },
    dispose() {
      controller.abort();
      queue.length = 0;
    },
  };
}
