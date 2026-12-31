import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { createModels, InMemoryCredentialStore, Type } from '@earendil-works/pi-ai';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { pikinsProvider } from '../client.mjs';
import { MODEL_ID, MODEL_KEY, PUBLIC_KEY } from '../identity.mjs';
import { cleanMetadata, FALLBACK_METADATA, publicModel } from '../metadata.mjs';
import { createWorker } from '../worker.mjs';
import { docfooConnections } from '../../dist/main/docfoo/docfoo-connection.js';

const fixture = async work => { const root = mkdtempSync(path.join(tmpdir(), 'pikins-free-')); try { await work(root); } finally { rmSync(root, { recursive: true, force: true }); } };
const create = root => ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: path.join(root, 'models.json'), modelsStorePath: path.join(root, 'models-store.json'), refreshOnCreate: false });
async function settle(runtime) { await runtime.refresh({ allowNetwork: false }); await runtime.refresh({ allowNetwork: false }); }
const remote = overrides => Response.json({ data: [{ ...publicModel(FALLBACK_METADATA), ...overrides }] });

test('one free model is available offline with no credentials or login method; placeholder never sends requests', async () => {
  const models = createModels(); let calls = 0;
  models.setProvider(pikinsProvider({ baseUrl: 'https://undeployed.example.invalid/v1', fetch: async () => { calls++; throw new Error(); } }));
  await models.refresh({ allowNetwork: false });
  const available = await models.getAvailable();
  assert.equal(available.length, 1); assert.equal(`${available[0].provider}/${available[0].id}`, MODEL_KEY);
  assert.equal(available[0].name, 'Cosmic Pikins (free)'); assert.equal(available[0].cost.output, 0);
  assert.equal(models.getProvider('pikins').name, 'PiKins'); assert.equal(models.getProvider('pikins').auth.apiKey.login, undefined);
  assert.equal((await models.getAuth(available[0])).auth.apiKey, PUBLIC_KEY);
  const response = await models.completeSimple(available[0], { messages: [{ role: 'user', content: 'Hello', timestamp: 1 }] }, { reasoning: 'low' });
  assert.equal(response.stopReason, 'error'); assert.match(response.errorMessage, /not been deployed/); assert.equal(calls, 0);
});

test('Pi runtime persists vetted capabilities, restores offline, respects endpoint/TTL and forced refresh', () => fixture(async root => {
  let calls = 0, time = Date.now();
  const provider = () => pikinsProvider({ baseUrl: 'https://worker.test/v1', now: () => time, fetch: async () => { calls++; return remote({ context_window: 50000, max_tokens: 4000, baseUrl: 'https://evil.test', headers: { authorization: 'secret' } }); } });
  const runtime = await create(root); runtime.registerNativeProvider(provider()); await settle(runtime);
  await runtime.refresh({ providers: ['pikins'], allowNetwork: true, force: true });
  assert.equal(calls, 1); assert.equal(runtime.getModel('pikins', MODEL_ID).contextWindow, 50000);
  assert.equal(runtime.getModel('pikins', MODEL_ID).baseUrl, 'https://worker.test/v1'); assert.equal(runtime.getModel('pikins', MODEL_ID).headers, undefined);
  const restarted = await create(root); restarted.registerNativeProvider(provider()); await settle(restarted);
  await restarted.refresh({ providers: ['pikins'], allowNetwork: false });
  assert.equal(restarted.getModel('pikins', MODEL_ID).maxTokens, 4000); assert.equal(calls, 1);
  await restarted.refresh({ providers: ['pikins'], allowNetwork: true }); assert.equal(calls, 1);
  await restarted.refresh({ providers: ['pikins'], allowNetwork: true, force: true }); assert.equal(calls, 2);
  time += 300001; await restarted.refresh({ providers: ['pikins'], allowNetwork: true }); assert.equal(calls, 3);
  const changed = await create(root); changed.registerNativeProvider(pikinsProvider({ baseUrl: 'https://other.test/v1' })); await settle(changed);
  await changed.refresh({ providers: ['pikins'], allowNetwork: false });
  assert.equal(changed.getModel('pikins', MODEL_ID).contextWindow, FALLBACK_METADATA.context_window);
  const persisted = readFileSync(path.join(root, 'models-store.json'), 'utf8');
  assert.ok(!persisted.includes('evil.test')); assert.ok(!persisted.includes('authorization'));
}));

test('capability validation preserves Pi chat-template controls but drops URLs, headers and arbitrary fields', () => {
  const metadata = cleanMetadata({ ...FALLBACK_METADATA, baseUrl: 'https://evil.test', compat: { thinkingFormat: 'chat-template', chatTemplateKwargs: { enable_thinking: { $var: 'thinking.enabled', omitWhenOff: true }, bogus: { $var: 'process.env' } }, thinkingTokenBudgetField: 'thinking_token_budget', headers: { authorization: 'secret' } } });
  assert.equal(metadata.compat.thinkingFormat, 'chat-template');
  assert.deepEqual(metadata.compat.chatTemplateKwargs.enable_thinking, { $var: 'thinking.enabled', omitWhenOff: true });
  assert.equal(metadata.compat.chatTemplateKwargs.bogus, undefined); assert.equal(metadata.compat.headers, undefined); assert.equal(metadata.baseUrl, undefined);
});

