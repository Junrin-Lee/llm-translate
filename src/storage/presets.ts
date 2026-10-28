import type { LlmProvider, ModelProfile, Protocol } from '@/llm/types';
import type { AppSettings } from './schema';

/**
 * A provider preset fills the form the user would otherwise type by hand. It is
 * applied only when the user clicks it, never on install, so the privacy promise
 * that we only talk to endpoints the user configured still holds (ADR-0008).
 */
export interface ProviderPreset {
  id: 'index-translate';
  name: string;
  protocol: Protocol;
  baseUrl: string;
  /** Model profile created alongside the provider, so the preset is usable at once. */
  model: string;
  /** False for public services that ignore the key; the settings page then hides the field. */
  needsKey: boolean;
}

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: 'index-translate',
    name: 'Index-Translate (bilibili)',
    protocol: 'openai',
    baseUrl: 'https://index-translate.bilibili.com/v1',
    model: 'Index-Translate-35B-A3B',
    needsKey: false,
  },
];

/** The preset whose Base URL a provider points at, if any. */
export function presetForProvider(provider: Pick<LlmProvider, 'baseUrl'>): ProviderPreset | null {
  const url = provider.baseUrl.trim().replace(/\/+$/, '');
  return PROVIDER_PRESETS.find((p) => p.baseUrl === url) ?? null;
}

/**
 * Add the preset's provider plus one model on it. The first model ever created
 * becomes the global default, matching what adding a model by hand does.
 */
export function applyPreset(
  settings: AppSettings,
  preset: ProviderPreset,
  newId: () => string = () => crypto.randomUUID(),
): AppSettings {
  const provider: LlmProvider = {
    id: newId(),
    name: preset.name,
    protocol: preset.protocol,
    baseUrl: preset.baseUrl,
    apiKey: '',
  };
  const model: ModelProfile = {
    id: newId(),
    name: preset.model,
    providerId: provider.id,
    model: preset.model,
  };
  return {
    ...settings,
    providers: [...settings.providers, provider],
    models: [...settings.models, model],
    defaults:
      settings.models.length === 0 ? { ...settings.defaults, global: model.id } : settings.defaults,
  };
}
