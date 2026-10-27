import { useSyncExternalStore } from 'react';
import { useT } from '@/i18n/useI18n';
import { getState, setEnabled, subscribe } from './store';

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

  return (
    <button
      type="button"
      className={className}
      style={{
        left: `${state.rect.left + state.rect.width - 12}px`,
        top: `${state.rect.top + 12}px`,
      }}
      title={state.status === 'error' ? state.error : t('videoToggleTitle')}
      aria-pressed={running}
      onClick={() => void setEnabled(!running)}
    >
      {label}
    </button>
  );
}
