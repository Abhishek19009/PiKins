import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { modelThinkingLevels, initialBotSelection, validateBotSelection } from '../dist/shared/agents/bot-selection.js';
import { Store, closeStores } from './profile-fixture.mjs';

async function withTempStore(run) {
  const root = mkdtempSync(path.join(tmpdir(), 'pikins-selection-'));
  try { return await run(root); } finally { await closeStores(root); rmSync(root, { recursive: true, force: true }); }
}

test('creation selection requires an available model and one of its supported thinking levels', () => {
  const models = [
    { key: 'provider:reasoning', name: 'Reasoning model', provider: 'provider', levels: ['off', 'low', 'high'] },
    { key: 'provider:plain', name: 'Plain model', provider: 'provider', levels: ['off'] },
  ];
  assert.deepEqual(validateBotSelection(models, 'provider:reasoning', 'high'), {
    modelKey: 'provider:reasoning', thinking: 'high',
  });
  assert.throws(() => validateBotSelection(models, '', 'high'), /Select a model/);
  assert.throws(() => validateBotSelection(models, undefined, 'high'), /Select a model/);
  assert.throws(() => validateBotSelection(models, 'provider:missing', 'high'), /Model unavailable/);
  assert.throws(() => validateBotSelection(models, 'provider:reasoning', ''), /Select a thinking level/);
  assert.throws(() => validateBotSelection(models, 'provider:reasoning', undefined), /Select a thinking level/);
  assert.throws(() => validateBotSelection(models, 'provider:reasoning', 'medium'), /not supported/);
  assert.throws(() => validateBotSelection(models, 'provider:plain', 'low'), /not supported/);
});

test('model thinking levels follow reasoning, explicit exclusions, and mapped xhigh/max opt-ins', () => {
  assert.deepEqual(modelThinkingLevels({ reasoning: false, thinkingLevelMap: { low: 'low' } }), ['off']);
  assert.deepEqual(modelThinkingLevels({ reasoning: true }), ['off', 'minimal', 'low', 'medium', 'high']);
  assert.deepEqual(modelThinkingLevels({
    reasoning: true,
    thinkingLevelMap: { off: null, low: null, medium: 'medium', xhigh: 'xhigh', max: 'max' },
  }), ['minimal', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(modelThinkingLevels({
    reasoning: true,
    thinkingLevelMap: { xhigh: null, max: null },
  }), ['off', 'minimal', 'low', 'medium', 'high']);
});

test('without the bundled model first-bot selection stays blank; explicit choices are reused only while available and supported', () => {
  const models = [{ key: 'provider:model', name: 'Model', provider: 'provider', levels: ['off', 'low', 'high'] }];
  assert.deepEqual(initialBotSelection(undefined, models), { modelKey: '', thinking: '' });
  assert.deepEqual(initialBotSelection({ modelKey: 'provider:model', thinking: 'high' }, models), {
    modelKey: 'provider:model', thinking: 'high',
  });
  assert.deepEqual(initialBotSelection({ modelKey: 'provider:gone', thinking: 'high' }, models), {
    modelKey: '', thinking: '',
  });
  assert.deepEqual(initialBotSelection({ modelKey: 'provider:model', thinking: 'max' }, models), {
    modelKey: 'provider:model', thinking: '',
  });
});

test('Store.addBot saves the selected model and thinking as actual and default choices', () => withTempStore(async root => {
  const store = new Store(root);
  const selection = { modelKey: 'provider:model', thinking: 'high' };
  const bot = await store.addBot('Researcher', '#123456', 'Follow the brief', selection);
  assert.equal(bot.modelKey, selection.modelKey);
  assert.equal(bot.defaultModelKey, selection.modelKey);
  assert.equal(bot.thinking, selection.thinking);
  assert.equal(bot.defaultThinking, selection.thinking);

  const reopened = new Store(root);
  const saved = reopened.bot(bot.id);
  assert.equal(saved.modelKey, selection.modelKey);
  assert.equal(saved.defaultModelKey, selection.modelKey);
  assert.equal(saved.thinking, selection.thinking);
  assert.equal(saved.defaultThinking, selection.thinking);
}));

test('last successful creation selection persists across reopen', () => withTempStore(async root => {
  const store = new Store(root);
  await store.addBot('Earlier', '#123456', '', { modelKey: 'provider:earlier', thinking: 'off' });
  const selection = { modelKey: 'provider:last-used', thinking: 'medium' };
  await store.addBot('Chosen', '#abcdef', '', selection);
  selection.thinking = 'high';
  assert.deepEqual(new Store(root).data.lastBotSelection, { modelKey: 'provider:last-used', thinking: 'medium' });
}));

test('switching, editing, and deleting bots do not change the last creation selection', () => withTempStore(async root => {
  const store = new Store(root);
  const chief = store.data.bots[0];
  const selection = { modelKey: 'provider:last-used', thinking: 'xhigh' };
  const chosen = await store.addBot('Temporary bot', '#123456', '', selection);

  store.data.activeBotId = chief.id;
  chosen.modelKey = 'provider:edited';
  chosen.thinking = 'off';
  chosen.defaultModelKey = null;
  chosen.defaultThinking = null;
  await store.save();
  assert.deepEqual(store.data.lastBotSelection, selection);

  store.data.bots = store.data.bots.filter(bot => bot.id !== chosen.id);
  await store.save();
  assert.deepEqual(new Store(root).data.lastBotSelection, selection);
}));

test('Chief edits before the first user-created bot never seed creation choices on restart', () => withTempStore(async root => {
  const store = new Store(root);
  const chief = store.data.bots[0];
  chief.modelKey = chief.defaultModelKey = 'provider:chief-model';
  chief.thinking = chief.defaultThinking = 'high';
  await store.save();
  const reopened = new Store(root);
  assert.equal(reopened.data.lastBotSelection, null);
  assert.deepEqual(initialBotSelection(reopened.data.lastBotSelection, [{ key: chief.modelKey, levels: ['off', 'high'] }]), { modelKey: '', thinking: '' });
}));

test('fresh Chief selects Cosmic; legacy creation preferences are seeded best-effort once from saved choices', () => withTempStore(async root => {
  const fresh = new Store(root);
  const chief = fresh.data.bots[0];
  assert.equal(chief.role, 'chief');
  assert.equal(chief.modelKey, 'pikins/cosmic-pikins');
  assert.equal(chief.defaultModelKey, 'pikins/cosmic-pikins');
  assert.equal(chief.thinking, 'low');
  assert.equal(fresh.data.lastBotSelection, null);

  delete fresh.data.lastBotSelection;
  chief.modelKey = 'provider:actual';
  chief.thinking = 'medium';
  chief.defaultModelKey = 'provider:default';
  chief.defaultThinking = 'high';
  await fresh.save();
  const preferred = new Store(root);
  assert.deepEqual(preferred.data.lastBotSelection, { modelKey: 'provider:default', thinking: 'high' });

  delete preferred.data.lastBotSelection;
  const preferredChief = preferred.data.bots[0];
  preferredChief.defaultModelKey = null;
  preferredChief.defaultThinking = null;
  await preferred.save();
  const fallback = new Store(root);
  assert.deepEqual(fallback.data.lastBotSelection, { modelKey: 'provider:actual', thinking: 'medium' });

  delete fallback.data.lastBotSelection;
  fallback.data.bots[0].thinking = 'unsupported';
  await fallback.save();
  const unselected = new Store(root);
  assert.equal(unselected.data.lastBotSelection, null);
  unselected.data.bots[0].thinking = 'high';
  await unselected.save();
  assert.equal(new Store(root).data.lastBotSelection, null);
}));
