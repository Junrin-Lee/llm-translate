/** The two API shapes this extension speaks. */
export type Protocol = 'openai' | 'anthropic';

/** Tuning knobs shared by a Model Profile and a provider's connection default. */
export interface ModelParams {
  temperature?: number;
  maxTokens?: number;
  /** Per-request timeout; defaults to 60_000ms when unset. */
  timeoutMs?: number;
}

/** One saved connection: protocol, endpoint and credential. Carries no model. */
export interface LlmProvider {
  id: string;
  name: string;
  protocol: Protocol;
  baseUrl: string;
  apiKey: string;
  /** Connection-level default; a Model Profile's own timeoutMs wins. */
  timeoutMs?: number;
}

/** One model on one provider. This is what routing points at. */
export interface ModelProfile {
  id: string;
  name: string;
  providerId: string;
  model: string;
  params?: ModelParams;
}

/** A provider joined with a model: the flat shape every adapter consumes. */
export interface ResolvedProfile {
  /** The ModelProfile it came from, or the LlmProvider id for a provider-only probe. */
  id: string;
  name: string;
  protocol: Protocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  params?: ModelParams;
}

/** One inline image sent with a chat request (already cropped & downscaled). */
export interface ImageAttachment {
  /** e.g. 'image/jpeg' | 'image/png' | 'image/webp' */
  mediaType: string;
  /** Raw base64 payload WITHOUT the data-URL prefix. */
  dataBase64: string;
}

/** A protocol-agnostic chat request assembled from a rendered prompt. */
export interface ChatRequest {
  system: string;
  user: string;
  model: string;
  maxTokens?: number;
  temperature?: number;
  /** Images the user message carries; both adapters render them as content parts. */
  images?: ImageAttachment[];
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface ChatResult {
  text: string;
  usage?: TokenUsage;
}

/** Normalized failure categories, uniform across both protocols. */
export type LlmErrorCode =
  | 'auth'
  | 'not_found'
  | 'rate_limit'
  | 'server'
  | 'network'
  | 'timeout'
  | 'aborted'
  | 'bad_response';

export class LlmError extends Error {
  readonly code: LlmErrorCode;
  /** Upstream HTTP status, when the failure came from a response. */
  readonly status?: number;
  /** Seconds to wait before retrying, parsed from a Retry-After header. */
  readonly retryAfterSeconds?: number;

  constructor(
    code: LlmErrorCode,
    message: string,
    options?: { status?: number; retryAfterSeconds?: number; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'LlmError';
    this.code = code;
    this.status = options?.status;
    this.retryAfterSeconds = options?.retryAfterSeconds;
  }
}

/**
 * A 200 reply that carried no message content at all (a reasoning model that
 * spent its budget, a gateway that dropped the body). Still `bad_response`;
 * callers that already hold part of the answer may treat it as "nothing new".
 */
export class EmptyReplyError extends LlmError {
  constructor(message: string) {
    super('bad_response', message);
  }
}

export interface TestResult {
  ok: boolean;
  latencyMs?: number;
  error?: LlmError;
}

/**
 * Uniform client both adapters implement. `stream` streams deltas via the
 * callback and resolves with the full accumulated result.
 */
export interface TranslationClient {
  stream(
    req: ChatRequest,
    onDelta: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<ChatResult>;
  complete(req: ChatRequest, signal?: AbortSignal): Promise<ChatResult>;
  listModels(): Promise<string[]>;
  testConnection(): Promise<TestResult>;
}
