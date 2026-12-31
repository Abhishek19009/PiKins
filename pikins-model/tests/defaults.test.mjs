import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { applyUnsetDefaults, initialSelection, applyDocfooDefaults } from '../defaults.mjs';
import { MODEL_KEY } from '../identity.mjs';
import { Store, closeStores } from '../../tests/profile-fixture.mjs';
import { SubagentSetupRequests } from '../../dist/main/agents/subagent-setup.js';

const cosmic = { key: MODEL_KEY, name: 'Cosmic Pikins (free)', provider: 'pikins', vision: true, levels: ['low', 'high', 'max'] };

test('initial creation uses Cosmic/low, remembers explicit choices, and does not reroute missing models', () => {
  const models = [cosmic, { key: 'other/model', levels: ['off', 'high'] }];
  assert.deepEqual(initialSelection(null, models), { modelKey: MODEL_KEY, thinking: 'low' });
  assert.deepEqual(initialSelection({ modelKey: 'other/model', thinking: 'high' }, models), { modelKey: 'other/model', thinking: 'high' });
  assert.deepEqual(initialSelection({ modelKey: 'missing/model', thinking: 'high' }, models), { modelKey: '', thinking: '' });
  assert.deepEqual(initialSelection(null, []), { modelKey: '', thinking: '' });
  assert.deepEqual(initialSelection({ modelKey: MODEL_KEY, thinking: 'low' }, [{ ...cosmic, levels: ['off'] }]), { modelKey: MODEL_KEY, thinking: 'off' });
});

test('migration fills only truly unset ordinary bots, not DocFoo or explicit session/default choices', () => {
  const bots = [{ id: 'empty' }, { id: 'explicit', modelKey: 'other/model' }, { id: 'default', defaultModelKey: 'other/default' }, { id: 'session', sessionModelKey: 'other/session' }, { id: 'builtin-docfoo', modelKey: null }];
  applyUnsetDefaults(bots);
  assert.equal(bots[0].modelKey, MODEL_KEY); assert.equal(bots[0].thinking, 'low');
  assert.equal(bots[1].modelKey, 'other/model'); assert.equal(bots[2].modelKey, undefined); assert.equal(bots[3].modelKey, undefined); assert.equal(bots[4].modelKey, null);
});

test('DocFoo answer and vision-reader default to Cosmic/low; explicit selections and specialized settings remain', () => {
  const data = { answerThinking: 'off', readerThinking: 'off', decisionModel: 'typesafe/jev-1.13' };
  assert.equal(applyDocfooDefaults(data, [{ key: 'other/model', vision: true, levels: ['off'] }, cosmic], 'other/model'), true);
  assert.equal(data.answerModelKey, MODEL_KEY); assert.equal(data.readerModelKey, MODEL_KEY); assert.equal(data.answerThinking, 'low'); assert.equal(data.readerThinking, 'low');
  data.answerModelKey = 'saved/model'; data.readerModelKey = 'saved/reader';
  assert.equal(applyDocfooDefaults(data, [cosmic], MODEL_KEY), false); assert.equal(data.answerModelKey, 'saved/model'); assert.equal(data.decisionModel, 'typesafe/jev-1.13');
  const textOnly = {};
  applyDocfooDefaults(textOnly, [{ ...cosmic, vision: false }], null);
  assert.equal(textOnly.readerModelKey, undefined);
});

test('fresh Chief, bot creation dialog and subagent setup share the free default; migration persists safely', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pikins-free-profile-'));
  try {
    const store = new Store(root), chief = store.data.bots.find(bot => bot.role === 'chief');
    assert.equal(chief.modelKey, MODEL_KEY); assert.equal(chief.defaultModelKey, MODEL_KEY); assert.equal(chief.thinking, 'low');
    assert.equal(store.data.bots.find(bot => bot.id === 'builtin-docfoo').modelKey, null);
    assert.deepEqual(initialSelection(store.data.lastBotSelection, [cosmic]), { modelKey: MODEL_KEY, thinking: 'low' });
    const setup = new SubagentSetupRequests(store, () => [cosmic], bot => ({ modelKey: bot.modelKey, thinking: bot.thinking }));
    assert.deepEqual(setup.values(chief).explore, { modelKey: MODEL_KEY, thinking: 'low' });
    const explicit = await store.addBot('Explicit', '#123456', '', { modelKey: 'other/model', thinking: 'high' });
    chief.modelKey = chief.defaultModelKey = null; chief.thinking = chief.defaultThinking = null;
    await store.save();
    const reopened = new Store(root);
    assert.equal(reopened.bot(chief.id).modelKey, MODEL_KEY); assert.equal(reopened.bot(explicit.id).modelKey, 'other/model');
    assert.deepEqual(reopened.data.lastBotSelection, { modelKey: 'other/model', thinking: 'high' });
    assert.equal(new Store(root).bot(chief.id).modelKey, MODEL_KEY);
  } finally { await closeStores(root); rmSync(root, { recursive: true, force: true }); }
});

test('desktop packaging includes only the public client modules, not Worker config/secrets/deployment dependencies', () => {
  const packageJson = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const entries = packageJson.build.files.filter(file => file.startsWith('pikins-model/'));
  assert.deepEqual(entries.sort(), ['pikins-model/client.mjs', 'pikins-model/defaults.mjs', 'pikins-model/identity.mjs', 'pikins-model/metadata.mjs']);
});
