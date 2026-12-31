import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveModel, configurationForModel } from '../configure.mjs';
import { inferxProvider } from '../../dist/main/providers/inferx.js';

const template = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
const id = 'deepseek-v4-flash-0731';
const fixtureKey = 'inferx-configuration-test-not-a-real-secret';
const dependencies = {
  env: { INFERX_API_KEY: fixtureKey },
  loadInferx: async () => ({ inferxProvider: () => inferxProvider({ fetch: async (url, options) => {
    assert.equal(url, 'https://model.inferx.net/endpoints/v1/models');
    assert.equal(options.headers.Authorization, `Bearer ${fixtureKey}`);
    assert.equal(options.redirect, 'error');
    return Response.json({ data: [{ id, context_window: 128000, max_tokens: 16384 }] });
  } }) }),
};

test('InferX discovery reuses the app native adapter and selects the exact requested model', async () => {
  const model = await resolveModel('inferx', id, dependencies);
  assert.equal(model.id, id); assert.equal(model.api, 'openai-completions');
  assert.equal(model.compat.thinkingFormat, 'chat-template');
  assert.deepEqual(model.input, ['text']);
  assert.equal(await resolveModel('inferx', 'missing-model', dependencies), undefined);
});

test('InferX configuration carries verified metadata, removes OpenCode routing, and never writes credentials', async () => {
  const model = await resolveModel('inferx', id, dependencies);
  const config = configurationForModel(template, 'inferx', { ...model, headers: { authorization: fixtureKey } });
  assert.match(config, /UPSTREAM_MODEL = "deepseek-v4-flash-0731"/);
  assert.match(config, /UPSTREAM_SESSION_HEADER = ""/);
  assert.ok(!config.includes(fixtureKey));
  const encoded = config.match(/^MODEL_METADATA = (.*)$/m)[1];
  const metadata = JSON.parse(JSON.parse(encoded));
  assert.equal(metadata.context_window, model.contextWindow); assert.equal(metadata.max_tokens, model.maxTokens);
  assert.equal(metadata.compat.thinkingFormat, 'chat-template');
  assert.deepEqual(metadata.compat.chatTemplateKwargs.thinking, { $var: 'thinking.enabled' });
  assert.equal(metadata.headers, undefined);
});

test('built-in OpenAI-compatible providers remain configurable; unsupported protocols/missing credentials are rejected', async () => {
  const model = await resolveModel('opencode-go', 'deepseek-v4.1-flash');
  assert.match(configurationForModel(template, 'opencode-go', model), /UPSTREAM_SESSION_HEADER = "x-opencode-session"/);
  assert.throws(() => configurationForModel(template, 'missing', undefined), /available Pi model/);
  assert.throws(() => configurationForModel(template, 'native', { api: 'anthropic-messages' }), /openai-completions/);
  await assert.rejects(resolveModel('inferx', id, { env: {} }), /INFERX_API_KEY/);
});