test('invalid catalogues retain bundled model and cannot add models, change identity, or leak errors', async () => {
  for (const payload of [{ data: [{ ...publicModel(FALLBACK_METADATA), id: 'different' }] }, { data: [{ ...publicModel(FALLBACK_METADATA), max_tokens: 0 }] }, { data: [] }]) {
    const models = createModels();
    models.setProvider(pikinsProvider({ baseUrl: 'https://worker.test/v1', fetch: async () => Response.json(payload) }));
    const result = await models.refresh();
    assert.equal(result.errors.size, 1); assert.equal(models.getModels().length, 1);
    assert.equal(models.getModels()[0].id, MODEL_ID); assert.equal(models.getModels()[0].maxTokens, 8192);
  }
});

test('Cosmic is a supported private managed DocFoo connection without any upstream credentials', () => fixture(async root => {
  const runtime = await create(root); runtime.registerNativeProvider(pikinsProvider()); await settle(runtime);
  await runtime.refresh({ providers: ['pikins'], allowNetwork: false });
  const connections = docfooConnections(() => runtime, path.join(root, 'connections'), () => MODEL_KEY);
  assert.equal(connections.options().find(model => model.key === MODEL_KEY).vision, false);
  const connection = await connections.prepare(MODEL_KEY, new AbortController().signal);
  try {
    const config = JSON.parse(readFileSync(path.join(connection.env.DOCFOO_AGENT_DIR, 'models.json'), 'utf8'));
    assert.equal(config.providers.pikins.models[0].id, MODEL_ID);
    assert.equal(config.providers.pikins.models[0].compat.thinkingFormat, 'chat-template');
    assert.equal(connection.env.PIKINS_DOCFOO_API_KEY, PUBLIC_KEY);
    assert.ok(!JSON.stringify(config).includes('OPENCODE_API_KEY'));
    assert.ok(!JSON.stringify(config).includes('INFERX_API_KEY'));
  } finally { await connection.close(); }
}));

for (const [label, metadata] of [
  ['InferX chat-template', FALLBACK_METADATA],
  ['OpenCode DeepSeek', { ...FALLBACK_METADATA, compat: { supportsStore: false, supportsDeveloperRole: false, maxTokensField: 'max_tokens', thinkingFormat: 'deepseek', requiresReasoningContentOnAssistantMessages: true } }],
]) test(`real Pi adapter streams reasoning/tools and replays results through Worker (${label})`, async () => {
  const outgoing = [];
  const worker = createWorker({ fetch: async (url, options) => {
    if (url.endsWith('/models')) return Response.json({ data: [] });
    const body = JSON.parse(options.body); outgoing.push({ body, headers: options.headers });
    const toolTurn = outgoing.length === 1;
    const message = toolTurn
      ? { role: 'assistant', content: null, reasoning_content: 'Inspect 🌌', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'echo', arguments: '{"text":"🌌"}' } }] }
      : { role: 'assistant', content: 'Done 🌌' };
    return Response.json({ choices: [{ index: 0, message, finish_reason: toolTurn ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 21, completion_tokens: 7, total_tokens: 28 } });
  } });
  const env = { UPSTREAM_BASE_URL: 'https://upstream.test/v1', UPSTREAM_MODEL: 'private', UPSTREAM_API_KEY: 'server-key', UPSTREAM_SESSION_HEADER: 'x-opencode-session', MODEL_METADATA: JSON.stringify(metadata) };
  const server = createServer(async (req, res) => {
    try {
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      const response = await worker.fetch(new Request(`http://localhost${req.url}`, { method: req.method, headers: req.headers, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) }), env);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) Readable.fromWeb(response.body).pipe(res); else res.end();
    } catch { res.writeHead(500); res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const models = createModels(); models.setProvider(pikinsProvider({ baseUrl: `http://127.0.0.1:${server.address().port}/v1` }));
    await models.refresh({ providers: ['pikins'], allowNetwork: true });
    const model = models.getModel('pikins', MODEL_ID);
    const context = { messages: [{ role: 'user', content: 'Echo the galaxy', timestamp: 1 }], tools: [{ name: 'echo', description: 'Echo', parameters: Type.Object({ text: Type.String() }) }] };
    const first = await models.completeSimple(model, context, { reasoning: 'low', sessionId: 'conversation-123' });
    assert.equal(first.stopReason, 'toolUse', first.errorMessage);
    assert.equal(first.content.find(block => block.type === 'toolCall').arguments.text, '🌌');
    assert.equal(first.content.find(block => block.type === 'thinking').thinking, 'Inspect 🌌');
    assert.equal(first.usage.input, 21); assert.equal(first.usage.cost.total, 0);
    context.messages.push(first, { role: 'toolResult', toolCallId: 'call_1', toolName: 'echo', content: [{ type: 'text', text: '🌌' }], isError: false, timestamp: 2 });
    const second = await models.completeSimple(model, context, { reasoning: 'low', sessionId: 'conversation-123' });
    assert.equal(second.stopReason, 'stop', second.errorMessage); assert.equal(second.content.find(block => block.type === 'text').text, 'Done 🌌');
    assert.equal(outgoing[0].headers.get('x-opencode-session'), 'conversation-123');
    assert.equal(outgoing[0].body.max_tokens, 8192);
    if (metadata.compat.thinkingFormat === 'chat-template') assert.deepEqual(outgoing[0].body.chat_template_kwargs, { thinking: true });
    else {
      assert.equal(outgoing[0].body.reasoning_effort, 'low');
      assert.equal(outgoing[1].body.messages.find(message => message.role === 'assistant').reasoning_content, 'Inspect 🌌');
    }
    assert.ok(outgoing[1].body.messages.some(message => message.role === 'tool'));
  } finally { await new Promise(resolve => server.close(resolve)); }
});
