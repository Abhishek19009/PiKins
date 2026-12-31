import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { InMemoryCredentialStore, getSupportedThinkingLevels } from '@earendil-works/pi-ai';
import { llamacppProvider, LLAMACPP_BASE_URL } from '../dist/main/providers/llamacpp.js';
import { AuthController } from '../dist/main/providers/auth.js';
import { ModelOverrides } from '../dist/main/providers/model-overrides.js';

const json = payload => new Response(JSON.stringify(payload), { headers: { 'content-type': 'application/json' } });
const options = { allowNetwork: true, providers: ['llamacpp'] };
async function fixture(work) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-llamacpp-'));
  try { await work(root); } finally { rmSync(root, { recursive: true, force: true }); }
}
async function runtime(root, fetch) {
  const api = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: path.join(root, 'models.json'), modelsStorePath: path.join(root, 'models-store.json') });
  api.registerNativeProvider(llamacppProvider({ fetch }));
  await api.refresh({ allowNetwork: false, providers: ['llamacpp'] });
  return api;
}
const listing = [{ id: 'local-model.gguf', meta: { n_ctx_train: 32768 } }];
const fetchListing = rows => async (url, init) => {
  assert.equal(init.redirect, 'error'); assert.equal(new Headers(init.headers).has('authorization'), false);
  if (url === `${LLAMACPP_BASE_URL}/models`) return json({ data: rows });
  const props=new URL(url);assert.equal(props.origin+props.pathname,'http://127.0.0.1:8080/props');
  if(props.search)assert.ok(rows.some(row=>row?.id===props.searchParams.get('model')));
  return json({ default_generation_settings: { params: { n_ctx: 8192 } } });
};

test('llama.cpp discovers the loaded model without login, keys, or persisted catalogue', () => fixture(async root => {
  const api = await runtime(root, fetchListing(listing));
  assert.equal(api.getAvailableSnapshot().filter(m => m.provider === 'llamacpp').length, 0);
  const result = await api.refresh(options); assert.equal(result.errors.size, 0);
  const model = api.getModel('llamacpp', 'local-model.gguf'); assert.ok(model);
  assert.equal(model.contextWindow, 8192); assert.equal(model.maxTokens, 4096);assert.deepEqual(getSupportedThinkingLevels(model),['off']);
  assert.equal(api.getAvailableSnapshot().filter(m => m.provider === 'llamacpp').length, 1);
  const auth = new AuthController(() => api, { sendPrompt() {}, sendEvent() {}, openExternal() {} });
  const provider = (await auth.providers()).find(p => p.id === 'llamacpp');
  assert.equal(provider.name, 'llama.cpp'); assert.equal(provider.methods.some(m => m.canLogin), false);
  assert.equal((await api.listCredentials()).some(c => c.providerId === 'llamacpp'), false);
  if (existsSync(path.join(root, 'models-store.json'))) assert.equal(readFileSync(path.join(root, 'models-store.json'), 'utf8').includes('local-model.gguf'), false);
}));

test('stopped, loading, empty, invalid and changed servers remove stale models', () => fixture(async root => {
  let rows = listing, stopped = false;
  const api = await runtime(root, async (...args) => { if (stopped) throw new Error('offline'); return fetchListing(rows)(...args); });
  await api.refresh(options);
  for (const empty of [[], [{ id: 'loading', meta: null }], [{ id: 'bad\nname' }], [{ id: 'unloaded', status: { value: 'unloaded' } }]]) {
    rows = empty; await api.refresh(options); assert.equal(api.getAvailableSnapshot().filter(m => m.provider === 'llamacpp').length, 0);
  }
  rows = [{ id: 'replacement' }]; await api.refresh(options); assert.ok(api.getModel('llamacpp', 'replacement')); assert.equal(api.getModel('llamacpp', 'local-model.gguf'), undefined);
  stopped = true; const result = await api.refresh(options); assert.equal(result.errors.size, 0); assert.equal(api.getModel('llamacpp', 'replacement'), undefined);
}));

test('offline override refresh retains the live model and true server defaults', () => fixture(async root => {
  let calls = 0;
  const api = await runtime(root, async (...args) => { calls++; return fetchListing(listing)(...args); });
  await api.refresh(options); const count = calls;
  const overrides = new ModelOverrides(root); overrides.set(api, 'llamacpp/local-model.gguf', { maxTokens: 1024 });
  await api.refresh({ allowNetwork: false, providers: ['llamacpp'] }); assert.equal(calls, count);
  assert.equal(api.getModel('llamacpp', 'local-model.gguf').maxTokens, 1024);
  assert.equal(overrides.list(api).find(m => m.provider === 'llamacpp').defaults.maxTokens, 4096);
}));

test('native llama.cpp completions use loopback, tools, max_tokens and no authorization header', () => fixture(async root => {
  const api = await runtime(root, fetchListing(listing)); await api.refresh(options);
  let observed;
  const chunks = [
    { choices: [{ index: 0, delta: { role: 'assistant', content: 'Local reply' }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 } },
  ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n';
  const result = await api.completeSimple(api.getModel('llamacpp', 'local-model.gguf'), {
    messages: [{ role: 'system', content: 'Help.', sections: [], timestamp: 1 }, { role: 'user', content: 'Hi', timestamp: 2 }],
    tools: [{ name: 'read_file', description: 'Read', parameters: { type: 'object', properties: { path: { type: 'string' } } } }],
  }, { maxTokens: 128, fetch: async (url, init) => { observed = { url, headers: new Headers(init.headers), body: JSON.parse(init.body) }; return new Response(chunks, { headers: { 'content-type': 'text/event-stream' } }); } });
  assert.equal(result.stopReason, 'stop', result.errorMessage); assert.equal(result.content[0].text, 'Local reply');
  assert.equal(observed.url, `${LLAMACPP_BASE_URL}/chat/completions`); assert.equal(observed.headers.has('authorization'), false);
  assert.equal(observed.body.model, 'local-model.gguf'); assert.equal(observed.body.max_tokens, 128);
  assert.equal(observed.body.messages[0].role, 'system'); assert.equal(observed.body.tools[0].function.name, 'read_file');
}));

test('cancelled discovery never publishes a late model', async () => {
  let release, started;
  const gate = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { started = resolve; });
  const provider = llamacppProvider({ fetch: async (...args) => { started(); await gate; return fetchListing(listing)(...args); } });
  const controller = new AbortController(); let published = false;
  const pending = provider.refreshModels({ allowNetwork: true, signal: controller.signal, publish: async () => { published = true; return true; } });
  await entered; controller.abort(); release(); await assert.rejects(pending, /abort/i);
  assert.equal(published, false); assert.equal(provider.getModels().length, 0);
});

test('missing props falls back safely and only chat-capable loaded models are exposed', () => fixture(async root => {
  const api = await runtime(root, async url => {
    if (new URL(url).pathname==='/props') return new Response('', { status: 404 });
    return json({ data: [
      { id: 'vision', meta: { n_ctx_train: 16384 }, architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] } },
      { id: 'vision' }, { id: 'decision', architecture: { output_modalities: ['decisions'] } }, {}, null,
    ] });
  });
  await api.refresh(options); const models = api.getAvailableSnapshot().filter(m => m.provider === 'llamacpp');
  assert.equal(models.length, 1); assert.deepEqual(models[0].input, ['text', 'image']); assert.equal(models[0].contextWindow, 16384);
}));
