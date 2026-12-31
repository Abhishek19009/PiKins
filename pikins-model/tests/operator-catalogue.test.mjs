import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createModels, createProvider, envApiKeyAuth } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { inferxProvider } from '../../dist/main/providers/inferx.js';
import { createCatalogue } from '../operator/catalogue.mjs';
import { connectionFor, makeRedactor, modelView } from '../operator/common.mjs';

const secret = 'operator-catalogue-test-key';
const model = { id: 'model', name: 'Example', provider: 'example', api: 'openai-completions', baseUrl: 'https://api.example.test/v1', contextWindow: 32000, maxTokens: 4000, reasoning: false, input: ['text'], cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0 } };
const environment = { EXAMPLE_API_KEY: secret, INFERX_API_KEY: secret };
function models() {
  const collection = createModels({ authContext: { env: async name => environment[name], fileExists: async () => false } });
  const provider = (id, envName, models) => createProvider({ id, name: id, auth: { apiKey: envApiKeyAuth('API key', [envName]) }, models, api: openAICompletionsApi() });
  collection.setProvider(provider('example', 'EXAMPLE_API_KEY', [model, { ...model, id: 'native-api', api: 'anthropic-messages' }, { ...model, id: 'bad-endpoint', baseUrl: 'https://api.example.test/{tenant}/v1' }]));
  collection.setProvider(provider('unconfigured', 'NOT_PRESENT', [{ ...model, provider: 'unconfigured' }]));
  return collection;
}

test('catalogue shows only credential-configured OpenAI-compatible models and never exposes credentials/endpoints', async () => {
  let discovers = 0, clock = 1;
  const catalogue = createCatalogue({ env: environment, createModels: models, now: () => clock, loadNative: async () => [inferxProvider({ fetch: async () => { discovers++; return Response.json({ data: [{ id: 'deepseek-example' }] }); } })] });
  const first = await catalogue.refresh();
  assert.deepEqual(first.models.map(row => row.key), ['example/model', 'inferx/deepseek-example']);
  assert.deepEqual(first.models[0].pricing, { input: 1, output: 2, cacheRead: 0.1 });
  assert.equal(first.models[1].pricing, null);
  assert.ok(first.warnings.some(message => message.includes('endpoint preparation')));
  assert.ok(!JSON.stringify(first).includes(secret)); assert.ok(!JSON.stringify(first).includes('api.example.test'));
  assert.equal(catalogue.keyFor('model', model.baseUrl), 'example/model');
  const connection = await catalogue.connection('example/model'); assert.equal(connection.key, secret);
  await assert.rejects(catalogue.connection('unconfigured/model'), /not in the configured/);
  await catalogue.refresh(); assert.equal(discovers, 1);
  await catalogue.refresh(true); assert.equal(discovers, 2);
  clock += 300001; await catalogue.refresh(); assert.equal(discovers, 3);
});

test('discovery failures appear as sanitized warnings without hiding other providers', async () => {
  const catalogue = createCatalogue({ env: environment, createModels: models, loadNative: async () => [inferxProvider({ fetch: async () => { throw new Error(secret); } })] });
  const first = await catalogue.refresh();
  assert.equal(first.models.length, 1); assert.equal(first.models[0].key, 'example/model');
  assert.ok(first.warnings.some(message => message.includes('InferX'))); assert.ok(!JSON.stringify(first).includes(secret));
});

test('missing compiled adapters produce an actionable warning and leave ordinary providers available', async () => {
  const catalogue = createCatalogue({ env: environment, createModels: models, loadNative: async () => { throw new Error('not built'); } });
  const first = await catalogue.refresh();
  assert.equal(first.models[0].key, 'example/model'); assert.match(first.warnings[0], /npm run build/);
});

test('connection snapshots handle auth-derived endpoints/headers but reject unsafe URLs and credentials', () => {
  const snapshot = connectionFor(model, { auth: { apiKey: secret, baseUrl: 'https://tenant.test/v1', headers: { 'x-tenant': 'example', authorization: 'ignored', cookie: 'ignored' } } });
  assert.equal(snapshot.model.baseUrl, 'https://tenant.test/v1'); assert.deepEqual(snapshot.headers, { 'x-tenant': 'example' });
  for (const baseUrl of ['http://unsafe.test', 'https://user:password@example.test', 'https://example.test?token=secret', 'https://api.test/{tenant}']) assert.throws(() => connectionFor({ ...model, baseUrl }, { auth: { apiKey: secret } }));
  assert.throws(() => connectionFor(model, { auth: { apiKey: 'bad\nkey' } }), /line breaks/);
  assert.equal(modelView({ ...model, cost: { input: 0, output: 0 } }, 'Example').pricing, null);
  assert.equal(modelView({ ...model, provider: 'inferx' }, 'InferX').pricing, null);
});

test('redaction strips known secrets, bearer credentials, URL passwords and ANSI escapes', () => {
  const clean = makeRedactor({ API_KEY: secret }, ['private-header']);
  const text = clean(`\x1b[31m${secret} private-header Bearer arbitrary-secret https://user:password@api.test/v1`);
  for (const value of [secret, 'private-header', 'arbitrary-secret', 'password', '\x1b']) assert.ok(!text.includes(value));
});
