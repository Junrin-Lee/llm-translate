import { LlmError, type LlmErrorCode } from './types';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Common options both protocol adapters accept (fetch injection for tests). */
export interface AdapterDeps {
  fetchImpl?: FetchLike;
  /** Overrides the body-phase stall watchdog (default STREAM_IDLE_TIMEOUT_MS). */
  idleMs?: number;
}

export const DEFAULT_TIMEOUT_MS = 60_000;

/**
 * OpenCode Go (opencode.ai) rejects requests with 400 unless they carry a
 * stable `x-opencode-session` id; the profile id is stable per connection, so
 * every translation shares one session and benefits from prompt caching.
 * Scoped by host so other OpenAI/Anthropic-compatible gateways never see it.
 */
export function opencodeSessionHeader(base: string, sessionId: string): Record<string, string> {
  let host = '';
  try {
    host = new URL(base).hostname;
  } catch {
    return {};
  }
  if (host === 'opencode.ai' || host.endsWith('.opencode.ai')) {
    return { 'x-opencode-session': sessionId };
  }
  return {};
}
/** Max quiet gap tolerated while reading a response body (SSE or error text). */
export const STREAM_IDLE_TIMEOUT_MS = 30_000;

function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** Pull a human-readable message out of an error response body. */
function extractMessage(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  try {
    const json = JSON.parse(trimmed);
    const msg = json?.error?.message ?? json?.error ?? json?.message;
    if (typeof msg === 'string') return truncate(msg, 300);
  } catch {
    // not JSON — fall through
  }
  return truncate(trimmed, 300);
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  return Number.isFinite(seconds) ? seconds : undefined;
}

/**
 * Read a response body as text, but give up (and cancel the body) if it stays
 * open past `ms` — error responses from misbehaving gateways can hang forever.
 */
export async function textWithTimeout(res: Response, ms: number): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gaveUp = new Promise<string>((resolve) => {
    timer = setTimeout(() => {
      void res.body?.cancel().catch(() => {});
      resolve('');
    }, ms);
  });
  try {
    return await Promise.race([res.text().catch(() => ''), gaveUp]);
  } finally {
    clearTimeout(timer);
  }
}

/** Map a non-2xx response to a normalized LlmError, with a safe detail snippet. */
export async function errorFromResponse(
  res: Response,
  bodyTimeoutMs = STREAM_IDLE_TIMEOUT_MS,
): Promise<LlmError> {
  const status = res.status;
  let detail = '';
  try {
    detail = extractMessage(await textWithTimeout(res, bodyTimeoutMs));
  } catch {
    // body already consumed or unreadable — ignore
  }
  const suffix = detail ? `: ${detail}` : '';

  if (status === 401 || status === 403) {
    return new LlmError('auth', `Authentication failed (${status})${suffix}`, { status });
  }
  if (status === 404) {
    return new LlmError('not_found', `Endpoint or model not found (404)${suffix}`, { status });
  }
  if (status === 429) {
    return new LlmError('rate_limit', `Rate limited (429)${suffix}`, {
      status,
      retryAfterSeconds: parseRetryAfter(res.headers.get('retry-after')),
    });
  }
  if (status >= 500) {
    return new LlmError('server', `Server error (${status})${suffix}`, { status });
  }
  return new LlmError('bad_response', `Request failed (${status})${suffix}`, { status });
}

/**
 * Spent quota or credit: retrying cannot help, whatever HTTP status a gateway
 * puts next to it.
 */
const PERMANENT_KINDS: ReadonlySet<string> = new Set([
  'insufficient_quota',
  'billing_error',
  'billing_hard_limit_reached',
]);

/**
 * Error kinds a 200 error body names in `error.type` / `error.code` (OpenAI's
 * and Anthropic's own names), mapped to the code their HTTP counterpart gets.
 * Checked in order, so a specific name (`invalid_api_key`) wins over the broad
 * one it travels with (`invalid_request_error`).
 */
const BODY_ERROR_KINDS: ReadonlyArray<[LlmErrorCode, ReadonlySet<string>]> = [
  [
    'auth',
    new Set([
      'authentication_error',
      'permission_error',
      'invalid_api_key',
      'invalid_authentication',
      'unauthorized',
      'forbidden',
    ]),
  ],
  ['not_found', new Set(['not_found_error', 'model_not_found'])],
  ['rate_limit', new Set(['rate_limit_error', 'rate_limit_exceeded'])],
  ['server', new Set(['overloaded_error', 'overloaded', 'server_error', 'api_error'])],
  [
    'bad_response',
    new Set([
      'invalid_request_error',
      'invalid_request',
      'request_too_large',
      'context_length_exceeded',
    ]),
  ],
];

