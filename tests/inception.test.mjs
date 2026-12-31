import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { InMemoryCredentialStore, getSupportedThinkingLevels } from '@earendil-works/pi-ai';
import { inceptionProvider, registerInceptionProvider, INCEPTION_BASE_URL } from '../dist/main/providers/inception.js';
import { AuthController } from '../dist/main/providers/auth.js';
import { ModelOverrides } from '../dist/main/providers/model-overrides.js';
import { docfooConnections } from '../dist/main/docfoo/docfoo-connection.js';

const originalKey = process.env.INCEPTION_API_KEY;
delete process.env.INCEPTION_API_KEY;
after(() => { if (originalKey === undefined) delete process.env.INCEPTION_API_KEY; else process.env.INCEPTION_API_KEY = originalKey; });
const KEY = 'offline-inception-fixture-key', ENV_KEY = 'offline-inception-environment-key';
const options = { allowNetwork: true, providers: ['inception'] };
const json = data => new Response(JSON.stringify({ data }), { headers: { 'content-type': 'application/json' } });
const mercury = { id: 'mercury-2.5', name: 'Inception: Mercury 2.5', context_length: 260000, max_output_length: 65536, input_modalities: ['text'], output_modalities: ['text'], supported_endpoints: ['chat.completions'], pricing: { prompt: '0.00000004', completion: '0.00000015', input_cache_reads: '0.000000004', input_cache_writes: '0' } };
async function fixture(work) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-inception-'));
  try { await work(root); } finally { rmSync(root, { recursive: true, force: true }); }
}
async function runtime(root, dependencies = {}) {
  const api = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: path.join(root, 'models.json'), modelsStorePath: path.join(root, 'models-store.json'), refreshOnCreate: false });
  api.registerNativeProvider(inceptionProvider(dependencies));
  await api.refresh({ allowNetwork: false });
  const result = await api.refresh({ allowNetwork: false });
  assert.equal(result.errors.get('inception'), undefined);
  return api;
}
const authBridge = { sendPrompt() {}, sendEvent() {}, openExternal() {} };

test('bundled Inception appears before login, has a secret-key login, and requires auth for availability', () => fixture(async root => {
  const api = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: path.join(root, 'models.json'), refreshOnCreate: false });
  registerInceptionProvider(api); await api.refresh({ allowNetwork: false }); await api.refresh({ allowNetwork: false });
  const auth = new AuthController(() => api, authBridge);
  let provider = (await auth.providers()).find(p => p.id === 'inception');
  assert.equal(provider.name, 'Inception'); assert.equal(provider.configured, false);
  assert.deepEqual(provider.methods.map(m => [m.type, m.canLogin]), [['api_key', true]]);
  assert.ok(api.getModel('inception', 'mercury-2.5'));
  assert.equal(api.getAvailableSnapshot().some(m => m.provider === 'inception'), false);
  let prompt;
  await api.login('inception', 'api_key', { signal: new AbortController().signal, prompt: async p => { prompt = p; return KEY; }, notify() {} });
  assert.equal(prompt.type, 'secret'); assert.match(prompt.message, /Inception API key/);
  await api.refresh({ allowNetwork: false });
  provider = (await auth.providers()).find(p => p.id === 'inception');
  assert.equal(provider.configured, true); assert.equal(provider.credentialType, 'api_key');
  assert.equal(JSON.stringify(provider).includes(KEY), false); assert.equal(existsSync(path.join(root, 'auth.json')), false);
  assert.ok(api.getAvailableSnapshot().some(m => m.provider === 'inception' && m.id === 'mercury-2.5'));
  await api.logout('inception'); assert.equal((await auth.providers()).find(p => p.id === 'inception').configured, false);
}));

