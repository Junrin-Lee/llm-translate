// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { observeCaptionText } from '@/video/adapters/caption-dom';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A plain caption area with no site markup: the helper only sees `root` and `readText`. */
function setup(initial = '') {
  const video = document.createElement('video');
  const root = document.createElement('div');
  root.textContent = initial;
  document.body.replaceChildren(video, root);
  const seen: string[] = [];
  const off = observeCaptionText({
    root,
    readText: () => (root.textContent ?? '').replace(/\s+/g, ' ').trim(),
    video,
    listener: (shown) => seen.push(shown.map((c) => c.text).join(' ')),
    settleMs: 20,
  });
  return { root, seen, off };
}

describe('observeCaptionText', () => {
  it('reports the caption already on screen when observing starts, with no DOM change', async () => {
    const { seen, off } = setup('paused caption');
    await sleep(60);
    expect(seen).toEqual(['paused caption']);
    off();
  });

  it('says nothing at the start when no caption is up', async () => {
    const { seen, off } = setup();
    await sleep(60);
    expect(seen).toEqual([]);
    off();
  });

  it('reports text once it holds still, and a cleared area once', async () => {
    const { root, seen, off } = setup();
    root.textContent = 'hel';
    await sleep(5);
    root.textContent = 'hello there';
    await sleep(60);
    expect(seen).toEqual(['hello there']);
    root.textContent = '';
    await sleep(60);
    root.replaceChildren();
    await sleep(60);
    expect(seen).toEqual(['hello there', '']);
    off();
  });

  it('is not held back by changes elsewhere in the player that leave the caption text alone', async () => {
    const { root, seen, off } = setup('paused caption');
    // Something else in the player (progress bar, tooltip) keeps changing,
    // faster than the settle delay, while the caption stays as it is.
    const churn = setInterval(() => {
      const other = document.createElement('i');
      root.appendChild(other);
      other.remove();
    }, 5);
    try {
      await sleep(120);
      expect(seen).toEqual(['paused caption']);
    } finally {
      clearInterval(churn);
      off();
    }
  });

  it('reports a caption layer the player tore down and rebuilt with new text', async () => {
    const { root, seen, off } = setup('first line');
    await sleep(60);
    const rebuilt = document.createElement('div');
    rebuilt.textContent = 'second line';
    root.replaceChildren(rebuilt);
    await sleep(60);
    expect(seen).toEqual(['first line', 'second line']);
    off();
  });

  it('stops reporting once disposed', async () => {
    const { root, seen, off } = setup('first');
    off();
    root.textContent = 'second';
    await sleep(60);
    expect(seen).toEqual([]);
  });
});
