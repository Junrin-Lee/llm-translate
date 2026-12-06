import { describe, expect, it } from 'vitest';
import { recordStreamText, STREAM_BODY_RECORD_LIMIT } from '@/llm/http';

function streamOf(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  const queue = [...chunks];
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = queue.shift();
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    },
  });
}

describe('recordStreamText', () => {
  it('passes one large chunk through while keeping no more than the limit', async () => {
    const big = new Uint8Array(8 * 1024 * 1024).fill(0x20);
    const raw = recordStreamText(streamOf([big]));
    const reader = raw.body.getReader();
    const first = await reader.read();
    expect(first.value).toBe(big);
    expect(raw.recordedBytes()).toBeLessThanOrEqual(STREAM_BODY_RECORD_LIMIT);
    expect((await reader.read()).done).toBe(true);
    expect(raw.recordedBytes()).toBeLessThanOrEqual(STREAM_BODY_RECORD_LIMIT);
    expect(raw.text()).toBeNull();
  });

  it('never keeps more than the limit across many chunks', async () => {
    const piece = new Uint8Array(1000).fill(0x20);
    const raw = recordStreamText(streamOf(Array.from({ length: 100 }, () => piece)));
    const reader = raw.body.getReader();
    while (!(await reader.read()).done) {
      expect(raw.recordedBytes()).toBeLessThanOrEqual(STREAM_BODY_RECORD_LIMIT);
    }
    expect(raw.text()).toBeNull();
  });

  it('gives no text before the end of the body', async () => {
    const encoder = new TextEncoder();
    const raw = recordStreamText(streamOf([encoder.encode('{"code":'), encoder.encode('503}')]));
    const reader = raw.body.getReader();
    await reader.read();
    expect(raw.text()).toBeNull();
    await reader.read();
    expect((await reader.read()).done).toBe(true);
    expect(raw.text()).toBe('{"code":503}');
  });

  it('keeps a body of exactly the limit whole', async () => {
    const body = new Uint8Array(STREAM_BODY_RECORD_LIMIT).fill(0x20);
    const raw = recordStreamText(streamOf([body]));
    const reader = raw.body.getReader();
    while (!(await reader.read()).done) {}
    expect(raw.recordedBytes()).toBe(STREAM_BODY_RECORD_LIMIT);
    expect(raw.text()).toHaveLength(STREAM_BODY_RECORD_LIMIT);
  });
});
