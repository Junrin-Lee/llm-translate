import { describe, expect, it } from 'vitest';
import type { LlmProvider, ModelProfile } from '@/llm/types';
import { applyPreset, PROVIDER_PRESETS, presetForProvider } from '@/storage/presets';
import { type AppSettings, DEFAULT_SETTINGS, resolveProfileFrom } from '@/storage/schema';

const preset = PROVIDER_PRESETS[0];
const ids = () => {
  let n = 0;
  return () => {
    n += 1;
    return `id-${n}`;
  };
};

describe('applyPreset', () => {
  it('adds a provider with an empty key and one model on it, and makes it the first global default', () => {
    const next = applyPreset(DEFAULT_SETTINGS, preset, ids());
    expect(next.providers).toEqual([
      {
        id: 'id-1',
        name: 'Index-Translate (bilibili)',
        protocol: 'openai',
        baseUrl: 'https://index-translate.bilibili.com/v1',
        apiKey: '',
      },
    ]);
    expect(next.models).toEqual([
      {
        id: 'id-2',
        name: 'Index-Translate-35B-A3B',
        providerId: 'id-1',
        model: 'Index-Translate-35B-A3B',
      },
    ]);
    expect(next.defaults.global).toBe('id-2');
    expect(resolveProfileFrom(next, 'video')?.model).toBe('Index-Translate-35B-A3B');
  });

  it('leaves existing routing alone when models already exist', () => {
    const provider: LlmProvider = {
      id: 'p',
      name: '',
      protocol: 'openai',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk',
    };
    const model: ModelProfile = { id: 'm', name: '', providerId: 'p', model: 'gpt-4o-mini' };
    const s: AppSettings = {
      ...DEFAULT_SETTINGS,
      providers: [provider],
      models: [model],
      defaults: { global: 'm' },
    };
    const next = applyPreset(s, preset, ids());
    expect(next.defaults).toEqual({ global: 'm' });
    expect(next.providers).toHaveLength(2);
    expect(next.models).toHaveLength(2);
    expect(s.providers).toHaveLength(1);
  });
});

describe('presetForProvider', () => {
  it('recognises the preset host with or without a trailing slash', () => {
    expect(presetForProvider({ baseUrl: 'https://index-translate.bilibili.com/v1' })?.id).toBe(
      'index-translate',
    );
    // The public service ignores the key, so the form hides the field.
    expect(
      presetForProvider({ baseUrl: 'https://index-translate.bilibili.com/v1' })?.needsKey,
    ).toBe(false);
    expect(presetForProvider({ baseUrl: 'https://index-translate.bilibili.com/v1/ ' })?.id).toBe(
      'index-translate',
    );
  });

  it('returns null for any other endpoint', () => {
    expect(presetForProvider({ baseUrl: 'https://api.openai.com/v1' })).toBeNull();
    expect(presetForProvider({ baseUrl: '' })).toBeNull();
  });
});
