import { useState } from 'react';
import type { MessageKey } from '@/i18n/messages';
import { useT } from '@/i18n/useI18n';
import { LANGUAGES } from '@/languages';
import type { GeneralSettings, PageMode, SelectionTrigger, UiLang } from '@/storage/schema';

interface Props {
  general: GeneralSettings;
  disabledSites: string[];
  videoSites: string[];
  onGeneral: (patch: Partial<GeneralSettings>) => void;
  onDisabledSites: (sites: string[]) => void;
  onVideoSites: (sites: string[]) => void;
}

const VIDEO_MODES: Array<{ value: PageMode; labelKey: MessageKey; hintKey: MessageKey }> = [
  { value: 'bilingual', labelKey: 'genVideoModeBilingual', hintKey: 'genVideoModeBilingualHint' },
  { value: 'replace', labelKey: 'genVideoModeOnly', hintKey: 'genVideoModeOnlyHint' },
];

const TRIGGERS: Array<{ value: SelectionTrigger; labelKey: MessageKey; hintKey: MessageKey }> = [
  { value: 'icon', labelKey: 'triggerIconLabel', hintKey: 'triggerIconHint' },
  { value: 'instant', labelKey: 'triggerInstantLabel', hintKey: 'triggerInstantHint' },
  { value: 'shortcut-only', labelKey: 'triggerShortcutLabel', hintKey: 'triggerShortcutHint' },
];

/** Normalize a user-typed site to a bare lowercase hostname. */
function toHostname(input: string): string {
  return input
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .toLowerCase();
}

export function GeneralPanel({
  general,
  disabledSites,
  videoSites,
  onGeneral,
  onDisabledSites,
  onVideoSites,
}: Props) {
  const t = useT();

  const languageOptions = LANGUAGES.some((l) => l.code === general.targetLang)
    ? LANGUAGES
    : [{ code: general.targetLang, label: general.targetLang }, ...LANGUAGES];

  return (
    <div className="defaults">
      <label className="field">
        <span className="field__label">{t('genUiLang')}</span>
        <select
          className="field__input"
          value={general.uiLang}
          onChange={(e) => onGeneral({ uiLang: e.target.value as UiLang })}
        >
          <option value="auto">{t('uiLangAuto')}</option>
          <option value="en">English</option>
          <option value="zh">中文</option>
        </select>
      </label>

      <label className="field">
        <span className="field__label">{t('targetLanguage')}</span>
        <select
          className="field__input"
          value={general.targetLang}
          onChange={(e) => onGeneral({ targetLang: e.target.value })}
        >
          {languageOptions.map((l) => (
            <option key={l.code} value={l.code}>
              {l.label}
            </option>
          ))}
        </select>
      </label>

      <fieldset className="radios">
        <legend className="field__label">{t('genTrigger')}</legend>
        {TRIGGERS.map((tr) => (
          <label key={tr.value} className="radio">
            <input
              type="radio"
              name="selection-trigger"
              checked={general.selectionTrigger === tr.value}
              onChange={() => onGeneral({ selectionTrigger: tr.value })}
            />
            <span className="radio__body">
              <span className="radio__label">{t(tr.labelKey)}</span>
              <span className="radio__hint">{t(tr.hintKey)}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <label className="radio">
        <input
          type="checkbox"
          checked={general.selectionSearch === true}
          onChange={(e) => onGeneral({ selectionSearch: e.target.checked })}
        />
        <span className="radio__body">
          <span className="radio__label">{t('genSelectionSearch')}</span>
          <span className="radio__hint">{t('genSelectionSearchHint')}</span>
        </span>
      </label>

      <SiteList labelKey="genDisableSites" sites={disabledSites} onChange={onDisabledSites} />

      <fieldset className="radios">
        <legend className="field__label">{t('genVideoMode')}</legend>
        {VIDEO_MODES.map((m) => (
          <label key={m.value} className="radio">
            <input
              type="radio"
              name="video-mode"
              checked={(general.videoMode ?? 'bilingual') === m.value}
              onChange={() => onGeneral({ videoMode: m.value })}
            />
            <span className="radio__body">
              <span className="radio__label">{t(m.labelKey)}</span>
              <span className="radio__hint">{t(m.hintKey)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <SiteList
        labelKey="genVideoSites"
        hintKey="genVideoSitesHint"
        sites={videoSites}
        onChange={onVideoSites}
      />
    </div>
  );
}

/** One editable hostname list; Enter or the Add button appends, Remove drops. */
function SiteList({
  labelKey,
  hintKey,
  sites,
  onChange,
}: {
  labelKey: MessageKey;
  hintKey?: MessageKey;
  sites: string[];
  onChange: (sites: string[]) => void;
}) {
  const t = useT();
  const [input, setInput] = useState('');

  function add() {
    const host = toHostname(input);
    if (!host || sites.includes(host)) return;
    onChange([...sites, host]);
    setInput('');
  }

  return (
    <div className="field">
      <span className="field__label">{t(labelKey)}</span>
      {hintKey && <span className="field__hint">{t(hintKey)}</span>}
      <div className="field__row">
        <input
          className="field__input mono"
          value={input}
          placeholder="example.com"
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            }
          }}
        />
        <button type="button" className="btn btn--ghost" onClick={add}>
          {t('actionAdd')}
        </button>
      </div>
      {sites.length > 0 && (
        <ul className="sitelist">
          {sites.map((site) => (
            <li key={site} className="sitelist__item">
              <span className="sitelist__host">{site}</span>
              <button
                type="button"
                className="btn btn--danger-ghost"
                onClick={() => onChange(sites.filter((s) => s !== site))}
              >
                {t('actionRemove')}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
