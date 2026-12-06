import { describe, expect, it } from 'vitest';
import { createClient } from '@/llm/client';
import { STREAM_BODY_RECORD_LIMIT } from '@/llm/http';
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
    // A broad type travels with a numeric status: the status decides. Only an
    // explicit permanent kind (spent quota) outranks it.
    [
      'openai',
      'api_error with status 401',
      'auth',
      1,
      { error: { type: 'api_error', code: 401, message: 'no auth' } },
    ],
    [
      'openai',
      'invalid_request_error with status 429',
      'rate_limit',
      3,
      { error: { type: 'invalid_request_error', code: 429, message: 'slow down' } },
    ],
    [
      'openai',
      'invalid_request_error with status "503"',
      'server',
      3,
      { error: { type: 'invalid_request_error', code: '503', message: 'busy' } },
    ],
    [
      'anthropic',
      'api_error with status 401',
      'auth',
      1,
      { type: 'error', error: { type: 'api_error', code: 401, message: 'no auth' } },
    ],
    [
      'openai',
      'insufficient_quota with status 429',
      'bad_response',
      1,
      { error: { type: 'insufficient_quota', code: 429, message: 'quota' } },
    ],
    // Only a number or a string of digits is a status; anything else in
    // `code` is an unknown error, not retried.
    ['openai', 'code [503]', 'bad_response', 1, { error: { code: [503], message: 'busy' } }],
    [
      'openai',
      'a code object without toString',
      'bad_response',
      1,
      { error: { code: { toString: null }, message: 'odd' } },
    ],
    ['openai', 'code " 503"', 'bad_response', 1, { error: { code: ' 503', message: 'busy' } }],
    // A null `error` beside a 4xx/5xx top-level status: the status marks the
    // failure and decides its kind, as it does in a stream frame.
    [
      'anthropic',
      'a top-level status 503 beside a null error',
      'server',
      3,
      { error: null, code: 503, message: 'fixture unavailable' },
    ],
    [
      'openai',
      'a top-level status 503 beside a null error',
      'server',
      3,
      { error: null, code: 503, message: 'fixture unavailable' },
    ],
    [
      'anthropic',
      'a top-level status 401 beside a null error',
      'auth',
      1,
      { error: null, code: 401, message: 'no auth' },
    ],
    [
      'openai',
      'a top-level status 401 beside a null error',
      'auth',
      1,
      { error: null, code: 401, message: 'no auth' },
    ],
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

  // An error frame inside a 200 stream is classified like an error in a 200
  // body: only overload and rate limits are worth another try.
  it.each([
    [
      'openai',
      'quota used up',
      'bad_response',
      1,
      'data: {"error":{"type":"insufficient_quota","code":"insufficient_quota","message":"quota"}}\n\n',
    ],
    [
      'openai',
      'an invalid key (event: error)',
      'auth',
      1,
      'event: error\ndata: {"error":{"type":"invalid_request_error","code":"invalid_api_key","message":"bad key"}}\n\n',
    ],
    [
      'openai',
      'an invalid request',
      'bad_response',
      1,
      'data: {"error":{"type":"invalid_request_error","message":"bad param"}}\n\n',
    ],
    [
      'openai',
      'an unrecognised message',
      'bad_response',
      1,
      'event: error\ndata: {"error":{"message":"No endpoints found"}}\n\n',
    ],
    ['openai', 'a non-JSON frame', 'bad_response', 1, 'event: error\ndata: upstream broke\n\n'],
    [
      'openai',
      'a rate limit',
      'rate_limit',
      3,
      'data: {"error":{"type":"requests","code":"rate_limit_exceeded","message":"slow down"}}\n\n',
    ],
    [
      'openai',
      'a gateway status 503',
      'server',
      3,
      'event: error\ndata: {"error":{"code":503,"message":"busy"}}\n\n',
    ],
    [
      'anthropic',
      'overload',
      'server',
      3,
      'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n',
    ],
    [
      'anthropic',
      'a rate limit',
      'rate_limit',
      3,
      'event: error\ndata: {"type":"error","error":{"type":"rate_limit_error","message":"slow"}}\n\n',
    ],
    [
      'anthropic',
      'an auth failure',
      'auth',
      1,
      'event: error\ndata: {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}\n\n',
    ],
    [
      'anthropic',
      'spent credit',
      'bad_response',
      1,
      'event: error\ndata: {"type":"error","error":{"type":"billing_error","message":"credit balance too low"}}\n\n',
    ],
    [
      'anthropic',
      'an invalid request',
      'bad_response',
      1,
      'event: error\ndata: {"type":"error","error":{"type":"invalid_request_error","message":"bad"}}\n\n',
    ],
    ['anthropic', 'no detail', 'bad_response', 1, 'data: {"type":"error"}\n\n'],
    ['anthropic', 'a non-JSON frame', 'bad_response', 1, 'event: error\ndata: upstream broke\n\n'],
    [
      'openai',
      'api_error with status 401',
      'auth',
      1,
      'event: error\ndata: {"error":{"type":"api_error","code":401,"message":"no auth"}}\n\n',
    ],
    [
      'openai',
      'invalid_request_error with status 429',
      'rate_limit',
      3,
      'data: {"error":{"type":"invalid_request_error","code":429,"message":"slow down"}}\n\n',
    ],
    [
      'openai',
      'invalid_request_error with status "503"',
      'server',
      3,
      'event: error\ndata: {"error":{"type":"invalid_request_error","code":"503","message":"busy"}}\n\n',
    ],
    [
      'anthropic',
      'api_error with status 401',
      'auth',
      1,
      'event: error\ndata: {"type":"error","error":{"type":"api_error","code":401,"message":"no auth"}}\n\n',
    ],
    [
      'openai',
      'insufficient_quota with status 429',
      'bad_response',
      1,
      'data: {"error":{"type":"insufficient_quota","code":429,"message":"quota"}}\n\n',
    ],
    [
      'openai',
      'code [503]',
      'bad_response',
      1,
      'event: error\ndata: {"error":{"code":[503],"message":"busy"}}\n\n',
    ],
    [
      'openai',
      'a code object without toString',
      'bad_response',
      1,
      'event: error\ndata: {"error":{"code":{"toString":null},"message":"odd"}}\n\n',
    ],
    // Compatible gateways: the error alone, with no `type: error` or event
    // name, and a status at the top level of an `event: error` frame. Both
    // protocols read the same fields, the way a 200 body is read.
    [
      'anthropic',
      'an error field alone',
      'server',
      3,
      'data: {"error":{"type":"overloaded_error","message":"Overloaded"}}\n\n',
    ],
    [
      'openai',
      'an error field alone',
      'server',
      3,
      'data: {"error":{"type":"overloaded_error","message":"Overloaded"}}\n\n',
    ],
    ['anthropic', 'a top-level status 503', 'server', 3, 'event: error\ndata: {"code":503}\n\n'],
    ['openai', 'a top-level status 503', 'server', 3, 'event: error\ndata: {"code":503}\n\n'],
    [
      'anthropic',
      'a top-level status 401 beside a string error',
      'auth',
      1,
      'event: error\ndata: {"error":"no auth","code":401}\n\n',
    ],
    [
      'openai',
      'a top-level status 401 beside a string error',
      'auth',
      1,
      'event: error\ndata: {"error":"no auth","code":401}\n\n',
    ],
    // No event name and a null `error`: the top-level status alone marks it.
    [
      'anthropic',
      'a top-level status 503 beside a null error',
      'server',
      3,
      'data: {"error":null,"code":503,"message":"fixture unavailable"}\n\n',
    ],
    [
      'openai',
      'a top-level status 503 beside a null error',
      'server',
      3,
      'data: {"error":null,"code":503,"message":"fixture unavailable"}\n\n',
    ],
  ] as const)('a %s stream carrying %s fails as %s after %i call(s)', async (protocol, _label, code, calls, frame) => {
    const fetchImpl = recordingFetch(() => sseResponse([': keepalive\n\n', frame]));
    const sleeps: number[] = [];
    const client = createClient(protocol === 'openai' ? openai : anthropic, {
      fetchImpl,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    await expect(client.stream(req, () => {})).rejects.toMatchObject({ code });
    expect(fetchImpl.calls).toHaveLength(calls);
    expect(sleeps).toEqual(calls === 3 ? [500, 1000] : []);
  });

  // Once text has been handed on, a retry would repeat it: even a retryable
  // error then surfaces as it is.
  it.each([
    [
      'openai',
      [
        'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n',
        'data: {"error":{"type":"server_error","message":"busy"}}\n\n',
      ],
    ],
    [
      'anthropic',
      [
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}\n\n',
        'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n',
      ],
    ],
    // A gateway that sends only the error field, then closes: the partial
    // text is not a translation.
    [
      'anthropic',
      [
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}\n\n',
        'data: {"error":{"type":"overloaded_error","message":"Overloaded"}}\n\n',
      ],
    ],
    [
      'anthropic',
      [
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}\n\n',
        'event: error\ndata: {"code":503}\n\n',
      ],
    ],
    [
      'openai',
      [
        'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n',
        'event: error\ndata: {"code":503}\n\n',
      ],
    ],
    [
      'anthropic',
      [
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}\n\n',
        'data: {"error":null,"code":503,"message":"fixture unavailable"}\n\n',
      ],
    ],
    [
      'openai',
      [
        'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n',
        'data: {"error":null,"code":503,"message":"fixture unavailable"}\n\n',
      ],
    ],
  ] as const)('a %s stream that fails after emitting text is not retried', async (protocol, chunks) => {
    const fetchImpl = recordingFetch(() => sseResponse([...chunks]));
    const client = createClient(protocol === 'openai' ? openai : anthropic, {
      fetchImpl,
      sleep: noSleep,
    });
    const deltas: string[] = [];
    await expect(client.stream(req, (d) => deltas.push(d))).rejects.toMatchObject({
      code: 'server',
    });
    expect(deltas).toEqual(['hi']);
    expect(fetchImpl.calls).toHaveLength(1);
  });

  // A gateway's diagnosis often sits at the end of a long message: the
  // stream and the 200 body both hand on the whole of it.
  const longDetail = `${'x'.repeat(301)} UPSTREAM_CAUSE=fixture`;
  it.each([
    [
      'openai',
      'an error object',
      `data: ${JSON.stringify({ error: { message: longDetail } })}\n\n`,
    ],
    [
      'anthropic',
      'an error object',
      `event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: longDetail } })}\n\n`,
    ],
    [
      'openai',
      'a top-level status',
      `data: ${JSON.stringify({ error: null, code: 400, message: longDetail })}\n\n`,
    ],
  ] as const)('a %s stream error in %s keeps its whole message', async (protocol, _label, frame) => {
    const fetchImpl = recordingFetch(() => sseResponse([frame]));
    const client = createClient(protocol === 'openai' ? openai : anthropic, {
      fetchImpl,
      sleep: noSleep,
    });
    await expect(client.stream(req, () => {})).rejects.toMatchObject({ message: longDetail });
  });

  it.each([
    ['openai', { error: { message: longDetail } }],
    ['anthropic', { type: 'error', error: { type: 'invalid_request_error', message: longDetail } }],
    ['openai', { error: null, code: 400, message: longDetail }],
    ['anthropic', { error: null, code: 400, message: longDetail }],
  ] as const)('a %s 200 error body keeps its whole message', async (protocol, body) => {
    const fetchImpl = recordingFetch(() => jsonResponse(body));
    const client = createClient(protocol === 'openai' ? openai : anthropic, {
      fetchImpl,
      sleep: noSleep,
    });
    await expect(client.complete(req)).rejects.toMatchObject({ message: longDetail });
  });

  // A null `error` without a 4xx/5xx top-level status is an ordinary reply.
  it.each([
    ['openai', { choices: [{ message: { content: 'hi there' } }], error: null }],
    ['openai', { choices: [{ message: { content: 'hi there' } }], error: null, code: 200 }],
    ['anthropic', { content: [{ type: 'text', text: 'hi there' }], error: null }],
    ['anthropic', { content: [{ type: 'text', text: 'hi there' }], error: null, code: 0 }],
  ] as const)('a %s 200 body with a null error succeeds', async (protocol, body) => {
    const fetchImpl = recordingFetch(() => jsonResponse(body));
    const client = createClient(protocol === 'openai' ? openai : anthropic, {
      fetchImpl,
      sleep: noSleep,
    });
    await expect(client.complete(req)).resolves.toMatchObject({ text: 'hi there' });
    expect(fetchImpl.calls).toHaveLength(1);
  });

  // A gateway may answer a streaming request with a plain 200 JSON body
  // instead of SSE. An error in it is read the way a 200 body's is, with the
  // same retries; any other JSON body still ends as a stream without content.
  const overloaded = { error: null, code: 503, message: 'upstream overloaded' };
  const noAuth = { error: null, code: 401, message: 'no auth' };
  const noContent = 'The stream ended without any content';
  it.each([
    ['openai', 'a top-level 503', 'server', 3, 'upstream overloaded', overloaded],
    ['anthropic', 'a top-level 503', 'server', 3, 'upstream overloaded', overloaded],
    ['openai', 'a top-level 401', 'auth', 1, 'no auth', noAuth],
    ['anthropic', 'a top-level 401', 'auth', 1, 'no auth', noAuth],
    [
      'openai',
      'no error',
      'bad_response',
      1,
      noContent,
      { choices: [{ message: { content: 'hi' } }] },
    ],
    [
      'anthropic',
      'no error',
      'bad_response',
      1,
      noContent,
      { content: [{ type: 'text', text: 'hi' }] },
    ],
  ] as const)('a %s stream answered by a JSON body with %s fails as %s after %i call(s)', async (protocol, _label, code, calls, message, body) => {
    const fetchImpl = recordingFetch(() => jsonResponse(body));
    const sleeps: number[] = [];
    const client = createClient(protocol === 'openai' ? openai : anthropic, {
      fetchImpl,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    const deltas: string[] = [];
    await expect(client.stream(req, (d) => deltas.push(d))).rejects.toMatchObject({
      code,
      message,
    });
    expect(deltas).toEqual([]);
    expect(fetchImpl.calls).toHaveLength(calls);
    expect(sleeps).toEqual(calls === 3 ? [500, 1000] : []);
  });

  // Some gateways put `error: null` on every frame: that is not a failure.
  it.each([
    [
      'openai',
      [
        'data: {"choices":[{"delta":{"content":"hi"}}],"error":null}\n\n',
        'data: {"choices":[{"delta":{"content":" there"}}],"error":null}\n\n',
        'data: [DONE]\n\n',
      ],
    ],
    [
      'anthropic',
      [
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"},"error":null}\n\n',
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":" there"},"error":null}\n\n',
        'data: {"type":"message_stop"}\n\n',
      ],
    ],
  ] as const)('a %s stream whose deltas carry a null error succeeds', async (protocol, chunks) => {
    const fetchImpl = recordingFetch(() => sseResponse([...chunks]));
    const client = createClient(protocol === 'openai' ? openai : anthropic, {
      fetchImpl,
      sleep: noSleep,
    });
    const deltas: string[] = [];
    await expect(client.stream(req, (d) => deltas.push(d))).resolves.toEqual({ text: 'hi there' });
    expect(deltas).toEqual(['hi', ' there']);
    expect(fetchImpl.calls).toHaveLength(1);
  });
});

