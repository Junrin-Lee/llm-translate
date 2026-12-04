import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

// A tiny stand-in for an LLM provider: speaks both the OpenAI and Anthropic
// wire formats (streaming + non-streaming), lists models, and serves the test
// fixtures — so E2E runs fully offline and deterministically.

const DIR = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.MOCK_PORT ?? 8787);
const SENTINEL = '[[MT]]';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
  'access-control-allow-headers': '*',
};

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
    });
    req.on('end', () => resolve(data));
  });
}

/**
 * If the prompt is an @@n@@-encoded page batch, echo every marker back with a
 * translated body so the extension's decodeBatch maps it 1:1. Null otherwise.
 */
function translateBatch(text) {
  const marker = /@@(\d+)@@/g;
  const matches = [...text.matchAll(marker)];
  if (matches.length === 0) return null;
  const parts = matches.map((m, i) => {
    const start = m.index + m[0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : text.length;
    const body = text.slice(start, end).trim();
    return `@@${m[1]}@@\n${SENTINEL} ${body}`;
  });
  return parts.join('\n\n');
}

/** Search requests seen per selected text, so specs can assert none were repeated. */
const searchCounts = new Map();

/** Deterministic "translation" for a given system + user prompt. */
function responseText(system, user) {
  const batch = translateBatch(user);
  if (batch) return batch;
  if (/search assistant/i.test(system)) {
    searchCounts.set(user.trim(), (searchCounts.get(user.trim()) ?? 0) + 1);
    // Markdown with a source link, as a web-enabled model would answer.
    return `**${SENTINEL} ${user.trim()}**\n\n- [Mock source](https://example.com/source)`;
  }
  if (/dictionary|JSON object/i.test(system)) {
    return JSON.stringify({
      word: user.trim().slice(0, 40),
      phonetic: '/mɒk/',
      senses: [{ pos: 'n.', meaning: `${SENTINEL} 释义` }],
      examples: [`${SENTINEL} example sentence`],
    });
  }
  return `${SENTINEL} ${user.trim()}`;
}

/**
 * Model ids that make a non-streaming call misbehave the way real providers do,
 * so the settings page's "Test model" verdict is covered end to end.
 * - mock-reasoning: a thinking model that spends a 1-token budget on reasoning
 *   and replies 200 with no text content.
 * - mock-error-200: a gateway that reports a failure inside a 200 body.
 * - mock-o-series: like OpenAI's o-series / gpt-5, rejects `max_tokens` with a
 *   400 naming `max_completion_tokens`, then reasons through a tiny budget.
 */
function probeQuirk(model, protocol) {
  if (model === 'mock-o-series' && protocol === 'openai') {
    return {
      choices: [{ message: { role: 'assistant', content: '' }, finish_reason: 'length' }],
    };
  }
  if (model === 'mock-error-200') {
    return protocol === 'anthropic'
      ? { type: 'error', error: { type: 'not_found_error', message: 'mock: no such model' } }
      : { error: { message: 'mock: no such model' } };
  }
  if (model === 'mock-reasoning') {
    return protocol === 'anthropic'
      ? { type: 'message', stop_reason: 'max_tokens', content: null }
      : {
          choices: [
            {
              message: { role: 'assistant', content: null, reasoning_content: 'Hmm' },
              finish_reason: 'length',
            },
          ],
        };
  }
  return null;
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', ...CORS });
  res.end(JSON.stringify(body));
}

/** OpenAI-style SSE: split the text into two delta frames, then [DONE]. */
function streamOpenAi(res, text) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', ...CORS });
  const mid = Math.ceil(text.length / 2);
  for (const content of [text.slice(0, mid), text.slice(mid)]) {
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
  }
  res.write('data: [DONE]\n\n');
  res.end();
}

/** Anthropic-style SSE: text_delta blocks, then message_stop. */
function streamAnthropic(res, text) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', ...CORS });
  const mid = Math.ceil(text.length / 2);
  for (const chunk of [text.slice(0, mid), text.slice(mid)]) {
    const frame = { type: 'content_block_delta', delta: { type: 'text_delta', text: chunk } };
    res.write(`data: ${JSON.stringify(frame)}\n\n`);
  }
  res.write(`data: ${JSON.stringify({ type: 'message_stop' })}\n\n`);
  res.end();
}

// Fixtures are mostly HTML; the video fixture also needs its clip and its
// WebVTT served with media types Chromium will accept for <video> and <track>.
const FIXTURE_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
  '.webm': 'video/webm',
};

