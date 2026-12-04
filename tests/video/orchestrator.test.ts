import { describe, expect, it, vi } from 'vitest';
import type { SubtitleCue } from '@/video/adapter';
import {
  type CueItem,
  createLiveTranslator,
  createWindowTranslator,
  type TranslateCuesFn,
} from '@/video/orchestrator';

/** One cue every 10 s, `count` of them. */
function track(count: number): SubtitleCue[] {
  return Array.from({ length: count }, (_, i) => ({
    start: i * 10,
    end: i * 10 + 8,
    text: `cue ${i}`,
  }));
}

/** A translate stub that records each call and answers `[[MT]] <text>` for every id. */
function stub(fail: (call: number) => boolean = () => false) {
  const calls: Array<{ cues: CueItem[]; context: string[] }> = [];
  const translate: TranslateCuesFn = vi.fn(async (cues: CueItem[], context: string[]) => {
    calls.push({ cues, context });
    if (fail(calls.length)) throw new Error('boom');
    return new Map(cues.map((c) => [c.id, `[[MT]] ${c.text}`]));
  });
  return { calls, translate };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('createWindowTranslator', () => {
  it('translates only the cues inside the window ahead of the playhead, in batches', async () => {
    const { calls, translate } = stub();
    const translated: Array<[number, string]> = [];
    const w = createWindowTranslator({
      cues: track(100), // 1000 s of cues
      translate,
      windowSeconds: 180,
      batchSize: 10,
      onTranslated: (i, t) => translated.push([i, t]),
      onError: () => {},
    });
    w.tick(0);
    await flush();
    await flush();
    await flush();
    // 0..180 s covers cues 0–18 (cue 18 starts at 180): two batches of 10 and 9.
    expect(calls.map((c) => c.cues.length)).toEqual([10, 9]);
    expect(translated).toHaveLength(19);
    expect(translated[0]).toEqual([0, '[[MT]] cue 0']);
    w.dispose();
  });

  it('sends the preceding cues as context and nothing for the first batch', async () => {
    const { calls, translate } = stub();
    const w = createWindowTranslator({
      cues: track(6),
      translate,
      batchSize: 3,
      contextSize: 2,
      onTranslated: () => {},
      onError: () => {},
    });
    w.tick(0);
    await flush();
    await flush();
    expect(calls[0].context).toEqual([]);
    expect(calls[1].context).toEqual(['cue 1', 'cue 2']);
    w.dispose();
  });

  it('keeps one request in flight while the playhead moves inside the window', async () => {
    const first: { resolve?: (m: Map<number, string>) => void } = {};
    const calls: CueItem[][] = [];
    const translate: TranslateCuesFn = async (cues) => {
      calls.push(cues);
      if (calls.length === 1) {
        return new Promise((r) => {
          first.resolve = r;
        });
      }
      return new Map(cues.map((c) => [c.id, `[[MT]] ${c.text}`]));
    };
    const w = createWindowTranslator({
      cues: track(100),
      translate,
      windowSeconds: 30,
      batchSize: 2,
      onTranslated: () => {},
      onError: () => {},
    });
    w.tick(0);
    w.tick(5);
    w.seek(5); // a short jump that keeps the pending batch inside the window
    expect(calls).toHaveLength(1);
    first.resolve?.(new Map(calls[0].map((c) => [c.id, 'x'])));
    await flush();
    await flush();
    expect(calls[1][0].id).toBe(2);
    w.dispose();
  });

  it('aborts the pending batch and asks for the new window at once when a seek leaves it behind', async () => {
    const signals: AbortSignal[] = [];
    const calls: CueItem[][] = [];
    const translated: number[] = [];
    const translate: TranslateCuesFn = async (cues, _context, signal) => {
      calls.push(cues);
      signals.push(signal);
      if (calls.length === 1) {
        // The opening batch hangs until it is aborted.
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('Request aborted')));
        });
      }
      return new Map(cues.map((c) => [c.id, `[[MT]] ${c.text}`]));
    };
    const errors: unknown[] = [];
    const w = createWindowTranslator({
      cues: track(100),
      translate,
      windowSeconds: 30,
      batchSize: 2,
      onTranslated: (i) => translated.push(i),
      onError: (e) => errors.push(e),
    });
    w.tick(0);
    w.seek(500);
    expect(signals[0].aborted).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[1][0].id).toBe(50);
    await flush();
    await flush();
    // The aborted batch is neither an error nor marked failed: seeking back retries it.
    expect(errors).toEqual([]);
    expect(translated.slice(0, 2)).toEqual([50, 51]);
    w.seek(0);
    await flush();
    expect(calls.some((batch, n) => n > 1 && batch[0].id === 0)).toBe(true);
    w.dispose();
  });

  it('drops the batch in flight when a seek back puts cues before it, even if it overlaps the new window', async () => {
    const signals: AbortSignal[] = [];
    const calls: CueItem[][] = [];
    const translate: TranslateCuesFn = (cues, _context, signal) => {
      calls.push(cues);
      signals.push(signal);
      return new Promise(() => {}); // never answers
    };
    const w = createWindowTranslator({
      cues: track(30), // cue n at n*10 s
      translate,
      windowSeconds: 180,
      batchSize: 5,
      onTranslated: () => {},
      onError: () => {},
    });
    w.tick(200); // batch 20–24
    expect(calls[0].map((c) => c.id)).toEqual([20, 21, 22, 23, 24]);
    w.seek(50); // the window 50–230 still holds cues 20–23, but cue 5 comes first
    expect(signals[0].aborted).toBe(true);
    expect(calls[1].map((c) => c.id)).toEqual([5, 6, 7, 8, 9]);
    w.dispose();
  });

  it('keeps the batch in flight when a seek lands on a cue it already asks for', async () => {
    const signals: AbortSignal[] = [];
    const calls: CueItem[][] = [];
    const translate: TranslateCuesFn = (cues, _context, signal) => {
      calls.push(cues);
      signals.push(signal);
      return new Promise(() => {});
    };
    const w = createWindowTranslator({
      cues: track(30),
      translate,
      windowSeconds: 180,
      batchSize: 5,
      onTranslated: () => {},
      onError: () => {},
    });
    w.tick(0); // batch 0–4
    w.seek(25); // cue 2 is the first still pending: it is in the batch
    expect(signals[0].aborted).toBe(false);
    expect(calls).toHaveLength(1);
    w.dispose();
  });

  it('marks a failed batch and does not retry it on timeupdate, but does after a seek', async () => {
    const { calls, translate } = stub((n) => n === 1);
    const errors: unknown[] = [];
    const w = createWindowTranslator({
      cues: track(3),
      translate,
      batchSize: 10,
      onTranslated: () => {},
      onError: (e) => errors.push(e),
    });
    w.tick(0);
    await flush();
    expect(errors).toHaveLength(1);
    w.tick(1);
    await flush();
    expect(calls).toHaveLength(1);
    w.seek(0);
    await flush();
    expect(calls).toHaveLength(2);
    w.dispose();
  });

  it('treats a cue the model dropped as failed rather than looping on it', async () => {
    const translate: TranslateCuesFn = async (cues) =>
      new Map(cues.filter((c) => c.id !== 1).map((c) => [c.id, `[[MT]] ${c.text}`]));
    const spy = vi.fn(translate);
    const w = createWindowTranslator({
      cues: track(3),
      translate: spy,
      onTranslated: () => {},
      onError: () => {},
    });
    w.tick(0);
    await flush();
    w.tick(1);
    await flush();
    expect(spy).toHaveBeenCalledTimes(1);
    w.dispose();
  });

  it('ignores results that arrive after dispose', async () => {
    const late: { resolve?: (m: Map<number, string>) => void } = {};
    const translate: TranslateCuesFn = () =>
      new Promise((r) => {
        late.resolve = r;
      });
    const onTranslated = vi.fn();
    const w = createWindowTranslator({
      cues: track(2),
      translate,
      onTranslated,
      onError: () => {},
    });
    w.tick(0);
    w.dispose();
    late.resolve?.(new Map([[0, 'late']]));
    await flush();
    expect(onTranslated).not.toHaveBeenCalled();
  });
});

