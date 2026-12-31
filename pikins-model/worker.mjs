import { MODEL_ID, MODEL_NAME } from './identity.mjs';
import { cleanMetadata, FALLBACK_METADATA, positive, publicModel, record } from './metadata.mjs';

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
const failure = (status, message, type = 'upstream_error') => json({ error: { message, type } }, status, status === 429 ? { 'retry-after': '60' } : {});
const unavailable = () => failure(502, `${MODEL_NAME} is temporarily unavailable. Try again shortly.`);
const integer = (value, fallback) => positive(Number(value)) ? Number(value) : fallback;
const blockedHeader = /^(authorization|proxy-authorization|host|content-type|content-length|connection|transfer-encoding|cookie|set-cookie)$/i;

async function readJson(body, limit) {
  if (!body) throw new Error('Empty body');
  const reader = body.getReader(), chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) throw new RangeError('Body too large');
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

function configuration(env) {
  const base = new URL(env.UPSTREAM_BASE_URL);
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) throw new Error('Invalid upstream URL');
  if (typeof env.UPSTREAM_MODEL !== 'string' || !env.UPSTREAM_MODEL.trim()) throw new Error('Missing model');
  const metadata = cleanMetadata(JSON.parse(env.MODEL_METADATA ?? JSON.stringify(FALLBACK_METADATA)));
  if (!metadata) throw new Error('Invalid metadata');
  const maxOutput = Math.min(integer(env.MAX_OUTPUT_TOKENS, 8192), metadata.max_tokens, metadata.context_window);
  return {
    base: base.href.replace(/\/+$/, ''), model: env.UPSTREAM_MODEL, metadata: { ...metadata, max_tokens: maxOutput },
    bodyLimit: integer(env.MAX_REQUEST_BYTES, 16 * 1024 * 1024), timeout: integer(env.REQUEST_TIMEOUT_MS, 120_000),
    perMinute: integer(env.REQUESTS_PER_IP_MINUTE, 60), perIp: integer(env.CONCURRENT_PER_IP, 4), global: integer(env.CONCURRENT_PER_ISOLATE, 32),
  };
}

function upstreamHeaders(request, env) {
  const extra = JSON.parse(env.UPSTREAM_EXTRA_HEADERS ?? '{}');
  if (!record(extra)) throw new Error('Invalid extra headers');
  const headers = new Headers();
  for (const [name, value] of Object.entries(extra)) {
    if (blockedHeader.test(name) || typeof value !== 'string') throw new Error('Invalid extra header');
    headers.set(name, value.replaceAll('{uuid}', crypto.randomUUID()));
  }
  if (env.UPSTREAM_SESSION_HEADER) {
    if (blockedHeader.test(env.UPSTREAM_SESSION_HEADER)) throw new Error('Invalid session header');
    const session = request.headers.get('x-pikins-session');
    headers.set(env.UPSTREAM_SESSION_HEADER, session && /^[\w.:-]{1,128}$/.test(session) ? session : crypto.randomUUID());
  }
  headers.set('authorization', `Bearer ${env.UPSTREAM_API_KEY}`);
  headers.set('content-type', 'application/json');
  return headers;
}

function leasedStream(body, signal, finish) {
  const reader = body.getReader();
  let ended = false, abort;
  const end = () => { if (!ended) { ended = true; signal.removeEventListener('abort', abort); finish(); } };
  return new ReadableStream({
    start(controller) {
      abort = () => {
        if (ended) return;
        controller.error(new Error('Cosmic Pikins request cancelled or timed out.'));
        void reader.cancel().catch(() => {}); end();
      };
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (ended) return;
        if (done) { controller.close(); end(); } else controller.enqueue(value);
      } catch { if (!ended) { controller.error(new Error('Cosmic Pikins stream interrupted.')); end(); } }
    },
    async cancel() { end(); await reader.cancel().catch(() => {}); },
  });
}

