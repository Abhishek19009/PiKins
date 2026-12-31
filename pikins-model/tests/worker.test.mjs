import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createWorker } from '../worker.mjs';
import { MODEL_ID } from '../identity.mjs';
import { FALLBACK_METADATA } from '../metadata.mjs';

const env = {
  UPSTREAM_BASE_URL: 'https://upstream.test/v1', UPSTREAM_MODEL: 'private-model', UPSTREAM_API_KEY: 'server-only-key',
  UPSTREAM_SESSION_HEADER: 'x-opencode-session', MODEL_METADATA: JSON.stringify(FALLBACK_METADATA),
};
const encode = text => new TextEncoder().encode(text);
const event = (delta = {}, reason = null) => ({ id: 'completion', object: 'chat.completion.chunk', model: 'private-model', choices: [{ index: 0, delta, finish_reason: reason }] });
const sse = rows => rows.map(row => `data: ${typeof row === 'string' ? row : JSON.stringify(row)}\n\n`).join('');
const chat = (body = {}, headers = {}, signal) => new Request('https://public.test/v1/chat/completions', { method: 'POST', headers: { 'cf-connecting-ip': '1.2.3.4', ...headers }, body: JSON.stringify({ model: MODEL_ID, messages: [{ role: 'user', content: 'Hello' }], stream: true, ...body }), signal });
const jsonCompletion = { model: 'private-model', choices: [{ index: 0, message: { role: 'assistant', content: 'Hello 🌌' }, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 } };

test('configured InferX upstream exactly follows the selected model and free-plan configuration', () => {
  const config = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  assert.match(config, /UPSTREAM_BASE_URL = "https:\/\/model.inferx.net\/endpoints\/v1"/);
  assert.match(config, /UPSTREAM_MODEL = "deepseek-v4-flash-0731"/);
  assert.match(config, /UPSTREAM_SESSION_HEADER = ""/);
  assert.doesNotMatch(config, /^\s*(containers|durable_objects|kv_namespaces|account_id)\s*=/m);
});

test('catalogue exposes one stable alias, exact model limits only, zero credentials and a reusable cache', async () => {
  let count = 0;
  const worker = createWorker({ fetch: async () => { count++; return Response.json({ data: [{ id: 'another-model', context_window: 7 }, { id: 'private-model', context_window: 50000, max_tokens: 3000 }] }); } });
  for (let i = 0; i < 2; i++) {
    const response = await worker.fetch(new Request('https://public.test/v1/models'), env);
    assert.ok(response instanceof Response);
    const body = await response.json();
    assert.equal(body.data.length, 1); assert.equal(body.data[0].id, MODEL_ID);
    assert.equal(body.data[0].name, 'Cosmic Pikins (free)');
    assert.equal(body.data[0].context_window, 50000); assert.equal(body.data[0].max_tokens, 3000);
    assert.ok(!JSON.stringify(body).includes('server-only-key')); assert.ok(!JSON.stringify(body).includes('private-model'));
  }
  assert.equal(count, 1);
  const absent = createWorker({ fetch: async () => Response.json({ data: [{ id: 'wrong', context_window: 5 }] }) });
  const body = await (await absent.fetch(new Request('https://public.test/v1/models'), env)).json();
  assert.equal(body.data[0].context_window, FALLBACK_METADATA.context_window);
});

test('fallback metadata and catalogue change when configuration is swapped without changing public identity', async () => {
  const worker = createWorker({ fetch: async () => { throw new Error('private upstream details'); } });
  const replacement = { ...env, UPSTREAM_MODEL: 'replacement', MODEL_METADATA: JSON.stringify({ ...FALLBACK_METADATA, context_window: 64000, reasoning: false, input: ['text'] }) };
  const result = await (await worker.fetch(new Request('https://public.test/v1/models'), replacement)).json();
  assert.equal(result.data[0].id, MODEL_ID); assert.equal(result.data[0].context_window, 64000); assert.equal(result.data[0].reasoning, false); assert.deepEqual(result.data[0].input, ['text']);
});

test('request rewrite caps both token fields, preserves tools/images/thinking and never forwards client credentials', async () => {
  let sent;
  const worker = createWorker({ fetch: async (url, options) => { sent = { url, ...options }; return Response.json(jsonCompletion); } });
  const body = { max_tokens: 9000, max_completion_tokens: 10000, reasoning_effort: 'low', tools: [{ type: 'function', function: { name: 'echo', parameters: { type: 'object' } } }], messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,eA==' } }] }, { role: 'assistant', content: '', reasoning_content: 'previous', tool_calls: [] }] };
  const response = await worker.fetch(chat(body, { authorization: 'Bearer client-secret', cookie: 'private-cookie', 'x-pikins-session': 'conversation-123' }), env);
  const text = await response.text();
  assert.equal(sent.url, 'https://upstream.test/v1/chat/completions');
  assert.equal(sent.headers.get('authorization'), 'Bearer server-only-key');
  assert.equal(sent.headers.get('cookie'), null); assert.equal(sent.headers.get('x-opencode-session'), 'conversation-123');
  assert.equal(sent.redirect, 'manual');
  const payload = JSON.parse(sent.body);
  assert.equal(payload.model, 'private-model'); assert.equal(payload.max_tokens, 8192); assert.equal(payload.max_completion_tokens, undefined);
  assert.deepEqual(payload.messages, body.messages); assert.deepEqual(payload.tools, body.tools); assert.equal(payload.reasoning_effort, 'low');
  assert.match(text, /Hello 🌌/); assert.match(text, /\[DONE\]/); assert.ok(!text.includes('private-model')); assert.ok(!text.includes('server-only-key'));
});

test('JSON tool completions become indexed SSE tool deltas, including reasoning and usage', async () => {
  const worker = createWorker({ fetch: async () => Response.json({ ...jsonCompletion, choices: [{ message: { role: 'assistant', content: null, reasoning_content: 'Inspect', tool_calls: [{ id: 'call', type: 'function', function: { name: 'echo', arguments: '{"text":"🌌"}' } }] }, finish_reason: 'tool_calls' }] }) });
  const text = await (await worker.fetch(chat(), env)).text();
  const rows = text.split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
  assert.equal(rows[0].choices[0].delta.tool_calls[0].index, 0); assert.equal(rows[0].choices[0].delta.reasoning_content, 'Inspect'); assert.equal(rows[1].usage.total_tokens, 15);
  assert.equal(rows[0].choices[0].finish_reason, 'tool_calls');
});

test('SSE preserves Unicode byte boundaries, CRLF, tools and usage; fills only missing safe terminal markers', async () => {
  const text = sse([event({ content: '🌌' }), event({ tool_calls: [{ index: 0, id: 'call', function: { name: 'echo', arguments: '{}' } }] }), event({}, 'tool_calls'), { ...event(), choices: [], usage: { prompt_tokens: 12 } }]).replaceAll('\n', '\r\n');
  const bytes = encode(text);
  const worker = createWorker({ fetch: async () => new Response(new ReadableStream({ start(c) { for (const byte of bytes) c.enqueue(new Uint8Array([byte])); c.close(); } }), { headers: { 'content-type': 'text/event-stream' } }) });
  const result = await (await worker.fetch(chat(), env)).text();
  assert.match(result, /🌌/); assert.match(result, /tool_calls/); assert.match(result, /prompt_tokens/); assert.match(result, /\[DONE\]/); assert.ok(!result.includes('private-model'));
});

for (const body of [sse([event({ content: 'cut off' })]), 'data: not-json\n\n', sse([{ error: { message: 'server-only-key' } }]), 'data: [DONE]\n\n']) {
  test(`malformed/truncated SSE fails instead of fabricating success (${body.slice(0, 30)})`, async () => {
    const worker = createWorker({ fetch: async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } }) });
    const response = await worker.fetch(chat(), env);
    await assert.rejects(response.text(), /Cosmic Pikins stream interrupted/);
  });
}

