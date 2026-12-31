import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { InMemoryCredentialStore } from '@earendil-works/pi-ai';
import { inferxProvider, registerInferxProvider, INFERX_BASE_URL } from '../dist/main/providers/inferx.js';
import { AuthController } from '../dist/main/providers/auth.js';
import { ModelOverrides } from '../dist/main/providers/model-overrides.js';
import { docfooConnections } from '../dist/main/docfoo/docfoo-connection.js';

const environmentKey = process.env.INFERX_API_KEY;
delete process.env.INFERX_API_KEY;
after(() => { if (environmentKey === undefined) delete process.env.INFERX_API_KEY; else process.env.INFERX_API_KEY = environmentKey; });
const KEY = 'offline-inferx-key-not-a-real-secret';
const fixture = async work => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-inferx-'));
  try { await work(root); } finally { rmSync(root, { recursive: true, force: true }); }
};
const json = data => new Response(JSON.stringify({ data }), { headers: { 'content-type': 'application/json' } });
const options = { allowNetwork: true, providers: ['inferx'] };
async function runtime(root, dependencies = {}, credentials = new InMemoryCredentialStore()) {
  const api = await ModelRuntime.create({ credentials, modelsPath: path.join(root, 'models.json'), modelsStorePath: path.join(root, 'models-store.json') });
  api.registerNativeProvider(inferxProvider(dependencies));
  await api.refresh({ allowNetwork: false, providers: ['inferx'] });
  return api;
}

test('bundled InferX is discoverable before login and uses the existing secret-key auth bridge', () => fixture(async root => {
  const api = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: path.join(root, 'models.json') });
  registerInferxProvider(api); await api.refresh({ allowNetwork: false });
  const auth = new AuthController(() => api, { sendPrompt() {}, sendEvent() {}, openExternal() {} });
  let provider = (await auth.providers()).find(row => row.id === 'inferx');
  assert.equal(provider.name, 'InferX'); assert.equal(provider.configured, false);
  assert.equal(provider.methods[0].type, 'api_key'); assert.equal(provider.methods[0].canLogin, true);
  let prompted;
  await api.login('inferx', 'api_key', { signal: new AbortController().signal, prompt: async prompt => { prompted = prompt; return KEY; }, notify() {} });
  assert.equal(prompted.type, 'secret'); assert.match(prompted.message, /InferX/);
  provider = (await auth.providers()).find(row => row.id === 'inferx');
  assert.equal(provider.configured, true); assert.equal(provider.credentialType, 'api_key');
  assert.equal(JSON.stringify(provider).includes(KEY), false);
  assert.equal(existsSync(path.join(root, 'auth.json')), false);
  await api.logout('inferx'); assert.equal((await auth.providers()).find(row => row.id === 'inferx').configured, false);
}));

test('environment-only InferX setup works, while a stored provider key takes precedence', () => fixture(async root => {
  process.env.INFERX_API_KEY = 'offline-environment-key';
  try {
    const api = await runtime(root, { fetch: async (_url, init) => { assert.equal(init.headers.Authorization, `Bearer ${KEY}`); return json([{ id: 'environment-model' }]); } });
    assert.equal((await api.getAuth('inferx')).auth.apiKey, 'offline-environment-key');
    await api.login('inferx', 'api_key', { signal: new AbortController().signal, prompt: async () => KEY, notify() {} });
    assert.equal((await api.getAuth('inferx')).auth.apiKey, KEY); await api.refresh(options);
    assert.ok(api.getModel('inferx', 'environment-model'));
    await api.logout('inferx'); assert.equal((await api.getAuth('inferx')).auth.apiKey, 'offline-environment-key');
  } finally { delete process.env.INFERX_API_KEY; }
}));