// A plain JSON body answering a stream request is read for an error only when
// all of it was kept: no larger than the record limit, and read to the end.
// How the body is split into chunks must not change the verdict.
describe('createClient.stream over a plain JSON body near the record limit', () => {
  const encoder = new TextEncoder();
  const LIMIT = STREAM_BODY_RECORD_LIMIT;
  const noContent = 'The stream ended without any content';

  function bytesResponse(chunks: Uint8Array[]): Response {
    const queue = chunks.filter((chunk) => chunk.length > 0);
    return new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          const chunk = queue.shift();
          if (chunk) controller.enqueue(chunk);
          else controller.close();
        },
      }),
      { headers: { 'content-type': 'application/json' } },
    );
  }

  /** A top-level 503 body padded to exactly `size` bytes. */
  function overloadedBody(size: number): Uint8Array {
    const shell = (pad: string) =>
      JSON.stringify({ error: null, code: 503, message: 'upstream overloaded', pad });
    const bytes = encoder.encode(shell('x'.repeat(size - encoder.encode(shell('')).length)));
    expect(bytes.length).toBe(size);
    return bytes;
  }

  function inPieces(body: Uint8Array, size: number): Uint8Array[] {
    const pieces: Uint8Array[] = [];
    for (let at = 0; at < body.length; at += size) pieces.push(body.subarray(at, at + size));
    return pieces;
  }

  const chunkings: Array<[string, (body: Uint8Array) => Uint8Array[]]> = [
    ['in one chunk', (body) => [body]],
    ['split at the limit', (body) => [body.subarray(0, LIMIT), body.subarray(LIMIT)]],
    [
      'split one byte past the limit',
      (body) => [body.subarray(0, LIMIT + 1), body.subarray(LIMIT + 1)],
    ],
    ['in 1 KiB chunks', (body) => inPieces(body, 1024)],
  ];

  async function run(protocol: 'openai' | 'anthropic', chunks: Uint8Array[]) {
    const fetchImpl = recordingFetch(() => bytesResponse(chunks));
    const client = createClient(protocol === 'openai' ? openai : anthropic, {
      fetchImpl,
      sleep: noSleep,
    });
    const deltas: string[] = [];
    const error = await client
      .stream(req, (d) => deltas.push(d))
      .then(
        () => undefined,
        (e: { code: string; message: string }) => ({ code: e.code, message: e.message }),
      );
    return { error, calls: fetchImpl.calls.length, deltas };
  }

  const protocols = ['openai', 'anthropic'] as const;
  const cases = protocols.flatMap((protocol) =>
    [LIMIT, LIMIT + 1, LIMIT + 2].flatMap((size) =>
      chunkings.map(([label, split]) => [protocol, size, label, split] as const),
    ),
  );

  it.each(
    cases,
  )('a %s stream answered by a %i-byte 503 body %s', async (protocol, size, _label, split) => {
    const outcome = await run(protocol, split(overloadedBody(size)));
    expect(outcome).toEqual(
      size <= LIMIT
        ? { error: { code: 'server', message: 'upstream overloaded' }, calls: 3, deltas: [] }
        : { error: { code: 'bad_response', message: noContent }, calls: 1, deltas: [] },
    );
  });

  it.each(
    protocols,
  )('a %s stream does not read a valid JSON prefix past the limit', async (protocol) => {
    const outcome = await run(protocol, [overloadedBody(LIMIT + 1), encoder.encode('x')]);
    expect(outcome).toEqual({
      error: { code: 'bad_response', message: noContent },
      calls: 1,
      deltas: [],
    });
  });

  it.each(
    protocols,
  )('a %s stream flushes the decoder before reading the body', async (protocol) => {
    const outcome = await run(protocol, [overloadedBody(100), new Uint8Array([0xe4])]);
    expect(outcome).toEqual({
      error: { code: 'bad_response', message: noContent },
      calls: 1,
      deltas: [],
    });
  });

  it.each(protocols)('a %s stream decodes a character split across chunks', async (protocol) => {
    const body = encoder.encode(JSON.stringify({ code: 401, message: '无权限' }));
    const cut = body.indexOf(0xe6) + 1;
    const outcome = await run(protocol, [body.subarray(0, cut), body.subarray(cut)]);
    expect(outcome).toEqual({ error: { code: 'auth', message: '无权限' }, calls: 1, deltas: [] });
  });
});

