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

  it('treats a cue as over at its end time, as the overlay does, so a seek there keeps the batch', async () => {
    const signals: AbortSignal[] = [];
    const calls: CueItem[][] = [];
    const translate: TranslateCuesFn = (cues, _context, signal) => {
      calls.push(cues);
      signals.push(signal);
      return new Promise(() => {});
    };
    const cues: SubtitleCue[] = [
      { start: 0, end: 10, text: 'A' },
      { start: 10, end: 20, text: 'B' },
    ];
    const w = createWindowTranslator({
      cues,
      translate,
      onTranslated: () => {},
      onError: () => {},
    });
    w.tick(11); // A is over: the batch asks for B
    expect(calls[0].map((c) => c.text)).toEqual(['B']);
    w.seek(10); // A ends exactly here and is not drawn: B is still the first cue needed
    expect(signals[0].aborted).toBe(false);
    expect(calls).toHaveLength(1);
    w.dispose();
  });

  it('leaves out of a batch every cue already over at the playhead, not just the first', async () => {
    const calls: CueItem[][] = [];
    const translate: TranslateCuesFn = (cues) => {
      calls.push(cues);
      return new Promise(() => {});
    };
    const cues: SubtitleCue[] = [
      { start: 0, end: 20, text: 'A' }, // still showing at 10 s
      { start: 5, end: 10, text: 'B' }, // ends exactly at 10 s: over
      { start: 10, end: 12, text: 'C' },
    ];
    const w = createWindowTranslator({
      cues,
      translate,
      onTranslated: () => {},
      onError: () => {},
    });
    w.seek(10);
    expect(calls[0].map((c) => c.text)).toEqual(['A', 'C']);
    w.dispose();
  });

  it('drops the batch in flight when a seek back shows a pending cue it leaves out', async () => {
    const signals: AbortSignal[] = [];
    const calls: CueItem[][] = [];
    const translate: TranslateCuesFn = (cues, _context, signal) => {
      calls.push(cues);
      signals.push(signal);
      return new Promise(() => {});
    };
    const cues: SubtitleCue[] = [
      { start: 0, end: 20, text: 'A' },
      { start: 5, end: 10, text: 'B' }, // over at 10 s, showing again at 6 s
      { start: 10, end: 12, text: 'C' },
    ];
    const w = createWindowTranslator({
      cues,
      translate,
      onTranslated: () => {},
      onError: () => {},
    });
    w.tick(10);
    expect(calls[0].map((c) => c.text)).toEqual(['A', 'C']);
    // The batch still starts with A, the first cue needed at 6 s, but B shows
    // there too and is not in it: B must not wait for this batch to return.
    w.seek(6);
    expect(signals[0].aborted).toBe(true);
    expect(calls[1].map((c) => c.text)).toEqual(['A', 'B', 'C']);
    w.dispose();
  });

  it('takes the context from the end of the batch actually sent, not the cues before it in the track', async () => {
    const { calls, translate } = stub();
    const cues: SubtitleCue[] = [
      { start: 0, end: 20, text: 'A' },
      { start: 5, end: 10, text: 'B' }, // over at 10 s: left out of the first batch
      { start: 10, end: 12, text: 'C' },
      { start: 12, end: 14, text: 'D' },
    ];
    const w = createWindowTranslator({
      cues,
      translate,
      batchSize: 2,
      contextSize: 2,
      onTranslated: () => {},
      onError: () => {},
    });
    w.tick(10);
    await flush();
    await flush();
    expect(calls.map((c) => c.cues.map((cue) => cue.text))).toEqual([['A', 'C'], ['D']]);
    expect(calls[0].context).toEqual([]);
    expect(calls[1].context).toEqual(['A', 'C']);
    w.dispose();
  });

  it('after a seek, takes the context from the cues before the new position', async () => {
    const { calls, translate } = stub();
    const w = createWindowTranslator({
      cues: track(30),
      translate,
      windowSeconds: 30,
      batchSize: 3,
      contextSize: 2,
      onTranslated: () => {},
      onError: () => {},
    });
    w.tick(0);
    await flush();
    await flush();
    w.seek(200);
    await flush();
    const afterSeek = calls.find((c) => c.cues[0].id === 20);
    expect(afterSeek?.context).toEqual(['cue 18', 'cue 19']);
    w.dispose();
  });

  it('does not give a failed cue that ended exactly at the seek target another try', async () => {
    const calls: CueItem[][] = [];
    const translate: TranslateCuesFn = async (cues) => {
      calls.push(cues);
      if (calls.length === 1) throw new Error('boom');
      return new Map(cues.map((c) => [c.id, `[[MT]] ${c.text}`]));
    };
    const cues: SubtitleCue[] = [
      { start: 0, end: 10, text: 'A' },
      { start: 300, end: 310, text: 'far' },
    ];
    const w = createWindowTranslator({
      cues,
      translate,
      onTranslated: () => {},
      onError: () => {},
    });
    w.tick(0); // A fails
    await flush();
    w.seek(10); // A ended here: not worth a retry
    await flush();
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
    live.show([a]);
    live.show([b]); // replaced by c before a's reply arrives
    live.show([c]);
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
    live.show([a]);
    live.show([b]);
    await flush();
    await flush();
    expect(errors).toHaveLength(1);
    expect(out).toEqual(['[[MT]] cue 1']);
    live.dispose();
  });

  it('drops the cue waiting behind the request in flight once the player clears it', async () => {
    let answer: (m: Map<number, string>) => void = () => {};
    const asked: string[] = [];
    const translate: TranslateCuesFn = (cues) => {
      asked.push(cues[0].text);
      return asked.length === 1
        ? new Promise((r) => {
            answer = r;
          })
        : Promise.resolve(new Map([[0, `[[MT]] ${cues[0].text}`]]));
    };
    const live = createLiveTranslator({ translate, onTranslated: () => {}, onError: () => {} });
    const [a, b] = track(2);
    live.show([a]); // in flight
    live.show([b]); // waiting
    live.show([]); // the player cleared: b is off screen
    answer(new Map([[0, '[[MT]] cue 0']]));
    await flush();
    await flush();
    expect(asked).toEqual(['cue 0']);
    live.dispose();
  });

  it('drops the waiting cue when one already translated replaces it, keeping it as context', async () => {
    let answer: (m: Map<number, string>) => void = () => {};
    const calls: Array<{ text: string; context: string[] }> = [];
    const translate: TranslateCuesFn = (cues, context) => {
      calls.push({ text: cues[0].text, context });
      return calls.length === 1
        ? new Promise((r) => {
            answer = r;
          })
        : Promise.resolve(new Map([[0, `[[MT]] ${cues[0].text}`]]));
    };
    const [a, b, c, d] = track(4);
    const live = createLiveTranslator({
      translate,
      needsTranslation: (cue) => cue !== c, // c was translated before (seek back)
      onTranslated: () => {},
      onError: () => {},
    });
    live.show([a]); // in flight
    live.show([b]); // waiting
    live.show([c]); // already translated: b is off screen and nothing new is asked
    answer(new Map([[0, '[[MT]] cue 0']]));
    await flush();
    expect(calls.map((x) => x.text)).toEqual(['cue 0']);
    live.show([d]);
    await flush();
    expect(calls.map((x) => x.text)).toEqual(['cue 0', 'cue 3']);
    expect(calls[1].context).toEqual(['cue 0', 'cue 1', 'cue 2']);
    live.dispose();
  });

  it('asks for every new cue on screen when several show up at once', async () => {
    const { calls, translate } = stub();
    const out: string[] = [];
    const live = createLiveTranslator({
      translate,
      onTranslated: (_cue, text) => out.push(text),
      onError: () => {},
    });
    const [a, b] = track(2);
    live.show([a, b]); // a seek straight into two overlapping cues
    await flush();
    await flush();
    expect(calls.map((x) => x.cues[0].text)).toEqual(['cue 0', 'cue 1']);
    expect(calls[1].context).toEqual(['cue 0']);
    expect(out).toEqual(['[[MT]] cue 0', '[[MT]] cue 1']);
    live.dispose();
  });

  it('keeps every waiting cue still on screen and drops only those that left', async () => {
    let answer: (m: Map<number, string>) => void = () => {};
    const asked: string[] = [];
    const translate: TranslateCuesFn = (cues) => {
      asked.push(cues[0].text);
      return asked.length === 1
        ? new Promise((r) => {
            answer = r;
          })
        : Promise.resolve(new Map([[0, `[[MT]] ${cues[0].text}`]]));
    };
    const live = createLiveTranslator({ translate, onTranslated: () => {}, onError: () => {} });
    const [a, b, c, d] = track(4);
    live.show([a]); // in flight
    live.show([a, b, c, d]); // b, c and d wait
    live.show([a, b, d]); // c left the screen
    answer(new Map([[0, '[[MT]] cue 0']]));
    await flush();
    await flush();
    expect(asked).toEqual(['cue 0', 'cue 1', 'cue 3']);
    live.dispose();
  });

  it('skips a waiting cue whose translation arrived while it waited', async () => {
    let answer: (m: Map<number, string>) => void = () => {};
    const asked: string[] = [];
    const translated = new Set<string>();
    const translate: TranslateCuesFn = (cues) => {
      asked.push(cues[0].text);
      return asked.length === 1
        ? new Promise((r) => {
            answer = r;
          })
        : Promise.resolve(new Map([[0, `[[MT]] ${cues[0].text}`]]));
    };
    const live = createLiveTranslator({
      translate,
      needsTranslation: (cue) => !translated.has(cue.text),
      onTranslated: (cue) => translated.add(cue.text),
      onError: () => {},
    });
    const [a, b] = track(2);
    live.show([a]); // in flight
    live.show([]); // off screen while its request is still out
    live.show([a, b]); // a seek back into the overlap: a shows again, untranslated so far
    answer(new Map([[0, '[[MT]] cue 0']]));
    await flush();
    await flush();
    // a is translated by the time its second turn comes: only b is asked for.
    expect(asked).toEqual(['cue 0', 'cue 1']);
    live.dispose();
  });

  it('keeps a waiting cue that is still on screen when another one leaves', async () => {
    let answer: (m: Map<number, string>) => void = () => {};
    const asked: string[] = [];
    const translate: TranslateCuesFn = (cues) => {
      asked.push(cues[0].text);
      return asked.length === 1
        ? new Promise((r) => {
            answer = r;
          })
        : Promise.resolve(new Map([[0, `[[MT]] ${cues[0].text}`]]));
    };
    const live = createLiveTranslator({ translate, onTranslated: () => {}, onError: () => {} });
    const [a, b] = track(2);
    live.show([a]); // in flight
    live.show([a, b]); // b joins and waits
    live.show([b]); // a ends; b is still showing
    answer(new Map([[0, '[[MT]] cue 0']]));
    await flush();
    await flush();
    expect(asked).toEqual(['cue 0', 'cue 1']);
    live.dispose();
  });
});