/** The code for an error some gateways tag with an HTTP status (`code: 401`). */
function codeForStatus(status: number): LlmErrorCode {
  if (status === 401 || status === 403) return 'auth';
  if (status === 404) return 'not_found';
  if (status === 429) return 'rate_limit';
  if (status >= 500) return 'server';
  return 'bad_response';
}

/**
 * The HTTP status a gateway put in `error.code`: a number, or a string of
 * digits only, between 400 and 599. Any other value (an array, an object, a
 * padded string) is not a status, and is never coerced into one.
 */
function statusInCode(code: unknown): number | null {
  let status: number;
  if (typeof code === 'number') status = code;
  else if (typeof code === 'string' && /^\d+$/.test(code)) status = Number(code);
  else return null;
  return Number.isInteger(status) && status >= 400 && status <= 599 ? status : null;
}

/**
 * Classify an error reported in a 200 body or stream frame the way the same
 * failure over HTTP would be: overload and rate limits stay retryable, auth,
 * quota and invalid requests do not, and anything unrecognised (a bare
 * message, a non-JSON frame) is not retried either.
 *
 * Precedence: an explicit permanent kind (spent quota) first, then an HTTP
 * status in `code`, which says more than the broad type it travels with
 * (`api_error` + 401 is an auth failure), and only then the names.
 */
export function codeForBodyError(error: unknown): LlmErrorCode {
  if (error === null || typeof error !== 'object') return 'bad_response';
  const { type, code } = error as { type?: unknown; code?: unknown };
  const names = [type, code]
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.toLowerCase());
  if (names.some((name) => PERMANENT_KINDS.has(name))) return 'bad_response';
  const status = statusInCode(code);
  if (status !== null) return codeForStatus(status);
  for (const [result, kinds] of BODY_ERROR_KINDS) {
    if (names.some((name) => kinds.has(name))) return result;
  }
  return 'bad_response';
}

/**
 * A 200 JSON payload (a whole body, or one stream frame) that reports a
 * failure: Anthropic's `{ type: 'error', error }`, an `error` field on its own
 * (OpenAI's shape, which compatible gateways also send), or a 4xx/5xx status
 * in the payload's top-level `code`, even beside `error: null`. A null `error`
 * alone is not a failure: some gateways put it on every reply. The error
 * object is classified when there is one; otherwise (a string, or nothing) the
 * payload's own top-level `type` / `code` are read instead (`{ code: 503 }`).
 * The provider's message is kept whole: its diagnosis is often at the end.
 * `flagged` marks a payload the transport already named an error (an SSE
 * `event: error`). Returns the error to throw, or null for an ordinary one.
 */
function errorInPayload(json: unknown, flagged: boolean, fallback: string): LlmError | null {
  const payload = json !== null && typeof json === 'object' ? json : {};
  const { type, error, message, code } = payload as {
    type?: unknown;
    error?: unknown;
    message?: unknown;
    code?: unknown;
  };
  const hasError = error !== undefined && error !== null;
  const hasStatus = statusInCode(code) !== null;
  if (!flagged && type !== 'error' && !hasError && !hasStatus) return null;
  const detail =
    typeof error === 'string'
      ? error
      : typeof (error as { message?: unknown } | null)?.message === 'string'
        ? (error as { message: string }).message
        : typeof message === 'string'
          ? message
          : '';
  const source = hasError && typeof error === 'object' ? error : payload;
  return new LlmError(codeForBodyError(source), detail || fallback);
}

/**
 * A 2xx JSON body that is really a failure (see `errorInPayload` for the
 * shapes). Returns the error to throw, or null for an ordinary body. Callers
 * check this before treating a body without content as an empty reply.
 */
export function errorInBody(json: unknown): LlmError | null {
  return errorInPayload(json, false, 'Provider reported an error');
}

/**
 * A parsed JSON frame inside a 200 SSE stream that reports a failure, for
 * either protocol: its payload is read the way a 200 body is (see
 * `errorInPayload`; a gateway may send only the `error` field, then close),
 * and an `event: error` frame counts as a failure whatever its payload says.
 * Returns the error to throw, or null for an ordinary frame.
 */
export function errorInStreamFrame(event: string | undefined, json: unknown): LlmError | null {
  return errorInPayload(json, event === 'error', 'Provider reported a stream error');
}

/** An error body is short: a streamed body past this many bytes is not kept. */
export const STREAM_BODY_RECORD_LIMIT = 64 * 1024;

/**
 * Passes a streaming body through unchanged while keeping a copy of its bytes,
 * so a stream that ends without content can be checked for a plain JSON body
 * (see `errorInStreamBody`). At most `STREAM_BODY_RECORD_LIMIT` bytes are
 * kept: once the body grows past that, the copy is dropped and the body is
 * marked incomplete. `text()` decodes the copy only for a body read to its
 * end within the limit, and is null otherwise (too long, not ended, failed).
 * The source is read only when the consumer reads (no queue of its own), so
 * recording never reads ahead of the SSE parser.
 */