test('live discovery validates/deduplicates rows and applies DocFoo-verified InferX shims', () => fixture(async root => {
  const requests = [];
  const api = await runtime(root, { fetch: async (url, init) => {
    requests.push({ url, init });
    return json([
      { id: 'DeepSeek-fixture', name: 'DeepSeek test', context_window: 96000, max_tokens: 4000, private: KEY },
      { id: 'DeepSeek-fixture' }, { id: 'GLM-fixture', max_model_len: 32000 },
      { id: 'DeepSeek-no-thinking' }, { id: 'Qwen-fixture', context_window: -1, max_tokens: 3.5 },
      { id: 'small-fixture', context_window: 1024, max_tokens: 4096 },
      null, 'not a row', {}, { id: 42 }, { id: '   ' }, { id: 'unsafe\nlabel' },
    ]);
  } });
  await api.refresh(options); assert.equal(requests.length, 0, 'unconfigured providers do not make network requests');
  await api.setRuntimeApiKey('inferx', KEY); const result = await api.refresh(options);
  assert.equal(result.errors.size, 0); assert.equal(requests.length, 1);
  assert.equal(requests[0].url, `${INFERX_BASE_URL}/models`);
  assert.equal(requests[0].init.headers.Authorization, `Bearer ${KEY}`); assert.equal(requests[0].init.redirect, 'error');
  const models = api.getAvailableSnapshot().filter(model => model.provider === 'inferx'); assert.equal(models.length, 5);
  const deepseek = api.getModel('inferx', 'DeepSeek-fixture');
  assert.equal(deepseek.name, 'DeepSeek test'); assert.equal(deepseek.reasoning, true);
  assert.equal(deepseek.contextWindow, 96000); assert.equal(deepseek.maxTokens, 4000);
  assert.equal(deepseek.compat.supportsDeveloperRole, false); assert.equal(deepseek.compat.maxTokensField, 'max_tokens');
  assert.deepEqual(deepseek.compat.chatTemplateKwargs, { thinking: { $var: 'thinking.enabled' } });
  assert.equal(api.getModel('inferx', 'GLM-fixture').reasoning, true);
  assert.equal(api.getModel('inferx', 'GLM-fixture').contextWindow, 32000);
  assert.equal(api.getModel('inferx', 'DeepSeek-no-thinking').reasoning, false);
  assert.equal(api.getModel('inferx', 'Qwen-fixture').reasoning, false);
  assert.equal(api.getModel('inferx', 'Qwen-fixture').contextWindow, 128000);
  assert.equal(api.getModel('inferx', 'Qwen-fixture').maxTokens, 16384);
  assert.equal(api.getModel('inferx', 'small-fixture').maxTokens, 1024);
  assert.ok(models.every(model => model.input.join() === 'text'));
  assert.equal(readFileSync(path.join(root, 'models-store.json'), 'utf8').includes(KEY), false);
}));

test('catalogue restores offline, observes 24-hour TTL, forces refresh, and replaces removed endpoints', () => fixture(async root => {
  let clock = Date.now(), requests = 0, generation = 1;
  const dependencies = { now: () => clock, fetch: async () => { requests++; return json([{ id: `model-${generation}` }]); } };
  const api = await runtime(root, dependencies); await api.setRuntimeApiKey('inferx', KEY);
  await api.refresh(options); assert.equal(requests, 1);
  await api.refresh(options); assert.equal(requests, 1);
  generation++; await api.refresh({ ...options, force: true }); assert.equal(requests, 2);
  assert.equal(api.getModel('inferx', 'model-1'), undefined); assert.ok(api.getModel('inferx', 'model-2'));
  clock += 24 * 60 * 60 * 1000; generation++;
  await api.refresh(options); assert.equal(requests, 3); assert.ok(api.getModel('inferx', 'model-3'));
  const restored = await runtime(root, { now: () => clock, fetch: () => { assert.fail('offline restoration must not fetch'); } });
  await restored.setRuntimeApiKey('inferx', KEY); await restored.refresh({ allowNetwork: false, force: true, providers: ['inferx'] });
  assert.ok(restored.getAvailableSnapshot().some(model => model.provider === 'inferx' && model.id === 'model-3'));
  assert.equal(requests, 3);
}));

test('cached compatibility is rebuilt from current code and corrupt/future caches trigger discovery', () => fixture(async root => {
  const api = await runtime(root, { fetch: async () => json([{ id: 'GLM-test', context_window: 80000, max_tokens: 2000 }]) });
  await api.setRuntimeApiKey('inferx', KEY); await api.refresh(options);
  const file = path.join(root, 'models-store.json'), cache = JSON.parse(readFileSync(file, 'utf8'));
  cache.inferx.models[0].compat = { supportsDeveloperRole: true }; cache.inferx.models[0].reasoning = false;
  writeFileSync(file, JSON.stringify(cache));
  let requests = 0;
  const restored = await runtime(root, { fetch: async () => { requests++; return json([{ id: 'repaired' }]); } });
  assert.equal(restored.getModel('inferx', 'GLM-test').compat.supportsDeveloperRole, false);
  assert.equal(restored.getModel('inferx', 'GLM-test').reasoning, true);
  cache.inferx.models[0].id = null; writeFileSync(file, JSON.stringify(cache));
  await restored.setRuntimeApiKey('inferx', KEY); await restored.refresh(options);
  assert.equal(requests, 1); assert.ok(restored.getModel('inferx', 'repaired'));
  const future = JSON.parse(readFileSync(file, 'utf8')); future.inferx.checkedAt = Date.now() + 86400000;
  writeFileSync(file, JSON.stringify(future)); await restored.refresh(options); assert.equal(requests, 2);
}));