// Recording the body must not read ahead of the SSE parser: after the end
// frame, a connection kept open with keep-alives is read no further than the
// parser itself reads, so the idle watchdog has nothing left to cancel.
describe('createClient.stream reads the body only on demand', () => {
  const frames = {
    openai: 'data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n',
    anthropic:
      'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}\n\ndata: {"type":"message_stop"}\n\n',
  } as const;

  it.each([
    'openai',
    'anthropic',
  ] as const)('a %s stream left open after its end frame is read twice', async (protocol) => {
    const encoder = new TextEncoder();
    let pulls = 0;
    let cancels = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls += 1;
          if (pulls === 1) controller.enqueue(encoder.encode(frames[protocol]));
          else if (pulls === 2) controller.enqueue(encoder.encode(': keep-alive\n\n'));
          // Later reads wait: the connection stays open.
        },
        cancel() {
          cancels += 1;
        },
      },
      { highWaterMark: 0 },
    );
    const fetchImpl = recordingFetch(() => new Response(body));
    const client = createClient(protocol === 'openai' ? openai : anthropic, {
      fetchImpl,
      sleep: noSleep,
      idleMs: 30,
    });
    await expect(client.stream(req, () => {})).resolves.toEqual({ text: 'hi' });
    await new Promise((resolve) => setTimeout(resolve, 70));
    expect({ pulls, cancels }).toEqual({ pulls: 2, cancels: 0 });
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
