import { describe, expect, it } from 'vitest';
import { sameLanguage } from '@/video/language';

describe('sameLanguage', () => {
  it('ignores region for most languages', () => {
    expect(sameLanguage('en', 'en')).toBe(true);
    expect(sameLanguage('en-US', 'en')).toBe(true);
    expect(sameLanguage('EN_GB', 'en')).toBe(true);
    expect(sameLanguage('ja', 'ja')).toBe(true);
  });

  it('is false across languages and when the track language is unknown', () => {
    expect(sameLanguage('en', 'zh-CN')).toBe(false);
    expect(sameLanguage('de-DE', 'en')).toBe(false);
    expect(sameLanguage(null, 'en')).toBe(false);
    expect(sameLanguage('', 'en')).toBe(false);
  });

  it('keeps Simplified and Traditional Chinese apart', () => {
    expect(sameLanguage('zh-CN', 'zh-CN')).toBe(true);
    expect(sameLanguage('zh-Hans', 'zh-CN')).toBe(true);
    expect(sameLanguage('zh', 'zh-CN')).toBe(true);
    expect(sameLanguage('zh-TW', 'zh-CN')).toBe(false);
    expect(sameLanguage('zh-Hant-HK', 'zh-CN')).toBe(false);
    expect(sameLanguage('zh-HK', 'zh-TW')).toBe(true);
    expect(sameLanguage('zh-Hant', 'zh-TW')).toBe(true);
  });
});