function normalizedSse(body) {
  const decoder = new TextDecoder('utf-8', { fatal: true }), encoder = new TextEncoder();
  let buffer = '', finished = false, done = false, toolCalls = false, sawData = false;
  const chunk = reason => ({ id: `chatcmpl-${crypto.randomUUID()}`, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: MODEL_ID, choices: [{ index: 0, delta: {}, finish_reason: reason }] });
  const emit = (value, controller) => controller.enqueue(encoder.encode(`data: ${typeof value === 'string' ? value : JSON.stringify(value)}\n\n`));
  function event(raw, controller) {
    if (done || !raw.trim()) return;
    if (raw.length > 1_048_576) throw new Error('Upstream event too large');
    const data = raw.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    if (!data) return;
    if (data === '[DONE]') {
      if (!sawData) throw new Error('Empty upstream stream');
      if (!finished) emit(chunk(toolCalls ? 'tool_calls' : 'stop'), controller);
      emit('[DONE]', controller); done = true; return;
    }
    const parsed = record(JSON.parse(data));
    if (!parsed || parsed.error || !Array.isArray(parsed.choices)) throw new Error('Invalid upstream event');
    sawData = true;
    for (const choice of parsed.choices) {
      if (choice?.finish_reason) finished = true;
      if (choice?.delta?.tool_calls?.length || choice?.delta?.function_call) toolCalls = true;
    }
    parsed.model = MODEL_ID;
    emit(parsed, controller);
  }
  function drain(controller) {
    let match;
    while ((match = /\r?\n\r?\n/.exec(buffer))) {
      event(buffer.slice(0, match.index), controller);
      buffer = buffer.slice(match.index + match[0].length);
    }
    if (buffer.length > 1_048_576) throw new Error('Upstream event too large');
  }
  return body.pipeThrough(new TransformStream({
    transform(bytes, controller) { buffer += decoder.decode(bytes, { stream: true }); drain(controller); },
    flush(controller) {
      buffer += decoder.decode(); drain(controller);
      if (buffer.trim()) event(buffer, controller);
      if (!done) {
        if (!finished) throw new Error('Truncated upstream stream');
        emit('[DONE]', controller);
      }
    },
  }));
}

function completion(value) {
  const row = record(value);
  if (!row || row.error || !Array.isArray(row.choices) || !row.choices.length || row.choices.some(choice => !record(choice?.message))) throw new Error('Invalid upstream completion');
  return { ...row, model: MODEL_ID };
}
function completionAsSse(row) {
  const base = { id: row.id ?? `chatcmpl-${crypto.randomUUID()}`, object: 'chat.completion.chunk', created: row.created ?? Math.floor(Date.now() / 1000), model: MODEL_ID };
  const choices = row.choices.map((choice, index) => ({
    index: choice.index ?? index,
    delta: { ...choice.message, ...(Array.isArray(choice.message.tool_calls) ? { tool_calls: choice.message.tool_calls.map((call, index) => ({ ...call, index })) } : {}) },
    finish_reason: choice.finish_reason || (choice.message.tool_calls?.length ? 'tool_calls' : 'stop'),
  }));
  let result = `data: ${JSON.stringify({ ...base, choices })}\n\n`;
  if (row.usage) result += `data: ${JSON.stringify({ ...base, choices: [], usage: row.usage })}\n\n`;
  return `${result}data: [DONE]\n\n`;
}

