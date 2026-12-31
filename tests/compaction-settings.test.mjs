import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { COMPACTION_THRESHOLDS, DEFAULT_COMPACTION_TOKENS, parseCompactionSettings, compactionSettings } from '../dist/shared/app/compaction.js';
import { Store, closeStores, writeProfile } from './profile-fixture.mjs';

test('compaction accepts exactly the five dropdown values, defaulting to decimal 232K', () => {
  assert.deepEqual(COMPACTION_THRESHOLDS, [58000, 116000, 232000, 464000, 928000]);
  assert.equal(DEFAULT_COMPACTION_TOKENS, 232000);
  for (const thresholdTokens of COMPACTION_THRESHOLDS) assert.deepEqual(parseCompactionSettings({ thresholdTokens }), { thresholdTokens });
  for (const thresholdTokens of [0, -1, 128000, 256000, 232001, 232000.1, NaN, Infinity, '232000', null, undefined]) assert.equal(parseCompactionSettings({ thresholdTokens }), null);
  for (const value of [undefined, null, [], 232000, '232K', {}]) assert.equal(parseCompactionSettings(value), null);
  assert.deepEqual(compactionSettings(undefined), { thresholdTokens: 232000 });
  assert.deepEqual(compactionSettings({ thresholdTokens: 128000 }), { thresholdTokens: 232000 });
});

test('global compaction settings migrate, persist across restart and leave bots unchanged', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-compaction-settings-'));
  try {
    const store = new Store(root), bots = JSON.stringify(store.data.bots);
    assert.deepEqual(store.data.compaction, { thresholdTokens: 232000 });
    await store.transaction(() => { store.data.compaction = { thresholdTokens: 928000 }; });
    const reopened = new Store(root);
    assert.deepEqual(reopened.data.compaction, { thresholdTokens: 928000 });
    assert.equal(JSON.stringify(reopened.data.bots), bots);
    delete reopened.data.compaction; writeProfile(reopened.file, reopened.data);
    const migrated = new Store(root); assert.deepEqual(migrated.data.compaction, { thresholdTokens: 232000 });
    migrated.data.compaction = { thresholdTokens: 128000 }; writeProfile(migrated.file, migrated.data);
    assert.deepEqual(new Store(root).data.compaction, { thresholdTokens: 232000 });
  } finally { await closeStores(root); rmSync(root, { recursive: true, force: true }); }
});
