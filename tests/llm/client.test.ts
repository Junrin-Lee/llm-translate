import { describe, expect, it } from 'vitest';
import { createClient } from '@/llm/client';
import type { ResolvedProfile } from '@/llm/types';
import { jsonResponse, recordingFetch, sseResponse } from '../helpers';

const openai: ResolvedProfile = {
  id: 'o',
  name: 'o',
  protocol: 'openai',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: 'sk',
  model: 'gpt-4o-mini',
};
const anthropic: ResolvedProfile = {
  id: 'a',
  name: 'a',
  protocol: 'anthropic',
  baseUrl: 'https://api.anthropic.com',
  apiKey: 'ak',
  model: 'claude-3-5-sonnet-latest',
};
const req = { system: 'S', user: 'u', model: 'm' } as const;
const noSleep = async () => {};

describe('createClient dispatch', () => {
  it('routes openai profiles to the chat completions endpoint', async () => {
    const fetchImpl = recordingFetch(() =>
      jsonResponse({ choices: [{ message: { content: 'x' } }] }),
    );
    await createClient(openai, { fetchImpl, sleep: noSleep }).complete(req);
    expect(fetchImpl.calls[0].url).toBe('https://api.openai.com/v1/chat/completions');
  });

  it('routes anthropic profiles to the messages endpoint', async () => {
    const fetchImpl = recordingFetch(() =>
      jsonResponse({ content: [{ type: 'text', text: 'x' }] }),
    );
    await createClient(anthropic, { fetchImpl, sleep: noSleep }).complete(req);
    expect(fetchImpl.calls[0].url).toBe('https://api.anthropic.com/v1/messages');
  });
});