test('INCEPTION_API_KEY is detected offline and used for refresh; saved credentials take precedence', () => fixture(async root => {
  process.env.INCEPTION_API_KEY = ENV_KEY;
  try {
    let observed, calls = 0;
    const api = await runtime(root, { fetch: async (url, init) => { calls++; observed = new Headers(init.headers).get('authorization'); return json([mercury]); } });
    const auth = new AuthController(() => api, authBridge), status = (await auth.providers()).find(p => p.id === 'inception');
    assert.equal(status.configured, true); assert.equal(status.source, 'environment'); assert.equal(status.label, 'INCEPTION_API_KEY');
    assert.equal(JSON.stringify(status).includes(ENV_KEY), false); assert.equal(calls, 0);
    assert.equal((await api.getAuth('inception')).auth.apiKey, ENV_KEY);
    await api.refresh(options); assert.equal(observed, `Bearer ${ENV_KEY}`);
    await api.login('inception', 'api_key', { signal: new AbortController().signal, prompt: async () => KEY, notify() {} });
    await api.refresh({ ...options, force: true }); assert.equal(observed, `Bearer ${KEY}`);
    assert.equal((await api.getAuth('inception')).auth.apiKey, KEY);
    await api.logout('inception'); assert.equal((await api.getAuth('inception')).auth.apiKey, ENV_KEY);
    assert.equal((await auth.providers()).find(p => p.id === 'inception').configured, true);
    const cache = readFileSync(path.join(root, 'models-store.json'), 'utf8');
    assert.equal(cache.includes(KEY), false); assert.equal(cache.includes(ENV_KEY), false);
  } finally { delete process.env.INCEPTION_API_KEY; }
}));

test('chat discovery validates metadata, excludes non-chat models, deduplicates and converts per-token pricing', () => fixture(async root => {
  const requests = [];
  const api = await runtime(root, { fetch: async (url, init) => {
    requests.push({ url, init });
    return json([
      { ...mercury, private: KEY, baseUrl: 'https://evil.invalid', headers: { Authorization: KEY }, compat: { maxTokensField: 'max_tokens' } },
      { id: ' mercury-2.5 ' }, { id: 'mercury-2' }, { id: 'mercury-voice' },
      { id: 'next-chat', context_length: 1024, max_output_length: 4096, pricing: { prompt: -2, completion: 'Infinity', input_cache_reads: 'junk', input_cache_writes: '1e-8' } },
      { id: 'invalid-limits', context_length: -1, max_output_length: 3.5 },
      { id: 'mercury-decide', supported_endpoints: ['decisions'] }, { id: 'mercury-decide' },
      { id: 'mercury-edit-2', supported_endpoints: ['fim.completions', 'edit.completions'] },
      { id: 'not-chat', supported_endpoints: ['decisions'] }, { id: 'not-text', output_modalities: ['image'] },
      { id: 'classifier', type: 'classifier' },
      null, 'bad', {}, { id: 42 }, { id: '  ' }, { id: 'unsafe\nlabel' },
    ]);
  } });
  await api.refresh(options); assert.equal(requests.length, 0);
  await api.setRuntimeApiKey('inception', KEY); const result = await api.refresh(options);
  assert.equal(result.errors.size, 0); assert.equal(requests.length, 1);
  assert.equal(requests[0].url, `${INCEPTION_BASE_URL}/chat/completions/models`);
  assert.equal(requests[0].init.headers.Authorization, `Bearer ${KEY}`); assert.equal(requests[0].init.redirect, 'error');
  const models = api.getAvailableSnapshot().filter(m => m.provider === 'inception'); assert.equal(models.length, 5);
  const model = api.getModel('inception', 'mercury-2.5');
  assert.equal(model.name, mercury.name); assert.equal(model.baseUrl, INCEPTION_BASE_URL); assert.equal(model.headers, undefined);
  assert.equal(model.contextWindow, 260000); assert.equal(model.maxTokens, 65536); assert.deepEqual(model.input, ['text']);
  assert.deepEqual(model.cost, { input: 0.04, output: 0.15, cacheRead: 0.004, cacheWrite: 0 });
  assert.deepEqual(getSupportedThinkingLevels(model), ['off', 'low', 'medium', 'high']);
  assert.deepEqual(getSupportedThinkingLevels(api.getModel('inception', 'mercury-voice')), ['low', 'medium', 'high']);
  assert.equal(api.getModel('inception', 'mercury-2').maxTokens, 50000);
  assert.equal(api.getModel('inception', 'next-chat').maxTokens, 1024);
  assert.deepEqual(api.getModel('inception', 'next-chat').cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0.01 });
  assert.equal(api.getModel('inception', 'invalid-limits').contextWindow, 128000);
  assert.equal(api.getModel('inception', 'invalid-limits').maxTokens, 16384);
  assert.deepEqual(getSupportedThinkingLevels(api.getModel('inception', 'next-chat')), ['off']);
  const cache = readFileSync(path.join(root, 'models-store.json'), 'utf8'); assert.equal(cache.includes(KEY), false); assert.equal(cache.includes('evil.invalid'), false);
}));

