import { useSyncExternalStore } from 'react';
import { useT } from '@/i18n/useI18n';
import { getState, subscribe } from './store';

/**
 * Translated cues drawn over the video (ADR-0008). Bilingual keeps the original
 * line above the translation; replace shows the translation alone and falls
 * back to the original while its translation is still on its way.
 */
export function VideoOverlay() {
  const t = useT();
  const state = useSyncExternalStore(subscribe, getState);

  if (state.status === 'idle' || state.status === 'detecting') return null;
  if (state.status === 'unavailable') {
    return (
      <div className="llmt-video-notice" role="status">
        {t('videoNoTrack')}
      </div>
    );
  }
  if (!state.rect) return null;

  // Cues sit where players put their own: a small fraction of the video's
  // height above the bottom edge. Computed here because a percentage
  // padding on a fixed element resolves against the viewport width.
  const style = {
    left: `${state.rect.left}px`,
    top: `${state.rect.top}px`,
    width: `${state.rect.width}px`,
    height: `${state.rect.height}px`,
    paddingBottom: `${Math.round(state.rect.height * 0.04)}px`,
  };

  return (
    <div className="llmt-video" style={style} role="status" aria-live="polite">
      {state.status === 'error' && (
        <span className="llmt-video__error" title={state.error}>
          {t('videoError')}
        </span>
      )}
      <div className="llmt-video__cues">
        {state.shown.map(({ cue, translation }) => (
          <div className="llmt-video__cue" key={`${cue.start}:${cue.text}`}>
            {(state.mode === 'bilingual' || !translation) && (
              <span className="llmt-video__original">{cue.text}</span>
            )}
            {translation && <span className="llmt-video__translation">{translation}</span>}
          </div>
        ))}
      </div>
    </div>
  );
}