test('normal DONE without finish reason produces a tool-aware finish once', async () => {
  const worker = createWorker({ fetch: async () => new Response(sse([event({ tool_calls: [{ index: 0, function: { arguments: '{}' } }] }), '[DONE]']), { headers: { 'content-type': 'text/event-stream' } }) });
  const result = await (await worker.fetch(chat(), env)).text();
  assert.match(result, /"finish_reason":"tool_calls"/); assert.equal(result.match(/\[DONE\]/g).length, 1);
});

test('invalid JSON, wrong alias, multiple candidates and oversized/chunked bodies never reach upstream', async () => {
  let calls = 0;
  const worker = createWorker({ fetch: async () => { calls++; throw new Error(); } });
  for (const body of [{ model: 'other' }, { messages: null }, { messages: [] }, { messages: [null] }, { n: 2 }, { best_of: 5 }, { max_tokens: -1 }]) assert.equal((await worker.fetch(chat(body), env)).status, 400);
  const oversize = await worker.fetch(chat({ messages: [{ role: 'user', content: 'x'.repeat(500) }] }), { ...env, MAX_REQUEST_BYTES: '100' });
  assert.equal(oversize.status, 413);
  const streamed = new Request('https://public.test/v1/chat/completions', { method: 'POST', body: new ReadableStream({ start(c) { c.enqueue(encode('x'.repeat(200))); c.close(); } }), duplex: 'half' });
  assert.equal((await worker.fetch(streamed, { ...env, MAX_REQUEST_BYTES: '100' })).status, 413);
  assert.equal(calls, 0);
});