test('24-hour cache, forced refresh, offline restore and authoritative removal of models work', () => fixture(async root => {
  let clock = Date.now(), calls = 0, generation = 1;
  const dependencies = { now: () => clock, fetch: async () => { calls++; return json([mercury, { id: `chat-${generation}` }]); } };
  const api = await runtime(root, dependencies); await api.setRuntimeApiKey('inception', KEY);
  await api.refresh(options); await api.refresh(options); assert.equal(calls, 1);
  generation++; await api.refresh({ ...options, force: true }); assert.equal(calls, 2);
  assert.equal(api.getModel('inception', 'chat-1'), undefined); assert.ok(api.getModel('inception', 'chat-2'));
  clock += 24 * 60 * 60 * 1000; generation++;
  await api.refresh(options); assert.equal(calls, 3); assert.ok(api.getModel('inception', 'chat-3'));
  const restored = await runtime(root, { fetch: () => assert.fail('offline startup must not fetch') });
  await restored.setRuntimeApiKey('inception', KEY); await restored.refresh({ allowNetwork: false, force: true, providers: ['inception'] });
  assert.ok(restored.getAvailableSnapshot().some(m => m.id === 'chat-3'));
  assert.equal(restored.getModel('inception', 'mercury-2.5').cost.cacheRead, 0.004);
  const replaced = await runtime(root, { fetch: async () => json([{ id: 'replacement-chat' }]) });
  await replaced.setRuntimeApiKey('inception', KEY); await replaced.refresh({ ...options, force: true });
  assert.equal(replaced.getModel('inception', 'mercury-2.5'), undefined, 'a successful catalogue must not resurrect a removed bundled model');
  const restarted = await runtime(root); assert.equal(restarted.getModel('inception', 'mercury-2.5'), undefined); assert.ok(restarted.getModel('inception', 'replacement-chat'));
}));

test('cache restoration rebuilds adapter policy, and corrupt/future caches trigger rediscovery', () => fixture(async root => {
  const api = await runtime(root, { fetch: async () => json([mercury]) }); await api.setRuntimeApiKey('inception', KEY); await api.refresh(options);
  const file = path.join(root, 'models-store.json'), cache = JSON.parse(readFileSync(file, 'utf8'));
  Object.assign(cache.inception.models[0], { baseUrl: 'https://evil.invalid', headers: { Authorization: KEY }, compat: { supportsDeveloperRole: true, maxTokensField: 'max_tokens' }, reasoning: false, thinkingLevelMap: { off: 'medium' } });
  writeFileSync(file, JSON.stringify(cache));
  let calls = 0;
  const restored = await runtime(root, { fetch: async () => { calls++; return json([mercury]); } });
  const model = restored.getModel('inception', 'mercury-2.5');
  assert.equal(model.baseUrl, INCEPTION_BASE_URL); assert.equal(model.headers, undefined); assert.equal(model.reasoning, true);
  assert.equal(model.compat.supportsDeveloperRole, false); assert.equal(model.compat.maxTokensField, 'max_completion_tokens'); assert.equal(model.thinkingLevelMap.off, 'instant');
  cache.inception.models.push({ ...cache.inception.models[0], id: 'wrong-provider', provider: 'openai' }); writeFileSync(file, JSON.stringify(cache));
  await restored.setRuntimeApiKey('inception', KEY); await restored.refresh(options); assert.equal(calls, 1);
  const future = JSON.parse(readFileSync(file, 'utf8')); future.inception.checkedAt = Date.now() + 86400000;
  writeFileSync(file, JSON.stringify(future)); await restored.refresh(options); assert.equal(calls, 2);
}));