describe('createLiveTranslator', () => {
  it('translates cues one at a time, skipping ones the player already replaced, with every recent cue as context', async () => {
    const { calls, translate } = stub();
    const out: string[] = [];
    const live = createLiveTranslator({
      translate,
      contextSize: 2,
      onTranslated: (_cue, text) => out.push(text),
      onError: () => {},
    });
    const [a, b, c] = track(3);
    live.push(a);
    live.push(b); // replaced by c before a's reply arrives
    live.push(c);
    await flush();
    await flush();
    await flush();
    expect(out).toEqual(['[[MT]] cue 0', '[[MT]] cue 2']);
    // The skipped cue still counts as context for the next one.
    expect(calls.map((x) => x.context)).toEqual([[], ['cue 0', 'cue 1']]);
    live.dispose();
  });

  it('reports a failure and keeps going with the next cue', async () => {
    const { translate } = stub((n) => n === 1);
    const out: string[] = [];
    const errors: unknown[] = [];
    const live = createLiveTranslator({
      translate,
      onTranslated: (_cue, text) => out.push(text),
      onError: (e) => errors.push(e),
    });
    const [a, b] = track(2);
    live.push(a);
    live.push(b);
    await flush();
    await flush();
    expect(errors).toHaveLength(1);
    expect(out).toEqual(['[[MT]] cue 1']);
    live.dispose();
  });
});