test('rate limits reset and use only Cloudflare IP, with bounded per-isolate concurrency', async () => {
  let time = 0;
  const worker = createWorker({ now: () => time, fetch: async () => Response.json(jsonCompletion) });
  const limited = { ...env, REQUESTS_PER_IP_MINUTE: '1' };
  assert.equal((await worker.fetch(chat({ stream: false }), limited)).status, 200);
  const response = await worker.fetch(chat({}, { 'x-forwarded-for': 'different-ip' }), limited);
  assert.equal(response.status, 429); assert.equal(response.headers.get('retry-after'), '60');
  time = 60001;
  assert.equal((await worker.fetch(chat({ stream: false }), limited)).status, 200);
});

test('cancelling SSE releases concurrency and aborts upstream; timeout includes response consumption', async () => {
  let signal, cancelled = 0;
  const worker = createWorker({ fetch: async (_url, options) => { signal = options.signal; return new Response(new ReadableStream({ start(c) { c.enqueue(encode(sse([event({ content: 'start' })]))); }, cancel() { cancelled++; } }), { headers: { 'content-type': 'text/event-stream' } }); } });
  const limited = { ...env, CONCURRENT_PER_IP: '1', REQUEST_TIMEOUT_MS: '40' };
  const response = await worker.fetch(chat(), limited);
  assert.equal((await worker.fetch(chat(), limited)).status, 429);
  await response.body.cancel(); assert.ok(signal.aborted);
  const next = await worker.fetch(chat(), limited);
  assert.equal(next.status, 200);
  await assert.rejects(next.text(), /cancelled or timed out/);
  await new Promise(resolve => setTimeout(resolve, 0)); assert.ok(cancelled >= 1);
});

test('Worker-compatible manual redirects never forward credentials or redirect locations to another host', async () => {
  const calls = [];
  const worker = createWorker({ fetch: async (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, 'manual');
    return new Response('private redirect details', { status: 307, headers: { location: 'https://untrusted.test/steal' } });
  } });
  const catalogue = await worker.fetch(new Request('https://public.test/v1/models'), env);
  assert.equal((await catalogue.json()).data[0].id, MODEL_ID);
  const response = await worker.fetch(chat(), env);
  assert.equal(response.status, 502); assert.equal(response.headers.get('location'), null);
  assert.equal(response.headers.get('x-pikins-check'), null); assert.equal(response.headers.get('x-pikins-error'), null);
  assert.ok(!calls.some(url => url.includes('untrusted.test')));
  const body = await response.text();
  assert.ok(!body.includes('private redirect details')); assert.ok(!body.includes('server-only-key'));
});

test('upstream status/body, exceptions and bad successful JSON cannot leak credentials or produce false success', async () => {
  for (const result of [new Response('server-only-key', { status: 401 }), Response.json({ error: { message: 'server-only-key' } }), new Response('malformed JSON')]) {
    const worker = createWorker({ fetch: async () => result });
    const response = await worker.fetch(chat(), env);
    assert.equal(response.status, 502); assert.ok(!(await response.text()).includes('server-only-key'));
  }
  const worker = createWorker({ fetch: async () => new Response('private details', { status: 429 }) });
  assert.equal((await worker.fetch(chat(), env)).status, 429);
  assert.equal((await worker.fetch(chat(), { ...env, UPSTREAM_API_KEY: '' })).status, 503);
  assert.equal((await worker.fetch(chat(), { ...env, UPSTREAM_BASE_URL: 'http://unsafe.test' })).status, 503);
});