test('failed HTTP, malformed, empty, oversized and network refreshes keep cache and never expose secrets', () => fixture(async root => {
  let response = () => json([mercury]);
  const api = await runtime(root, { fetch: async () => response() }); await api.setRuntimeApiKey('inception', KEY); await api.refresh(options);
  const file = path.join(root, 'models-store.json'), before = readFileSync(file, 'utf8');
  for (const failure of [
    () => new Response(KEY, { status: 401 }), () => new Response(KEY, { status: 403 }), () => new Response(KEY, { status: 503 }),
    () => json([]), () => json([{ id: 'mercury-decide' }]), () => json([null, {}]),
    () => new Response(`invalid JSON ${KEY}`), () => new Response(KEY, { headers: { 'content-length': '2000000' } }),
    () => new Response(' '.repeat(1048577)), () => { throw new Error(`Upstream echoed ${KEY}`); },
  ]) {
    response = failure; const result = await api.refresh({ ...options, force: true });
    assert.equal(result.errors.size, 1); const message = result.errors.get('inception').message;
    assert.equal(message.includes(KEY), false); assert.match(message, /Cached or bundled models/);
    assert.ok(api.getAvailableSnapshot().some(m => m.provider === 'inception' && m.id === 'mercury-2.5'));
    assert.equal(readFileSync(file, 'utf8'), before);
  }
}));

test('a first failed discovery retains usable bundled Mercury 2.5 without caching a fake success', () => fixture(async root => {
  const api = await runtime(root, { fetch: async () => new Response(KEY, { status: 500 }) });
  await api.setRuntimeApiKey('inception', KEY); const result = await api.refresh({ ...options, force: true });
  assert.equal(result.errors.size, 1); assert.equal(result.errors.get('inception').message.includes(KEY), false);
  assert.ok(api.getAvailableSnapshot().some(m => m.provider === 'inception' && m.id === 'mercury-2.5'));
  const file = path.join(root, 'models-store.json');
  if (existsSync(file)) assert.equal(JSON.parse(readFileSync(file, 'utf8')).inception, undefined);
}));

test('provider deadline reports a safe timeout and preserves bundled choices', async t => {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', milliseconds => { assert.equal(milliseconds, 10000); return timeout(10); });
  const provider = inceptionProvider({ fetch: async (_url, { signal }) => {
    await new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error(KEY)), { once: true }));
  } });
  const timer = setTimeout(() => {}, 1000);
  try {
    await assert.rejects(provider.refreshModels({ allowNetwork: true, credential: { type: 'api_key', key: KEY }, signal: new AbortController().signal, publish: async () => assert.fail('timeout must not publish') }), error => /timed out/.test(error.message) && !error.message.includes(KEY));
    assert.equal(provider.getModels()[0].id, 'mercury-2.5');
  } finally { clearTimeout(timer); }
});

test('cancellation blocks a late discovery even if fetch ignores abort', async () => {
  let release, started;
  const gate = new Promise(resolve => { release = resolve; }), entered = new Promise(resolve => { started = resolve; });
  const provider = inceptionProvider({ fetch: async () => { started(); await gate; return json([{ id: 'late-chat' }]); } });
  const controller = new AbortController(); let published = false;
  const pending = provider.refreshModels({ allowNetwork: true, credential: { type: 'api_key', key: KEY }, signal: controller.signal, publish: async () => { published = true; return true; } });
  await entered; controller.abort(); release(); await assert.rejects(pending, /abort/i);
  assert.equal(published, false); assert.deepEqual(provider.getAllModels().map(m => m.id), ['mercury-2.5']);
});

