import type { SubtitleCue } from './adapter';

/**
 * Minimal WebVTT reader: enough for `<track>` files and for the VTT YouTube
 * serves. Handles the header, NOTE/STYLE/REGION blocks, optional cue ids, cue
 * settings after the arrow, and strips inline tags (<c>, <v Name>, <b>, …).
 * Anything it cannot parse is skipped rather than thrown, so one odd cue never
 * loses the whole track.
 */
export function parseWebVtt(source: string): SubtitleCue[] {
  const text = source.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const blocks = text.split(/\n{2,}/);
  const cues: SubtitleCue[] = [];
  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l.length > 0);
    if (lines.length === 0) continue;
    const first = lines[0];
    if (/^WEBVTT/.test(first) || /^(NOTE|STYLE|REGION)\b/.test(first)) continue;
    const timingIndex = lines.findIndex((l) => l.includes('-->'));
    if (timingIndex === -1) continue;
    const timing = parseTiming(lines[timingIndex]);
    if (!timing) continue;
    const body = lines
      .slice(timingIndex + 1)
      .map(stripTags)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!body) continue;
    cues.push({ start: timing.start, end: timing.end, text: body });
  }
  return cues;
}

function parseTiming(line: string): { start: number; end: number } | null {
  const m = line.match(/^\s*([\d:.]+)\s+-->\s+([\d:.]+)/);
  if (!m) return null;
  const start = parseTimestamp(m[1]);
  const end = parseTimestamp(m[2]);
  if (start === null || end === null || end < start) return null;
  return { start, end };
}

/** `hh:mm:ss.mmm` or `mm:ss.mmm`; returns seconds. */
export function parseTimestamp(value: string): number | null {
  const parts = value.split(':');
  if (parts.length < 2 || parts.length > 3) return null;
  const seconds = Number(parts.pop());
  const minutes = Number(parts.pop());
  const hours = parts.length ? Number(parts.pop()) : 0;
  if ([seconds, minutes, hours].some((n) => !Number.isFinite(n))) return null;
  return hours * 3600 + minutes * 60 + seconds;
}

/** Drop WebVTT inline markup and decode the few entities the format allows. */
export function stripTags(line: string): string {
  return line
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}
