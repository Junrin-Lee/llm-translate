import type { SubtitleCue } from '../adapter';

interface Json3Event {
  tStartMs?: number;
  dDurationMs?: number;
  /** 1 on the line-break events auto-generated tracks interleave; they carry no text. */
  aAppend?: number;
  segs?: Array<{ utf8?: string }>;
}

/**
 * YouTube's `fmt=json3` captions. Uploaded tracks give one event per cue;
 * auto-generated ones give one event per line with per-word segments and a
 * duration that runs until the line scrolls off, so each cue is clamped to the
 * start of the next. Events without text (window setup, `aAppend` breaks) are
 * dropped.
 */
export function parseJson3(source: string): SubtitleCue[] {
  let parsed: { events?: Json3Event[] };
  try {
    parsed = JSON.parse(source) as { events?: Json3Event[] };
  } catch {
    return [];
  }
  const events = Array.isArray(parsed.events) ? parsed.events : [];
  const cues: SubtitleCue[] = [];
  for (const event of events) {
    if (event.aAppend || !Array.isArray(event.segs)) continue;
    if (typeof event.tStartMs !== 'number') continue;
    const text = event.segs
      .map((s) => s.utf8 ?? '')
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) continue;
    const start = event.tStartMs / 1000;
    const duration = typeof event.dDurationMs === 'number' ? event.dDurationMs : 5000;
    // Divide once so 1200 + 2160 ms is exactly 3.36 s, not 3.3600000000000003.
    cues.push({ start, end: (event.tStartMs + duration) / 1000, text });
  }
  cues.sort((a, b) => a.start - b.start);
  for (let i = 0; i + 1 < cues.length; i += 1) {
    if (cues[i].end > cues[i + 1].start) cues[i].end = cues[i + 1].start;
  }
  return cues;
}