/**
 * The byte span a single `Range: bytes=…` header asks for, clamped to the file;
 * null for no (or a multi-part) range, 'invalid' for one past the end.
 */
function byteRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!match || (match[1] === '' && match[2] === '')) return null;
  const start = match[1] === '' ? Math.max(0, size - Number(match[2])) : Number(match[1]);
  const end = match[1] === '' || match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  return start > end ? 'invalid' : { start, end };
}

function serveFixture(req, res, pathname) {
  const name = normalize(pathname.replace(/^\/fixtures\//, '')).replace(/^(\.\.(\/|\\|$))+/, '');
  try {
    const body = readFileSync(join(DIR, 'fixtures', name));
    const type = FIXTURE_TYPES[extname(name)] ?? 'application/octet-stream';
    // Byte ranges make the clip seekable: without them Chromium reports
    // seekable = [0, 0] and ignores every currentTime change.
    const range = byteRange(req.headers.range, body.length);
    if (range === 'invalid') {
      res.writeHead(416, { 'content-range': `bytes */${body.length}`, ...CORS });
      res.end();
      return;
    }
    if (range) {
      res.writeHead(206, {
        'content-type': type,
        'accept-ranges': 'bytes',
        'content-range': `bytes ${range.start}-${range.end}/${body.length}`,
        ...CORS,
      });
      res.end(body.subarray(range.start, range.end + 1));
      return;
    }
    res.writeHead(200, { 'content-type': type, 'accept-ranges': 'bytes', ...CORS });
    res.end(body);
  } catch {
    res.writeHead(404, CORS);
    res.end('not found');
  }
}

const server = createServer(async (req, res) => {
  const method = req.method ?? 'GET';
  const { pathname } = new URL(req.url ?? '/', `http://localhost:${PORT}`);

  if (method === 'OPTIONS') {
    res.writeHead(204, CORS);
    res.end();
    return;
  }
  if (pathname === '/health') {
    res.writeHead(200, CORS);
    res.end('ok');
    return;
  }
  if (method === 'GET' && pathname === '/stats/search') {
    const text = new URL(req.url ?? '/', `http://localhost:${PORT}`).searchParams.get('text');
    sendJson(res, 200, { count: searchCounts.get(text ?? '') ?? 0 });
    return;
  }
  if (method === 'GET' && pathname.startsWith('/fixtures/')) {
    serveFixture(req, res, pathname);
    return;
  }
  if (method === 'GET' && (pathname === '/v1/models' || pathname === '/models')) {
    sendJson(res, 200, { data: [{ id: 'mock-model' }, { id: 'mock-model-pro' }] });
    return;
  }
  if (method === 'POST' && pathname.endsWith('/chat/completions')) {
    const body = JSON.parse((await readBody(req)) || '{}');
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const pick = (role) =>
      messages
        .filter((m) => m.role === role)
        .map((m) => m.content)
        .join('\n');
    if (body.model === 'mock-o-series' && 'max_tokens' in body) {
      sendJson(res, 400, {
        error: {
          message:
            "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
          type: 'invalid_request_error',
          param: 'max_tokens',
          code: 'unsupported_parameter',
        },
      });
      return;
    }
    const quirk = body.stream ? null : probeQuirk(body.model, 'openai');
    if (quirk) {
      sendJson(res, 200, quirk);
      return;
    }
    const text = responseText(pick('system'), pick('user'));
    if (body.stream) streamOpenAi(res, text);
    else
      sendJson(res, 200, {
        choices: [{ message: { role: 'assistant', content: text } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      });
    return;
  }
  if (method === 'POST' && pathname.endsWith('/messages')) {
    const body = JSON.parse((await readBody(req)) || '{}');
    const system = typeof body.system === 'string' ? body.system : '';
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const user = messages
      .filter((m) => m.role === 'user')
      .map((m) => (typeof m.content === 'string' ? m.content : ''))
      .join('\n');
    const quirk = body.stream ? null : probeQuirk(body.model, 'anthropic');
    if (quirk) {
      sendJson(res, 200, quirk);
      return;
    }
    const text = responseText(system, user);
    if (body.stream) streamAnthropic(res, text);
    else
      sendJson(res, 200, {
        content: [{ type: 'text', text }],
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    return;
  }

  res.writeHead(404, CORS);
  res.end('not found');
});

server.listen(PORT, () => {
  console.log(`[mock-llm] listening on http://localhost:${PORT}`);
});
