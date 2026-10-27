import { injectScript } from 'wxt/utils/inject-script';
import { CONTENT_SOURCE, parseHookMessage, type YtPlayerState } from './protocol';

const STATE_TIMEOUT_MS = 1500;

export interface HookBridge {
  /** Current player state, or null when the hook does not answer in time. */
  getState(): Promise<YtPlayerState | null>;
  /** Called with every timedtext URL the player requests from now on. */
  onTimedtext(listener: (url: string) => void): () => void;
}

/** Injectable for tests; production uses WXT's injectScript. */
export interface BridgeDeps {
  inject?: () => Promise<unknown>;
  win?: Window;
  timeoutMs?: number;
}

/**
 * The content-script side of the YouTube hook: injects it once and talks to it
 * over window.postMessage. Every message from the page is validated before use.
 */
export function createHookBridge(deps: BridgeDeps = {}): HookBridge {
  const win = deps.win ?? window;
  const timeoutMs = deps.timeoutMs ?? STATE_TIMEOUT_MS;
  const inject = deps.inject ?? (() => injectScript('/youtube-hook.js', { keepInDom: true }));
  let injected: Promise<void> | null = null;
  let nextId = 1;
  const timedtextListeners = new Set<(url: string) => void>();
  const pending = new Map<number, (state: YtPlayerState) => void>();

  win.addEventListener('message', (event) => {
    if (event.source !== win) return;
    const message = parseHookMessage(event.data);
    if (!message) return;
    if (message.type === 'timedtext') {
      for (const listener of timedtextListeners) listener(message.url);
    } else if (message.type === 'state') {
      pending.get(message.id)?.(message.state);
      pending.delete(message.id);
    }
  });

  function ensureInjected(): Promise<void> {
    injected ??= inject().then(
      () => undefined,
      () => {
        injected = null;
      },
    );
    return injected;
  }

  return {
    async getState() {
      await ensureInjected();
      const id = nextId;
      nextId += 1;
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          resolve(null);
        }, timeoutMs);
        pending.set(id, (state) => {
          clearTimeout(timer);
          resolve(state);
        });
        win.postMessage({ source: CONTENT_SOURCE, type: 'get-state', id }, win.location.origin);
      });
    },
    onTimedtext(listener) {
      void ensureInjected();
      timedtextListeners.add(listener);
      return () => {
        timedtextListeners.delete(listener);
      };
    },
  };
}
