import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MODEL_KEY, MODEL_ID } from '../identity.mjs';
const electron = new URL('../../tests/fixtures/electron-stub.mjs', import.meta.url).href;
registerHooks({ resolve(specifier, context, next) { return specifier === 'electron' ? { url: electron, shortCircuit: true } : next(specifier, context); } });
const { Engine } = await import('../../dist/main/agents/engine.js');
const { Store, closeStores } = await import('../../tests/profile-fixture.mjs');

test('actual Engine startup registers a usable no-login Cosmic default before optional networking', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pikins-cosmic-startup-'));
  let engine;
  try {
    const store = new Store(root);
    engine = new Engine(store, {}, root, path.join(root, 'docfoo-home'));
    await engine.init();
    const runtime = engine.getRuntime();
    assert.ok(runtime.getAvailableSnapshot().some(model => model.provider === 'pikins' && model.id === MODEL_ID));
    assert.equal(runtime.getProviderAuthStatus('pikins').configured, true);
    const chief = store.data.bots.find(bot => bot.role === 'chief');
    assert.equal(chief.modelKey, MODEL_KEY);
    assert.equal(engine.selectedModel(chief).name, 'Cosmic Pikins (free)');
    assert.equal(store.data.docfoo.answerModelKey, MODEL_KEY);
    assert.equal(engine.selectedModel(chief).input.includes('image'), false);
    assert.notEqual(store.data.docfoo.readerModelKey, MODEL_KEY);
  } finally {
    await engine?.shutdownForUpdate(); await closeStores(root);
    rmSync(root, { recursive: true, force: true });
  }
});
