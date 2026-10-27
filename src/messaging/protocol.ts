import type { ImageAttachment, LlmErrorCode, TokenUsage } from '@/llm/types';
import type { PromptVars } from '@/prompts';

/** One subtitle cue in a translate-video request or reply. */
export interface VideoCueItem {
  id: number;
  text: string;
}

/** Long-lived port name used by content/options to reach the background. */
export const TRANSLATE_PORT = 'llm-translate';

/**
 * Requests the background accepts (first message on a connected port):
 * selection streaming, selection search, page batches, screenshot translation, model listing,
 * and the two separate health probes (provider connection, model end-to-end).
 */
export type BgRequest =
  | {
      kind: 'translate-stream';
      feature: 'selection';
      promptKind: 'selectionDict' | 'selectionText';
      vars: PromptVars;
      /** Retry sets this to skip a cached result and refetch. */
      bypassCache?: boolean;
    }
  | {
      /** Selection Search: never cached, results are time-sensitive. */
      kind: 'search-stream';
      feature: 'search';
      vars: PromptVars;
    }
  | {
      // payload is an already-encoded batch (orchestrator owns encode/decode).
      kind: 'translate-batch';
      feature: 'page';
      payload: string;
      vars: Omit<PromptVars, 'text'>;
    }
  | {
      /**
       * Video Subtitle Translation: a batch of cues plus the few preceding cues
       * as context. Each cue is cached on its own text so scrubbing back costs
       * nothing (ADR-0008).
       */
      kind: 'translate-video';
      feature: 'video';
      cues: VideoCueItem[];
      context: string[];
      vars: Omit<PromptVars, 'text'>;
    }
  | {
      kind: 'translate-image';
      feature: 'image';
      /** Cropped & downscaled by the UI before it reaches the background. */
      image: ImageAttachment;
      vars: Omit<PromptVars, 'text'>;
    }
  | { kind: 'list-models'; providerId: string }
  /** Connection health only: auth + reachability, no model involved. */
  | { kind: 'test-provider'; providerId: string }
  /** End-to-end check for one Model Profile: a single tiny completion. */
  | { kind: 'test-model'; modelId: string };

/** One-off messages the background / popup send to a tab's content script. */
export type ContentMessage =
  | { type: 'open-selection-panel' }
  | { type: 'translate-page' }
  | { type: 'get-page-status' }
  /** Toggle Video Subtitle Translation on the page's main video. */
  | { type: 'translate-video' }
  | {
      /** Start in-place Screenshot Translation over a frozen capture of this tab. */
      type: 'open-image-capture';
      imageDataUrl: string;
    };

/** Reply to a get-page-status query. */
export type PageStatusReply = 'idle' | 'translating' | 'done';

/** Content → background notifications. */
export type TabMessage =
  | { type: 'page-status-changed'; status: PageStatusReply }
  | { type: 'open-options' };

/** Events the background emits back over the port. */
export type BgEvent =
  | { type: 'delta'; text: string }
  | { type: 'batch-result'; text: string }
  | { type: 'video-result'; cues: VideoCueItem[] }
  | { type: 'done'; usage?: TokenUsage }
  | { type: 'models'; models: string[] }
  | {
      type: 'test-result';
      ok: boolean;
      latencyMs?: number;
      errorCode?: LlmErrorCode;
      message?: string;
    }
  | { type: 'error'; code: LlmErrorCode; message: string };
