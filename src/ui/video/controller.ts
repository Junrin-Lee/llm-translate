import type { ContentMessage } from '@/messaging/protocol';
import { toggle, watch } from './store';

/** Register the content-side handler for the video-subtitle command. */
export function setupVideoTranslation(): void {
  browser.runtime.onMessage.addListener((message: ContentMessage) => {
    if (message?.type === 'translate-video') toggle();
  });
  void watch();
}