test('HTTP, empty, malformed, oversized and network failures retain the cache and report no secrets', () => fixture(async root => {
  let response = () => json([{ id: 'cached-model' }]);
  const api = await runtime(root, { fetch: async () => response() }); await api.setRuntimeApiKey('inferx', KEY); await api.refresh(options);
  const before = readFileSync(path.join(root, 'models-store.json'), 'utf8');
  for (const failure of [
    () => new Response(KEY, { status: 401 }), () => new Response(KEY, { status: 503 }),
    () => json([]), () => json([null, {}]), () => new Response(`not json ${KEY}`),
    () => new Response(KEY, { headers: { 'content-length': '2000000' } }),
    () => { throw new Error(`untrusted failure echoing ${KEY}`); },
  ]) {
    response = failure; const result = await api.refresh({ ...options, force: true });
    assert.equal(result.errors.size, 1); assert.equal(result.errors.get('inferx').message.includes(KEY), false);
    assert.match(result.errors.get('inferx').message, /Cached models/);
    assert.ok(api.getAvailableSnapshot().some(model => model.id === 'cached-model'));
    assert.equal(readFileSync(path.join(root, 'models-store.json'), 'utf8'), before);
  }
}));

test('cancellation cannot publish a late catalogue or remove existing choices', () => fixture(async root => {
  let slow = false;
  const api = await runtime(root, { fetch: async (_url, { signal }) => {
    if (slow) await new Promise((resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); });
    return json([{ id: slow ? 'must-not-publish' : 'usable' }]);
  } });
  await api.setRuntimeApiKey('inferx', KEY); await api.refresh(options);
  slow = true; const controller = new AbortController();
  const operation = api.refresh({ ...options, force: true, signal: controller.signal });
  setTimeout(() => controller.abort(), 25); const result = await operation;
  assert.equal(result.aborted, true); assert.ok(api.getModel('inferx', 'usable'));
  assert.equal(api.getModel('inferx', 'must-not-publish'), undefined);
  assert.equal(JSON.parse(readFileSync(path.join(root, 'models-store.json'), 'utf8')).inferx.models[0].id, 'usable');
}));

test('InferX token overrides retain true catalogue defaults across refresh and restart', () => fixture(async root => {
  const dependencies = { fetch: async () => json([{ id: 'GLM-limits', context_window: 90000, max_tokens: 5000 }]) };
  const api = await runtime(root, dependencies); await api.setRuntimeApiKey('inferx', KEY); await api.refresh(options);
  const manager = new ModelOverrides(root), key = 'inferx/GLM-limits';
  manager.set(api, key, { contextWindow: 64000, maxTokens: 2048 }); await api.refresh({ ...options, force: true });
  assert.deepEqual(manager.list(api).find(model => model.key === key).defaults, { contextWindow: 90000, maxTokens: 5000 });
  assert.deepEqual(manager.list(api).find(model => model.key === key).effective, { contextWindow: 64000, maxTokens: 2048 });
  const restored = await runtime(root, dependencies); await restored.setRuntimeApiKey('inferx', KEY);
  assert.deepEqual(manager.list(restored).find(model => model.key === key).defaults, { contextWindow: 90000, maxTokens: 5000 });
  manager.set(restored, key, {}); await restored.refresh({ allowNetwork: false, providers: ['inferx'] });
  assert.equal(restored.getModel('inferx', 'GLM-limits').contextWindow, 90000);
  assert.equal(restored.getModel('inferx', 'GLM-limits').maxTokens, 5000);
}));

const events = text => [
  { choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] },
  { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 } },
].map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n';
const context = { messages: [{ role: 'system', content: 'Be helpful.', sections: [], timestamp: 1 }, { role: 'user', content: 'Hello', timestamp: 2 }] };

test('native completions use InferX system/max_tokens/thinking wire format and Pi streaming', () => fixture(async root => {
  const api = await runtime(root, { fetch: async () => json([{ id: 'GLM-wire' }]) }); await api.setRuntimeApiKey('inferx', KEY); await api.refresh(options);
  for (const thinking of ['off', 'high']) {
    let observed;
    const result = await api.completeSimple(api.getModel('inferx', 'GLM-wire'), context, {
      reasoning: thinking === 'off' ? undefined : thinking, maxTokens: 128, fetch: async (url, init) => { observed = { url, headers: new Headers(init.headers), body: JSON.parse(init.body) }; return new Response(events('InferX works.'), { headers: { 'content-type': 'text/event-stream' } }); },
    });
    assert.equal(result.stopReason, 'stop', result.errorMessage); assert.equal(result.content.find(part => part.type === 'text').text, 'InferX works.');
    assert.equal(observed.headers.get('authorization'), `Bearer ${KEY}`); assert.equal(observed.url, `${INFERX_BASE_URL}/chat/completions`);
    assert.equal(observed.body.messages[0].role, 'system'); assert.equal(observed.body.max_tokens, 128); assert.equal(observed.body.max_completion_tokens, undefined);
    assert.deepEqual(observed.body.chat_template_kwargs, { thinking: thinking !== 'off' });
    assert.equal(result.usage.totalTokens, 9);
  }
}));