test('Inception overrides keep catalogue defaults across forced refresh and restart, and reset cleanly', () => fixture(async root => {
  const dependencies = { fetch: async () => json([mercury]) }, key = 'inception/mercury-2.5';
  const api = await runtime(root, dependencies); await api.setRuntimeApiKey('inception', KEY); await api.refresh(options);
  const manager = new ModelOverrides(root); manager.set(api, key, { contextWindow: 64000, maxTokens: 2048 });
  await api.refresh({ ...options, force: true });
  assert.deepEqual(manager.list(api).find(m => m.key === key).defaults, { contextWindow: 260000, maxTokens: 65536 });
  assert.deepEqual(manager.list(api).find(m => m.key === key).effective, { contextWindow: 64000, maxTokens: 2048 });
  const restored = await runtime(root, dependencies); await restored.setRuntimeApiKey('inception', KEY);
  assert.equal(restored.getModel('inception', 'mercury-2.5').maxTokens, 2048);
  manager.set(restored, key, {}); await restored.refresh({ allowNetwork: false, providers: ['inception'] });
  assert.equal(restored.getModel('inception', 'mercury-2.5').contextWindow, 260000); assert.equal(restored.getModel('inception', 'mercury-2.5').maxTokens, 65536);
}));

const sse = chunks => chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n';
const events = text => sse([
  { choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] },
  { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
  { choices: [], usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9, prompt_tokens_details: { cached_tokens: 2 }, completion_tokens_details: { reasoning_tokens: 1 } } },
]);
const context = { messages: [{ role: 'system', content: 'Be helpful.', sections: [], timestamp: 1 }, { role: 'user', content: 'Hello', timestamp: 2 }] };

test('Pi streaming sends Inception max_completion_tokens, all supported reasoning efforts and no unsupported fields', () => fixture(async root => {
  const api = await runtime(root); await api.setRuntimeApiKey('inception', KEY); const model = api.getModel('inception', 'mercury-2.5');
  for (const [reasoning, expected] of [[undefined, 'instant'], ['low', 'low'], ['medium', 'medium'], ['high', 'high']]) {
    let observed;
    const result = await api.completeSimple(model, context, { reasoning, maxTokens: 128, cacheRetention: 'long', sessionId: 'offline-session', fetch: async (url, init) => {
      observed = { url, headers: new Headers(init.headers), body: JSON.parse(init.body) };
      return new Response(events('Mercury works. 世界 🦉'), { headers: { 'content-type': 'text/event-stream' } });
    } });
    assert.equal(result.stopReason, 'stop', result.errorMessage); assert.equal(result.content.find(p => p.type === 'text').text, 'Mercury works. 世界 🦉');
    assert.equal(observed.url, `${INCEPTION_BASE_URL}/chat/completions`); assert.equal(observed.headers.get('authorization'), `Bearer ${KEY}`);
    assert.equal(observed.body.model, 'mercury-2.5'); assert.equal(observed.body.messages[0].role, 'system'); assert.equal(observed.body.stream, true);
    assert.equal(observed.body.max_completion_tokens, 128); assert.equal(observed.body.reasoning_effort, expected);
    assert.deepEqual(observed.body.stream_options, { include_usage: true });
    for (const field of ['max_tokens', 'store', 'prompt_cache_key', 'prompt_cache_retention', 'chat_template_kwargs', 'thinking']) assert.equal(observed.body[field], undefined, field);
    assert.equal(result.usage.totalTokens, 9); assert.equal(result.usage.input, 3); assert.equal(result.usage.cacheRead, 2);
    assert.equal(result.usage.cost.output, 4 * model.cost.output / 1000000);
  }
}));

