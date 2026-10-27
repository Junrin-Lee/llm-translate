import { describe, expect, it } from 'vitest';
import { parseTimestamp, parseWebVtt, stripTags } from '@/video/webvtt';

const SAMPLE = `WEBVTT Kind: captions Language: en

NOTE this is a comment
that spans two lines

STYLE
::cue { color: white }

1
00:00:01.200 --> 00:00:03.360 align:start position:0%
All right, so here we are
in front of the <b>elephants</b>

00:01.500 --> 00:04.000
<v Narrator>Second cue</v> with &amp; entity

bad-cue
not a timing line

00:00:05.000 --> 00:00:04.000
end before start is dropped

01:02:03.004 --> 01:02:04.000

`;

describe('parseWebVtt', () => {
  it('reads cues, strips tags, joins lines and skips header, NOTE and STYLE blocks', () => {
    expect(parseWebVtt(SAMPLE)).toEqual([
      { start: 1.2, end: 3.36, text: 'All right, so here we are in front of the elephants' },
      { start: 1.5, end: 4, text: 'Second cue with & entity' },
    ]);
  });

  it('accepts CRLF line endings and a BOM', () => {
    const crlf = '﻿WEBVTT\r\n\r\n00:00.000 --> 00:01.000\r\nHi\r\n';
    expect(parseWebVtt(crlf)).toEqual([{ start: 0, end: 1, text: 'Hi' }]);
  });

  it('returns an empty list for an empty or header-only file', () => {
    expect(parseWebVtt('')).toEqual([]);
    expect(parseWebVtt('WEBVTT\n')).toEqual([]);
  });
});

describe('parseTimestamp', () => {
  it('handles both the long and the short form', () => {
    expect(parseTimestamp('01:02:03.004')).toBeCloseTo(3723.004);
    expect(parseTimestamp('02:03.500')).toBe(123.5);
  });

  it('rejects malformed values', () => {
    expect(parseTimestamp('3.5')).toBeNull();
    expect(parseTimestamp('a:b')).toBeNull();
    expect(parseTimestamp('1:2:3:4')).toBeNull();
  });
});

describe('stripTags', () => {
  it('removes voice, class and formatting tags and decodes entities', () => {
    expect(stripTags('<v Bob><c.yellow>hi</c></v> &lt;3&nbsp;&gt;')).toBe('hi <3 >');
  });
});