describe('createClient retry', () => {
  it('retries on 429 and succeeds, waiting Retry-After between attempts', async () => {
    let n = 0;
    const fetchImpl = recordingFetch(() => {
      n += 1;
      return n <= 2
        ? jsonResponse({ error: { message: 'slow' } }, 429, { 'retry-after': '1' })
        : jsonResponse({ choices: [{ message: { content: 'ok' } }] });
    });
    const sleeps: number[] = [];
    const client = createClient(openai, {
      fetchImpl,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    const result = await client.complete(req);
    expect(result.text).toBe('ok');
    expect(fetchImpl.calls).toHaveLength(3);
    expect(sleeps).toEqual([1000, 1000]);
  });

  it('retries 5xx with exponential backoff', async () => {
    let n = 0;
    const fetchImpl = recordingFetch(() => {
      n += 1;
      return n <= 2
        ? jsonResponse({}, 500)
        : jsonResponse({ choices: [{ message: { content: 'ok' } }] });
    });
    const sleeps: number[] = [];
    await createClient(openai, {
      fetchImpl,
      baseDelayMs: 100,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    }).complete(req);
    expect(sleeps).toEqual([100, 200]);
  });

  it('gives up after maxRetries and throws the last error', async () => {
    const fetchImpl = recordingFetch(() => jsonResponse({}, 500));
    const client = createClient(openai, { fetchImpl, maxRetries: 2, sleep: noSleep });
    await expect(client.complete(req)).rejects.toMatchObject({ code: 'server' });
    expect(fetchImpl.calls).toHaveLength(3); // initial + 2 retries
  });

  it('does not retry non-retryable errors like auth', async () => {
    const fetchImpl = recordingFetch(() => jsonResponse({}, 401));
    const client = createClient(openai, { fetchImpl, sleep: noSleep });
    await expect(client.complete(req)).rejects.toMatchObject({ code: 'auth' });
    expect(fetchImpl.calls).toHaveLength(1);
  });

  // Compatible gateways report failures inside a 200 body. Only the transient
  // ones (overload, rate limit) are worth another try; the rest fail at once,
  // as their HTTP counterparts (401/403, 400, 404) do.
  it.each([
    [
      'openai',
      'auth (invalid key)',
      'auth',
      1,
      { error: { message: 'bad key', type: 'invalid_request_error', code: 'invalid_api_key' } },
    ],
    [
      'anthropic',
      'auth',
      'auth',
      1,
      { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } },
    ],
    [
      'anthropic',
      'permission',
      'auth',
      1,
      { type: 'error', error: { type: 'permission_error', message: 'no access' } },
    ],
    [
      'openai',
      'quota used up',
      'bad_response',
      1,
      { error: { message: 'quota', type: 'insufficient_quota', code: 'insufficient_quota' } },
    ],
    [
      'anthropic',
      'billing',
      'bad_response',
      1,
      { type: 'error', error: { type: 'billing_error', message: 'credit balance too low' } },
    ],
    [
      'openai',
      'invalid request',
      'bad_response',
      1,
      { error: { message: 'bad param', type: 'invalid_request_error', code: null } },
    ],
    [
      'anthropic',
      'model not found',
      'not_found',
      1,
      { type: 'error', error: { type: 'not_found_error', message: 'model: x' } },
    ],
    ['openai', 'unrecognised', 'bad_response', 1, { error: 'upstream timeout' }],
    ['anthropic', 'no detail', 'bad_response', 1, { type: 'error' }],
    ['openai', 'gateway status 401', 'auth', 1, { error: { code: 401, message: 'no auth' } }],
    [
      'anthropic',
      'overloaded',
      'server',
      3,
      { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } },
    ],
    [
      'openai',
      'rate limited',
      'rate_limit',
      3,
      { error: { message: 'slow down', type: 'requests', code: 'rate_limit_exceeded' } },
    ],
    ['openai', 'gateway status 503', 'server', 3, { error: { code: 503, message: 'busy' } }],
  ] as const)('a %s 200 carrying %s fails as %s after %i call(s)', async (protocol, _label, code, calls, body) => {
    const fetchImpl = recordingFetch(() => jsonResponse(body));
    const sleeps: number[] = [];
    const client = createClient(protocol === 'openai' ? openai : anthropic, {
      fetchImpl,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    await expect(client.complete(req)).rejects.toMatchObject({ code });
    expect(fetchImpl.calls).toHaveLength(calls);
    expect(sleeps).toEqual(calls === 3 ? [500, 1000] : []);
  });

  it('retries a stream that fails before emitting any delta', async () => {
    let n = 0;
    const fetchImpl = recordingFetch(() => {
      n += 1;
      return n <= 1
        ? jsonResponse({}, 503)
        : sseResponse(['data: {"choices":[{"delta":{"content":"hi"}}]}\n\n', 'data: [DONE]\n\n']);
    });
    const client = createClient(openai, { fetchImpl, sleep: noSleep });
    const deltas: string[] = [];
    const result = await client.stream(req, (d) => deltas.push(d));
    expect(result.text).toBe('hi');
    expect(deltas).toEqual(['hi']);
    expect(fetchImpl.calls).toHaveLength(2);
  });
});

describe('createClient.listModels', () => {
  it('returns model ids on success', async () => {
    const fetchImpl = recordingFetch(() => jsonResponse({ data: [{ id: 'gpt-4o' }] }));
    const client = createClient(openai, { fetchImpl, sleep: noSleep });
    expect(await client.listModels()).toEqual(['gpt-4o']);
  });

  it('returns an empty array when the endpoint genuinely has no models', async () => {
    const fetchImpl = recordingFetch(() => jsonResponse({ data: [] }));
    const client = createClient(openai, { fetchImpl, sleep: noSleep });
    expect(await client.listModels()).toEqual([]);
  });

  // An empty list used to stand in for every failure, so a dead key surfaced in the
  // options page as "no models returned, enter the model name manually" (ADR-0007).
  it('throws on an auth failure instead of pretending there are no models', async () => {
    const fetchImpl = recordingFetch(() => jsonResponse({}, 401));
    const client = createClient(openai, { fetchImpl, maxRetries: 0, sleep: noSleep });
    await expect(client.listModels()).rejects.toMatchObject({ code: 'auth' });
  });

  it('throws on a gateway error too', async () => {
    const fetchImpl = recordingFetch(() => jsonResponse({}, 500));
    const client = createClient(openai, { fetchImpl, maxRetries: 0, sleep: noSleep });
    await expect(client.listModels()).rejects.toMatchObject({ code: 'server' });
  });
});