test('InferX reuses Pi tool streaming and supports empty and Unicode responses', () => fixture(async root => {
  const api = await runtime(root, { fetch: async () => json([{ id: 'Qwen-tools' }]) }); await api.setRuntimeApiKey('inferx', KEY); await api.refresh(options);
  const model = api.getModel('inferx', 'Qwen-tools');
  for (const text of ['', 'Hello 世界 🦉']) {
    const result = await api.completeSimple(model, context, { fetch: async () => new Response(events(text), { headers: { 'content-type': 'text/event-stream' } }) });
    assert.equal(result.stopReason, 'stop', result.errorMessage); assert.equal(result.content.filter(part => part.type === 'text').map(part => part.text).join(''), text);
  }
  let body;
  const chunks = [
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_fixture', type: 'function', function: { name: 'read_file', arguments: '{"path":' } }] }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"notes.txt"}' } }] }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
  ].map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n';
  const result = await api.completeSimple(model, { ...context, tools: [{ name: 'read_file', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } }] }, {
    fetch: async (_url, init) => { body = JSON.parse(init.body); return new Response(chunks, { headers: { 'content-type': 'text/event-stream' } }); },
  });
  assert.equal(result.stopReason, 'toolUse', result.errorMessage); assert.equal(body.tools[0].function.name, 'read_file');
  assert.deepEqual(result.content.find(part => part.type === 'toolCall').arguments, { path: 'notes.txt' });
  assert.equal(body.chat_template_kwargs, undefined, 'Qwen is not advertised as a separate reasoning stream');
}));

test('DocFoo gets an isolated InferX transport snapshot, unaffected by its own bundled discovery provider', () => fixture(async root => {
  const api = await runtime(root, { fetch: async () => json([{ id: 'GLM-docfoo', context_window: 90000, max_tokens: 5000 }]) });
  await api.setRuntimeApiKey('inferx', KEY); await api.refresh(options);
  const manager = new ModelOverrides(root); manager.set(api, 'inferx/GLM-docfoo', { maxTokens: 2048 }); await api.refresh({ allowNetwork: false, providers: ['inferx'] });
  const bridge = docfooConnections(() => api, path.join(root, 'connections'), () => null, key => manager.keys().has(key));
  const option = bridge.options().find(model => model.key === 'inferx/GLM-docfoo'); assert.equal(option.vision, false); assert.equal(option.overridden, true);
  const connection = await bridge.prepare(option.key, new AbortController().signal);
  const previous = process.env.PIKINS_DOCFOO_API_KEY;
  try {
    const file = path.join(connection.env.DOCFOO_AGENT_DIR, 'models.json'), text = readFileSync(file, 'utf8');
    assert.equal(text.includes(KEY), false); assert.equal(connection.model, 'pikins-inferx/GLM-docfoo');
    assert.equal(connection.env.INFERX_API_KEY, '', 'the child cannot rediscover InferX using an ambient key');
    assert.equal(JSON.parse(text).providers['pikins-inferx'].models[0].maxTokens, 2048);
    process.env.PIKINS_DOCFOO_API_KEY = connection.env.PIKINS_DOCFOO_API_KEY;
    const child = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: file });
    child.registerProvider('inferx', { name: 'InferX', baseUrl: INFERX_BASE_URL, api: 'openai-completions', apiKey: '$INFERX_API_KEY', models: [] });
    await child.refresh({ allowNetwork: false });
    const model = child.getModel('pikins-inferx', 'GLM-docfoo'); assert.ok(model); assert.equal(model.maxTokens, 2048);
    let body;
    const result = await child.completeSimple(model, context, { fetch: async (_url, init) => { body = JSON.parse(init.body); return new Response(events('DocFoo InferX works.'), { headers: { 'content-type': 'text/event-stream' } }); } });
    assert.equal(result.stopReason, 'stop', result.errorMessage); assert.equal(body.model, 'GLM-docfoo'); assert.equal(body.max_tokens, 2048); assert.deepEqual(body.chat_template_kwargs, { thinking: false });
  } finally {
    if (previous === undefined) delete process.env.PIKINS_DOCFOO_API_KEY; else process.env.PIKINS_DOCFOO_API_KEY = previous;
    await connection.close(); assert.equal(existsSync(connection.env.DOCFOO_AGENT_DIR), false);
  }
}));
