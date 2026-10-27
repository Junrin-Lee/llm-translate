import { useSyncExternalStore } from 'react';
import { useT } from '@/i18n/useI18n';
import { getState, setEnabled, setVideoMode, subscribe } from './store';

/**
 * The switch floated over the player (ADR-0008). Shown only while the page has
 * a video whose subtitle track is not already in the target language; off by
 * default and remembered per domain.
 */
export function VideoToggle() {
  const t = useT();
  const state = useSyncExternalStore(subscribe, getState);
  if (!state.available || !state.rect) return null;

  const running = state.status !== 'idle' && state.status !== 'unavailable';
  const label =
    state.status === 'detecting'
      ? t('videoToggleWorking')
      : running
        ? t('videoToggleOn')
        : t('videoToggleOff');
  const className = [
    'llmt-video-toggle',
    running ? 'is-on' : '',
    state.status === 'error' ? 'is-error' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const bilingual = state.mode === 'bilingual';
  return (
    <div
      className="llmt-video-controls"
      style={{
        left: `${state.rect.left + state.rect.width - 12}px`,
        top: `${state.rect.top + 12}px`,
      }}
    >
      {running && (
        <button
          type="button"
          className="llmt-video-mode"
          title={t('toolbarModeTitle')}
          onClick={() => void setVideoMode(bilingual ? 'replace' : 'bilingual')}
        >
          {bilingual ? t('toolbarBilingual') : t('toolbarOnly')}
        </button>
      )}
      <button
        type="button"
        className={className}
        title={state.status === 'error' ? state.error : t('videoToggleTitle')}
        aria-pressed={running}
        onClick={() => void setEnabled(!running)}
      >
        {label}
      </button>
    </div>
  );
}