export function recordStreamText(source: ReadableStream<Uint8Array>): {
  body: ReadableStream<Uint8Array>;
  text: () => string | null;
  recordedBytes: () => number;
} {
  const reader = source.getReader();
  let kept: Uint8Array[] = [];
  let size = 0;
  let overflowed = false;
  let ended = false;
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const result = await reader.read();
          if (result.done) {
            ended = true;
            controller.close();
            return;
          }
          if (!overflowed) {
            if (size + result.value.byteLength > STREAM_BODY_RECORD_LIMIT) {
              overflowed = true;
              kept = [];
              size = 0;
            } else {
              // A copy, so a small view does not hold on to a large buffer.
              kept.push(result.value.slice());
              size += result.value.byteLength;
            }
          }
          controller.enqueue(result.value);
        } catch (error) {
          controller.error(error);
        }
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
  const text = (): string | null => {
    if (!ended || overflowed) return null;
    const whole = new Uint8Array(size);
    let offset = 0;
    for (const chunk of kept) {
      whole.set(chunk, offset);
      offset += chunk.byteLength;
    }
    // One whole decode also flushes a character cut off at the end.
    return new TextDecoder().decode(whole);
  };
  return { body, text, recordedBytes: () => size };
}

/**
 * A gateway may answer a streaming request with a plain 200 JSON body instead
 * of SSE. Given the whole text of a stream that produced no content, returns
 * the error such a body reports (read like any 200 body, see `errorInBody`),
 * or null when the text is not JSON, the JSON reports no error, or there is
 * no whole text (null: see `recordStreamText`).
 */
export function errorInStreamBody(text: string | null): LlmError | null {
  if (text === null) return null;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  return errorInBody(json);
}

/**
 * Verdict for a connection probe's 2xx response. The probe asks for a single
 * token, so the reply's content is not a signal: reasoning models spend that
 * token on thinking and return null content. What does count as failure is a
 * body that isn't JSON (base URL pointing at a web page) or one that carries
 * an error payload despite the 2xx (some gateways do this).
 */
export async function assertProbeBody(
  res: Response,
  bodyTimeoutMs = STREAM_IDLE_TIMEOUT_MS,
): Promise<void> {
  const text = await textWithTimeout(res, bodyTimeoutMs);
  let json: { type?: unknown; error?: unknown };
  try {
    json = JSON.parse(text);
  } catch {
    throw new LlmError('bad_response', `Response was not JSON: ${truncate(text.trim(), 120)}`);
  }
  if (json === null || typeof json !== 'object') {
    throw new LlmError('bad_response', 'Response was not a JSON object');
  }
  if (json.error !== undefined && json.error !== null) {
    throw new LlmError('server', extractMessage(text) || 'Provider reported an error');
  }
}

/**
 * fetch with a timeout and cooperative external cancellation. Distinguishes a
 * timeout (`timeout`) from a caller-initiated abort (`aborted`) and wraps any
 * other failure as `network`.
 */
export async function fetchWithTimeout(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  const forwardAbort = () => controller.abort(externalSignal?.reason);

  if (externalSignal) {
    if (externalSignal.aborted) controller.abort(externalSignal.reason);
    else externalSignal.addEventListener('abort', forwardAbort, { once: true });
  }
  const timer = setTimeout(() => {
    controller.abort(new DOMException(`Timed out after ${timeoutMs}ms`, 'TimeoutError'));
  }, timeoutMs);

  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } catch (cause) {
    if (externalSignal?.aborted) {
      throw new LlmError('aborted', 'Request was aborted', { cause });
    }
    if (controller.signal.aborted) {
      throw new LlmError('timeout', `Request timed out after ${timeoutMs}ms`, { cause });
    }
    throw new LlmError('network', cause instanceof Error ? cause.message : 'Network error', {
      cause,
    });
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', forwardAbort);
  }
}

/**
 * Wrap a body stream with a stall watchdog: if no chunk arrives within
 * `idleMs`, the read fails with a timeout LlmError instead of hanging forever.
 * fetchWithTimeout only covers the headers phase; this guards everything after.
 */
export function withIdleTimeout(
  source: ReadableStream<Uint8Array>,
  idleMs: number,
): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const result = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              reject(new LlmError('timeout', `Stream stalled — no data received for ${idleMs}ms`));
            }, idleMs);
          }),
        ]);
        if (result.done) controller.close();
        else controller.enqueue(result.value);
      } catch (error) {
        // A cancelled pending read resolves as done, so this cannot leak a rejection.
        void reader.cancel().catch(() => {});
        controller.error(error);
      } finally {
        clearTimeout(timer);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}
