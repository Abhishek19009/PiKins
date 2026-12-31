import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_APPEARANCE, APPEARANCE_THEMES, APPEARANCE_CANVAS, normalizeAppearance, parseAppearance } from '../dist/shared/app/appearance.js';
import { Store, closeStores, profileText, writeProfile, failWrites } from './profile-fixture.mjs';
import { ViewUpdates } from '../dist/main/ipc/view-updates.js';
import { applyViewUpdate } from '../dist/shared/contracts/view-update.js';

test('appearance defaults migrate and malformed saved fields are normalized safely', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-appearance-'));
  try {
    const initial = new Store(root);
    assert.deepEqual(initial.data.appearance, DEFAULT_APPEARANCE);
    const oldData = { ...initial.data };
    delete oldData.appearance;
    writeProfile(initial.file, oldData);
    const migrated = new Store(root);
    assert.deepEqual(migrated.data.appearance, DEFAULT_APPEARANCE);
    assert.deepEqual(JSON.parse(profileText(migrated.file)).appearance, DEFAULT_APPEARANCE);

    const legacy = { theme: 'light', chatFontSize: 30, animations: false };
    writeProfile(migrated.file, { ...migrated.data, appearance: legacy });
    const upgraded = new Store(root);
    assert.deepEqual(upgraded.data.appearance, { ...legacy, chatWidth: 'adaptive' });
    assert.deepEqual(JSON.parse(profileText(upgraded.file)).appearance, upgraded.data.appearance);

    const malformed = { ...migrated.data, appearance: { theme: 'light', chatFontSize: 13, animations: 'no', chatWidth: 'invalid' } };
    writeProfile(migrated.file, malformed);
    const repaired = new Store(root);
    assert.deepEqual(repaired.data.appearance, { ...DEFAULT_APPEARANCE, theme: 'light' });
    assert.deepEqual(normalizeAppearance('light'), DEFAULT_APPEARANCE);
  } finally { await closeStores(root); rmSync(root, { recursive: true, force: true }); }
});

test('appearance settings require a complete, strictly typed valid object and persist atomically', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-appearance-save-'));
  try {
    const store = new Store(root);
    const valid = { theme: 'light', chatFontSize: 40, animations: false, chatWidth: 'full' };
    assert.deepEqual(parseAppearance(valid), valid);
    for (const size of [14,16,24,25,29,30,31,39,40]) {
      assert.deepEqual(parseAppearance({ ...valid, chatFontSize: size }), { ...valid, chatFontSize: size });
      assert.equal(normalizeAppearance({ ...valid, chatFontSize: size }).chatFontSize, size);
    }
    for (const invalid of [
      null, 'light', [], {}, { theme: 'light', chatFontSize: 16 },
      { theme: 'light', chatFontSize: 16, animations: true },
      { ...valid, extra: true }, { ...valid, theme: 'system' },
      { ...valid, chatWidth: null }, { ...valid, chatWidth: true }, { ...valid, chatWidth: 'wide' },
      { ...valid, chatWidth: '__proto__' }, { ...valid, chatWidth: 'constructor' },
      { ...valid, chatFontSize: 14.5 }, { ...valid, chatFontSize: 13 },
      { ...valid, chatFontSize: 41 }, { ...valid, chatFontSize: '16' },
      { ...valid, animations: 1 }, { ...valid, chatFontSize: NaN }, { ...valid, chatFontSize: Infinity },
    ]) {
      assert.equal(parseAppearance(invalid), null);
      const before = store.data.appearance;
      const revision = store.revision;
      assert.throws(() => store.setAppearance(invalid), /Invalid appearance/);
      assert.deepEqual(store.data.appearance, before);
      assert.equal(store.revision, revision);
    }
    for (const chatWidth of ['adaptive', 'full']) {
      const value = { ...valid, chatWidth };
      await store.setAppearance(value);
      assert.deepEqual(store.data.appearance, value);
      assert.deepEqual(JSON.parse(profileText(store.file)).appearance, value);
      assert.deepEqual(new Store(root).data.appearance, value);
    }
  } finally { await closeStores(root); rmSync(root, { recursive: true, force: true }); }
});