export function createWorker(dependencies = {}) {
  const requestUpstream = dependencies.fetch ?? fetch, now = dependencies.now ?? Date.now;
  const clients = new Map();
  let active = 0, catalogue;
  function admit(ip, config) {
    const time = now();
    for (const [key, state] of clients) if (!state.active && time - state.start >= 60_000) clients.delete(key);
    let state = clients.get(ip);
    if (!state) {
      if (clients.size >= 10_000) return null;
      state = { start: time, count: 0, active: 0 }; clients.set(ip, state);
    }
    if (time - state.start >= 60_000) { state.start = time; state.count = 0; }
    if (state.count >= config.perMinute || state.active >= config.perIp || active >= config.global) return null;
    state.count++; state.active++; active++;
    let released = false;
    return () => { if (!released) { released = true; state.active--; active--; } };
  }
  async function models(env, config) {
    const key = JSON.stringify([config.base, config.model, config.metadata]);
    if (catalogue?.key === key && catalogue.expires > now()) {
      const result = await catalogue.promise;
      return json(result);
    }
    const promise = (async () => {
      let metadata = { ...config.metadata };
      if (env.UPSTREAM_API_KEY) {
        try {
          const upstream = await requestUpstream(`${config.base}/models`, { headers: upstreamHeaders(new Request('https://public.invalid'), env), redirect: 'manual', signal: AbortSignal.timeout(10_000) });
          if (!upstream.ok) { await upstream.body?.cancel(); throw new Error(); }
          const payload = record(await readJson(upstream.body, 1_048_576));
          const row = payload?.data?.find?.(row => row?.id === config.model);
          const context = Number(row?.context_window ?? row?.context_length ?? row?.max_model_len);
          const output = Number(row?.max_tokens ?? row?.max_output_tokens ?? row?.max_output_length);
          if (positive(context)) metadata.context_window = context;
          metadata.max_tokens = Math.min(metadata.max_tokens, metadata.context_window, positive(output) ? output : Infinity);
        } catch {  }
      }
      return { object: 'list', data: [publicModel(metadata)] };
    })();
    catalogue = { key, expires: now() + 300_000, promise };
    return json(await promise);
  }
  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      if (request.method === 'GET' && ['/', '/health'].includes(url.pathname)) return json({ ok: !!env.UPSTREAM_API_KEY, service: 'pikins-model', model: MODEL_ID }, env.UPSTREAM_API_KEY ? 200 : 503);
      if (!['/v1/models', '/v1/chat/completions'].includes(url.pathname)) return failure(404, 'Not found', 'invalid_request_error');
      if (request.method !== (url.pathname === '/v1/models' ? 'GET' : 'POST')) return failure(405, 'Method not allowed', 'invalid_request_error');
      let config;
      try { config = configuration(env); } catch { return failure(503, 'PiKins free model configuration is not ready.'); }
      if (url.pathname === '/v1/models') {
        try { return await models(env, config); } catch { return unavailable(); }
      }
      if (!env.UPSTREAM_API_KEY) return failure(503, 'PiKins free model is not configured yet.');
      const release = admit(request.headers.get('cf-connecting-ip') ?? 'unknown', config);
      if (!release) return failure(429, 'Cosmic Pikins is busy. Try again shortly.', 'rate_limit_error');
      const controller = new AbortController();
      const abort = () => controller.abort();
      request.signal.addEventListener('abort', abort, { once: true });
      if (request.signal.aborted) abort();
      const timer = setTimeout(abort, config.timeout);
      const finish = () => { clearTimeout(timer); request.signal.removeEventListener('abort', abort); controller.abort(); release(); };
      let streaming = false;
      try {
        if (Number(request.headers.get('content-length')) > config.bodyLimit) return failure(413, 'Request too large', 'invalid_request_error');
        let body;
        try { body = record(await readJson(leasedStream(request.body, controller.signal, () => {}), config.bodyLimit)); }
        catch (error) { return failure(error instanceof RangeError ? 413 : 400, error instanceof RangeError ? 'Request too large' : 'Invalid JSON body', 'invalid_request_error'); }
        if (!body || body.model !== MODEL_ID || !Array.isArray(body.messages) || !body.messages.length || body.messages.some(message => !record(message) || !['system', 'developer', 'user', 'assistant', 'tool', 'function'].includes(message.role)) || body.n !== undefined && body.n !== 1 || body.best_of !== undefined && body.best_of !== 1) return failure(400, 'Request must select the public model, supply messages, and request one completion.', 'invalid_request_error');
        for (const field of ['max_tokens', 'max_completion_tokens']) if (body[field] !== undefined && !positive(body[field])) return failure(400, 'Invalid output token limit', 'invalid_request_error');
        const output = Math.min(body.max_tokens ?? Infinity, body.max_completion_tokens ?? Infinity, config.metadata.max_tokens);
        const payload = { ...body, model: config.model };
        delete payload.max_tokens; delete payload.max_completion_tokens;
        payload[config.metadata.compat.maxTokensField] = output;
        const upstream = await requestUpstream(`${config.base}/chat/completions`, {
          method: 'POST', headers: upstreamHeaders(request, env), body: JSON.stringify(payload), signal: controller.signal, redirect: 'manual',
        });
        if (!upstream.ok) {
          let code;
          if (upstream.status === 400 || upstream.status === 413) {
            try { code = (await readJson(leasedStream(upstream.body, controller.signal, () => {}), 65_536))?.error?.code; } catch {  }
          } else await upstream.body?.cancel();
          if (upstream.status === 429) return failure(429, 'Cosmic Pikins is busy. Try again shortly.', 'rate_limit_error');
          if (code === 'context_length_exceeded' || code === 'context_window_exceeded') return failure(400, 'context_length_exceeded', 'context_length_exceeded');
          return unavailable();
        }
        const type = upstream.headers.get('content-type') ?? '';
        if (type.includes('text/event-stream') && upstream.body) {
          if (body.stream !== true) { await upstream.body.cancel(); return unavailable(); }
          const response = new Response(leasedStream(normalizedSse(upstream.body), controller.signal, finish), { headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' } });
          streaming = true; return response;
        }
        const row = completion(await readJson(leasedStream(upstream.body, controller.signal, () => {}), config.bodyLimit));
        return body.stream === true
          ? new Response(completionAsSse(row), { headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' } })
          : json(row);
      } catch { return controller.signal.aborted ? failure(504, 'Cosmic Pikins request cancelled or timed out.') : unavailable(); }
      finally { if (!streaming) finish(); }
    },
  };
}

export default createWorker();
