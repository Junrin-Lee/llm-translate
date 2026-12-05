import { endpointFor, normalizeBaseUrl } from './base-url';
import {
  type AdapterDeps,
  assertProbeBody,
  codeForBodyError,
  DEFAULT_TIMEOUT_MS,
  errorFromResponse,
  errorInBody,
  fetchWithTimeout,
  opencodeSessionHeader,
  STREAM_IDLE_TIMEOUT_MS,
  textWithTimeout,
  withIdleTimeout,
} from './http';
import { parseSse } from './sse';
import {
  type ChatRequest,
  type ChatResult,
  EmptyReplyError,
  LlmError,
  type ResolvedProfile,
  type TestResult,
  type TranslationClient,
} from './types';

type OpenAiUserContent =
  | string
  | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;

interface OpenAiBody {
  model: string;
  messages: Array<{ role: 'system' | 'user'; content: OpenAiUserContent }>;
  stream: boolean;
  temperature?: number;
  max_tokens?: number;
  max_completion_tokens?: number;
}

/**
 * Endpoint + model pairs that answered 400 to `max_tokens` with a pointer to
 * `max_completion_tokens` (OpenAI's o-series and gpt-5). Clients are built per
 * request, so the switch is remembered here for the life of the background
 * worker; pairs that never complain (older models, most gateways) keep the old name.
 */
const completionTokenModels = new Set<string>();

/** A TranslationClient speaking the OpenAI Chat Completions protocol. */
export function createOpenAiClient(
  profile: ResolvedProfile,
  deps: AdapterDeps = {},
): TranslationClient {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const base = normalizeBaseUrl(profile.baseUrl, 'openai');
  const timeoutMs = profile.params?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const idleMs = deps.idleMs ?? STREAM_IDLE_TIMEOUT_MS;
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    authorization: `Bearer ${profile.apiKey}`,
    ...opencodeSessionHeader(base, profile.id),
  };
  const capKey = (model: string) => `${base}|${model}`;

  function buildBody(req: ChatRequest, stream: boolean): OpenAiBody {
    const messages: OpenAiBody['messages'] = [];
    if (req.system) messages.push({ role: 'system', content: req.system });

    const userContent: OpenAiUserContent =
      req.images && req.images.length > 0
        ? [
            ...req.images.map((img) => ({
              type: 'image_url' as const,
              image_url: { url: `data:${img.mediaType};base64,${img.dataBase64}` },
            })),
            { type: 'text' as const, text: req.user },
          ]
        : req.user;
    messages.push({ role: 'user', content: userContent });

    const body: OpenAiBody = { model: req.model, messages, stream };
    const temperature = req.temperature ?? profile.params?.temperature;
    if (temperature !== undefined) body.temperature = temperature;
    const maxTokens = req.maxTokens ?? profile.params?.maxTokens;
    if (maxTokens !== undefined) {
      if (completionTokenModels.has(capKey(req.model))) body.max_completion_tokens = maxTokens;
      else body.max_tokens = maxTokens;
    }
    return body;
  }

  function send(body: OpenAiBody, signal?: AbortSignal): Promise<Response> {
    return fetchWithTimeout(
      fetchImpl,
      endpointFor(base, 'openai', 'chat'),
      { method: 'POST', headers, body: JSON.stringify(body) },
      timeoutMs,
      signal,
    );
  }

  async function postChat(body: OpenAiBody, signal?: AbortSignal): Promise<Response> {
    const res = await send(body, signal);
    if (res.status !== 400 || body.max_tokens === undefined) return res;
    const text = await textWithTimeout(res, idleMs);
    if (!text.includes('max_completion_tokens')) {
      // Not the rename complaint: hand the body back for errorFromResponse.
      return new Response(text, { status: res.status, headers: res.headers });
    }
    completionTokenModels.add(capKey(body.model));
    const { max_tokens, ...rest } = body;
    return send({ ...rest, max_completion_tokens: max_tokens }, signal);
  }

  async function stream(
    req: ChatRequest,
    onDelta: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<ChatResult> {
    const res = await postChat(buildBody(req, true), signal);
    if (!res.ok) throw await errorFromResponse(res, idleMs);
    if (!res.body) throw new LlmError('bad_response', 'Streaming response had no body');

    let text = '';
    for await (const ev of parseSse(withIdleTimeout(res.body, idleMs))) {
      if (ev.data === '[DONE]') break;
      let json: unknown;
      try {
        json = JSON.parse(ev.data);
      } catch {
        // A non-JSON error frame still carries the failure signal.
        if (ev.event === 'error') throw new LlmError(codeForBodyError(ev.data), ev.data);
        continue; // ignore keep-alive / non-JSON frames
      }
      // Gateways and providers report failures inside a 200 stream as an
      // `event: error` frame and/or an `error` payload — surface, don't swallow.
      const errBlock = (json as { error?: { message?: unknown } | string })?.error;
      if (ev.event === 'error' || errBlock !== undefined) {
        const message =
          typeof errBlock === 'string'
            ? errBlock
            : typeof errBlock?.message === 'string'
              ? errBlock.message
              : 'Provider reported a stream error';
        // Classified the way an error in a 200 body is; an `event: error` frame
        // without an `error` field may carry its type/code at the top level.
        throw new LlmError(codeForBodyError(errBlock ?? json), message);
      }
      const delta = (json as { choices?: Array<{ delta?: { content?: unknown } }> })?.choices?.[0]
        ?.delta?.content;
      if (typeof delta === 'string' && delta.length > 0) {
        text += delta;
        onDelta(delta);
      }
    }
    // A stream that closes without producing anything is a failure for a
    // translator, not an empty success (silent-close gateways end up here).
    if (text === '') throw new LlmError('bad_response', 'The stream ended without any content');
    return { text };
  }

  async function complete(req: ChatRequest, signal?: AbortSignal): Promise<ChatResult> {
    const res = await postChat(buildBody(req, false), signal);
    if (!res.ok) throw await errorFromResponse(res, idleMs);

    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    // An error reported in a 200 body is a failure, not a reply without content.
    const failure = errorInBody(json);
    if (failure) throw failure;
    const content = json?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') {
      throw new EmptyReplyError('Response contained no message content');
    }
    const usage = json.usage
      ? {
          inputTokens: json.usage.prompt_tokens ?? 0,
          outputTokens: json.usage.completion_tokens ?? 0,
        }
      : undefined;
    return { text: content, usage };
  }

  async function listModels(): Promise<string[]> {
    const res = await fetchWithTimeout(
      fetchImpl,
      endpointFor(base, 'openai', 'models'),
      { method: 'GET', headers },
      timeoutMs,
    );
    if (!res.ok) throw await errorFromResponse(res, idleMs);
    const json = (await res.json()) as { data?: Array<{ id?: unknown }> };
    if (!Array.isArray(json?.data)) return [];
    return json.data.map((m) => m?.id).filter((id): id is string => typeof id === 'string');
  }

  async function testConnection(): Promise<TestResult> {
    const start = Date.now();
    try {
      // Checks reachability, auth and the model id — not the reply: see assertProbeBody.
      const res = await postChat(
        buildBody({ system: '', user: 'ping', model: profile.model, maxTokens: 1 }, false),
      );
      if (!res.ok) throw await errorFromResponse(res, idleMs);
      await assertProbeBody(res, idleMs);
      return { ok: true, latencyMs: Date.now() - start };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof LlmError ? error : new LlmError('network', String(error)),
      };
    }
  }

  return { stream, complete, listModels, testConnection };
}