test('Inception tool-call deltas, tool-result replay, empty text and malformed streams use the shared Pi transport', () => fixture(async root => {
  const api = await runtime(root); await api.setRuntimeApiKey('inception', KEY); const model = api.getModel('inception', 'mercury-2.5');
  const tool = { name: 'read_file', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } };
  let observed;
  const toolResponse = await api.completeSimple(model, { ...context, tools: [tool] }, { fetch: async (_url, init) => {
    observed = JSON.parse(init.body);
    return new Response(sse([
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_fixture', type: 'function', function: { name: 'read_file', arguments: '{"path":' } }] }, finish_reason: null }] },
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"notes.txt"}' } }] }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
    ]), { headers: { 'content-type': 'text/event-stream' } });
  } });
  assert.equal(toolResponse.stopReason, 'toolUse', toolResponse.errorMessage); assert.equal(observed.tools[0].function.name, 'read_file');
  const call = toolResponse.content.find(p => p.type === 'toolCall'); assert.deepEqual(call.arguments, { path: 'notes.txt' });
  const toolResult = { role: 'toolResult', toolCallId: call.id, toolName: call.name, content: [{ type: 'text', text: 'File contents.' }], isError: false, timestamp: 4 };
  const response = await api.completeSimple(model, { messages: [...context.messages, toolResponse, toolResult], tools: [tool] }, { fetch: async (_url, init) => {
    observed = JSON.parse(init.body); return new Response(events(''), { headers: { 'content-type': 'text/event-stream' } });
  } });
  assert.equal(response.stopReason, 'stop', response.errorMessage); assert.equal(response.content.filter(p => p.type === 'text').map(p => p.text).join(''), '');
  assert.equal(observed.messages.find(m => m.role === 'tool').tool_call_id, call.id);
  const malformed = await api.completeSimple(model, context, { fetch: async () => new Response(sse([{ choices: [{ index: 0, delta: { content: 'Partial answer' } }] }]), { headers: { 'content-type': 'text/event-stream' } }) });
  assert.equal(malformed.stopReason, 'error'); assert.match(malformed.errorMessage, /finish_reason/); assert.equal(malformed.content[0].text, 'Partial answer');
}));

test('DocFoo receives an Inception transport snapshot, effective limits and instant Off without exposing keys in files', () => fixture(async root => {
  const api = await runtime(root); await api.setRuntimeApiKey('inception', KEY);
  const manager = new ModelOverrides(root); manager.set(api, 'inception/mercury-2.5', { maxTokens: 2048 }); await api.refresh({ allowNetwork: false, providers: ['inception'] });
  const bridge = docfooConnections(() => api, path.join(root, 'connections'), () => null, key => manager.keys().has(key));
  const option = bridge.options().find(m => m.key === 'inception/mercury-2.5');
  assert.equal(option.vision, false); assert.equal(option.overridden, true); assert.equal(option.offWarning, undefined);
  const connection = await bridge.prepare(option.key, new AbortController().signal), previous = process.env.PIKINS_DOCFOO_API_KEY;
  try {
    const file = path.join(connection.env.DOCFOO_AGENT_DIR, 'models.json'), text = readFileSync(file, 'utf8');
    assert.equal(text.includes(KEY), false); assert.equal(connection.model, 'inception/mercury-2.5');
    assert.equal(JSON.parse(text).providers.inception.models[0].maxTokens, 2048);
    process.env.PIKINS_DOCFOO_API_KEY = connection.env.PIKINS_DOCFOO_API_KEY;
    const child = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: file, refreshOnCreate: false }); await child.refresh({ allowNetwork: false });
    let body;
    const result = await child.completeSimple(child.getModel('inception', 'mercury-2.5'), context, { fetch: async (_url, init) => {
      body = JSON.parse(init.body); return new Response(events('DocFoo Mercury works.'), { headers: { 'content-type': 'text/event-stream' } });
    } });
    assert.equal(result.stopReason, 'stop', result.errorMessage); assert.equal(body.reasoning_effort, 'instant'); assert.equal(body.max_completion_tokens, 2048);
  } finally {
    if (previous === undefined) delete process.env.PIKINS_DOCFOO_API_KEY; else process.env.PIKINS_DOCFOO_API_KEY = previous;
    await connection.close(); assert.equal(existsSync(connection.env.DOCFOO_AGENT_DIR), false);
  }
}));