test('both sketch themes persist/restore with exactly the original Light/Dark canvas shades', async () => {
  assert.equal(APPEARANCE_THEMES['excalidraw-light'], 'Excalidraw light'); assert.equal(APPEARANCE_THEMES['excalidraw-dark'], 'Excalidraw dark');
  assert.equal(APPEARANCE_CANVAS['excalidraw-light'], APPEARANCE_CANVAS.light); assert.equal(APPEARANCE_CANVAS['excalidraw-dark'], APPEARANCE_CANVAS.dark);
  const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-sketch-appearance-'));
  try {
    const store = new Store(root);
    for (const theme of ['excalidraw-light', 'excalidraw-dark']) {
      const value = { ...DEFAULT_APPEARANCE, theme, chatFontSize: 21, animations: false };
      assert.deepEqual(parseAppearance(value), value); assert.deepEqual(normalizeAppearance(value), value);
      await store.setAppearance(value); assert.deepEqual(new Store(root).data.appearance, value);
    }
    for (const theme of ['__proto__', 'constructor', 'excalidraw', 'excalidraw-white']) assert.equal(parseAppearance({ ...DEFAULT_APPEARANCE, theme }), null);
  } finally { await closeStores(root); rmSync(root, { recursive: true, force: true }); }
});

test('appearance rolls back in memory and on disk when saving fails', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-appearance-failure-'));
  try {
    const store = new Store(root), before = store.data.appearance, revision = store.revision;
    const fileBefore = profileText(store.file), recover = failWrites(store);
    await assert.rejects(store.setAppearance({ ...DEFAULT_APPEARANCE, theme: 'light', chatFontSize: 20, animations: false, chatWidth: 'full' }));
    assert.equal(store.data.appearance, before);
    assert.equal(store.revision, revision);
    assert.equal(profileText(store.file), fileBefore); recover();
    assert.deepEqual(new Store(root).data.appearance, before);
  } finally { await closeStores(root); rmSync(root, { recursive: true, force: true }); }
});

test('full data snapshots replace removed fields; status-only deltas retain appearance', () => {
  const before = { data: { bots: [], appearance: { ...DEFAULT_APPEARANCE }, resources: { piSleepMinutes: 1, browserIdleMinutes: 10 } }, views: [], models: [], browser: null };
  const replacement = { bots: [], appearance: { ...DEFAULT_APPEARANCE, theme: 'light', chatFontSize: 18, animations: false, chatWidth: 'full' } };
  const changed = applyViewUpdate(before, { data: replacement, views: [], browser: null });
  assert.equal(changed.data, replacement);
  assert.equal(Object.hasOwn(changed.data, 'resources'), false);
  const statusOnly = applyViewUpdate(changed, { views: [], browser: null });
  assert.equal(statusOnly.data, replacement);
  assert.deepEqual(statusOnly.data.appearance, replacement.appearance);
});

test('appearance preference changes travel in data view deltas and merge into the renderer view', () => {
  const publisher = new ViewUpdates();
  const bot = { id: 'one', name: 'One' };
  const first = {
    data: { version: 1, bots: [bot], routines: [], approvals: [], handoffs: [], activeBotId: 'one', appearance: { ...DEFAULT_APPEARANCE } },
    views: [{ bot, messages: [], collaborations: [], busy: false, activity: 'Idle', activitySince: null, modelKey: null, thinking: null, levels: [], usage: null }],
    models: [], browser: null,
  };
  assert.equal(publisher.next(first, 1).full, first);
  const changed = { ...first, data: { ...first.data, appearance: { ...DEFAULT_APPEARANCE, theme: 'light', chatFontSize: 18, animations: false, chatWidth: 'full' } } };
  const delta = publisher.next(changed, 2).update;
  assert.deepEqual(delta.data.appearance, changed.data.appearance);
  assert.deepEqual(applyViewUpdate(first, delta).data.appearance, changed.data.appearance);
});
