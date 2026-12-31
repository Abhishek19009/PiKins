import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store, createBot, closeStores, failWrites, readProfileDatabase, profileText, legacyProfile, PROFILE_DATABASE } from './profile-fixture.mjs';
import { ProfileDatabase } from '../dist/main/storage/profile-database.js';

async function fixture(work) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-sqlite-'));
  try { await work(root); } finally { await closeStores(root); rmSync(root, { recursive: true, force: true }); }
}

test('legacy JSON imports atomically, preserves data and archives the original only after verification', () => fixture(async root => {
  const first = new Store(root), data = structuredClone(first.data), bot = data.bots[0];
  bot.memory.push('Migration fact'); data.futureBotAppendPrompt = 'Keep this preference';
  data.handoffs.push({ id: 'history', fromId: bot.id, toId: 'deleted-bot', question: 'Previous request', answer: 'Keep this history', status: 'done', createdAt: 1 });
  await legacyProfile(root, data); const bytes = readFileSync(path.join(root, 'pikins.json'));
  const migrated = new Store(root);
  assert.equal(migrated.file, path.join(root, PROFILE_DATABASE));
  assert.deepEqual(migrated.bot(bot.id).memory, ['Migration fact']); assert.equal(migrated.data.handoffs[0].answer, 'Keep this history');
  assert.deepEqual(readFileSync(path.join(root, 'pikins.pre-sqlite.json')), bytes); assert.equal(existsSync(path.join(root, 'pikins.json')), false);
  await migrated.transaction(() => { migrated.bot(bot.id).name = 'Changed after migration'; });
  assert.deepEqual(readFileSync(path.join(root, 'pikins.pre-sqlite.json')), bytes);
  assert.equal(readProfileDatabase(migrated.file).bots.find(item => item.id === bot.id).name, 'Changed after migration');
}));

test('corrupt JSON, corrupt SQLite and future schemas are refused without overwriting recovery data', () => fixture(async root => {
  const legacy = path.join(root, 'pikins.json'); writeFileSync(legacy, 'broken JSON');
  assert.throws(() => new Store(root), /Could not read app data/); assert.equal(readFileSync(legacy, 'utf8'), 'broken JSON');
  const file = path.join(root, PROFILE_DATABASE); rmSync(file); writeFileSync(file, 'not SQLite');
  assert.throws(() => new Store(root)); assert.equal(readFileSync(file, 'utf8'), 'not SQLite');
  rmSync(file); const db = new DatabaseSync(file); db.exec('PRAGMA user_version=99'); db.close();
  assert.throws(() => new Store(root), /Unsupported.*99/); assert.equal(readFileSync(legacy, 'utf8'), 'broken JSON');
}));

test('a valid database takes precedence over stale legacy JSON', () => fixture(async root => {
  const store = new Store(root); await store.close(); writeFileSync(path.join(root, 'pikins.json'), 'stale and corrupt');
  const reopened = new Store(root); assert.equal(reopened.data.bots.length, 2); assert.equal(readFileSync(path.join(root, 'pikins.json'), 'utf8'), 'stale and corrupt');
}));

test('100 concurrent producers are serialized without lost changes or tentative UI state', () => fixture(async root => {
  const store = new Store(root), bot = store.data.bots[0], reference = bot.memory;
  await Promise.all(Array.from({ length: 100 }, (_, i) => store.transaction(() => { bot.memory.push(`Fact ${i}`); })));
  assert.equal(store.bot(bot.id), bot); assert.equal(bot.memory, reference); assert.equal(new Set(bot.memory).size, 100);
  assert.deepEqual(readProfileDatabase(store.file).bots.find(item => item.id === bot.id).memory, bot.memory);
  let release; const gate = new Promise(resolve => { release = resolve; }), commit = store.writer.commit.bind(store.writer);
  store.writer.commit = async (...args) => { await gate; return commit(...args); };
  const pending = store.transaction(() => { bot.name = 'Committed later'; });
  await new Promise(resolve => setTimeout(resolve, 10)); assert.equal(bot.name, 'Chief');
  release(); await pending; assert.equal(bot.name, 'Committed later');
}));

test('a single-bot edit sends only changed rows, not a large history or the whole profile', () => fixture(async root => {
  const store = new Store(root);
  await store.transaction(() => {
    store.data.bots.push(...Array.from({ length: 100 }, (_, i) => createBot(`Bot ${i}`)));
    store.data.handoffs.push(...Array.from({ length: 100 }, (_, i) => ({ id: `exchange-${i}`, fromId: store.data.activeBotId, toId: 'deleted', question: 'Historical task', answer: 'x'.repeat(100_000), status: 'done', createdAt: i })));
  });
  const commit = store.writer.commit.bind(store.writer), batches = [];
  store.writer.commit = async (changes, revision) => { batches.push(changes); return commit(changes, revision); };
  await store.transaction(() => { store.data.bots[1].summary = 'Small completion update'; });
  assert.deepEqual(batches[0].put.map(row => row.table), ['bots']); assert.equal(batches[0].remove.length, 0); assert.ok(JSON.stringify(batches[0]).length < 5000);
  assert.equal(readProfileDatabase(store.file).handoffs.length, 100);
}));

test('a failed commit rolls back memory, every table and revision, then the queue recovers', () => fixture(async root => {
  const store = new Store(root), before = profileText(store.file), revision = store.revision, bot = store.data.bots[0], memory = bot.memory;
  const recover = failWrites(store);
  await assert.rejects(store.transaction(() => { bot.memory.push('No'); store.data.futureBotAppendPrompt = 'No'; }), /profile write denied/);
  assert.equal(bot.memory, memory); assert.deepEqual(memory, []); assert.equal(profileText(store.file), before); assert.equal(store.revision, revision);
  recover(); await store.transaction(() => { bot.memory.push('Yes'); }); assert.deepEqual(bot.memory, ['Yes']);
}));

test('WAL readers see a consistent snapshot while the worker commits', () => fixture(async root => {
  const store = new Store(root), db = new DatabaseSync(store.file, { readOnly: true });
  try {
    db.exec('BEGIN'); const query = db.prepare("SELECT value FROM bots WHERE id=?");
    assert.equal(JSON.parse(query.get(store.data.activeBotId).value).name, 'Chief');
    await store.transaction(() => { store.data.bots[0].name = 'New name'; });
    assert.equal(JSON.parse(query.get(store.data.activeBotId).value).name, 'Chief');
    assert.equal(readProfileDatabase(store.file).bots[0].name, 'New name');
  } finally { db.exec('ROLLBACK'); db.close(); }
}));

test('another writer can hold the SQLite lock without blocking the main event loop', () => fixture(async root => {
  const store = new Store(root), db = new DatabaseSync(store.file);
  db.exec('BEGIN IMMEDIATE');
  const pending = store.transaction(() => { store.data.bots[0].summary = 'After contention'; });
  let timerRan = false;
  await new Promise(resolve => setTimeout(() => { timerRan = true; db.exec('ROLLBACK'); db.close(); resolve(); }, 30));
  await pending; assert.equal(timerRan, true); assert.equal(readProfileDatabase(store.file).bots[0].summary, 'After contention');
}));

test('independent stale writers are rejected rather than overwriting committed data', () => fixture(async root => {
  const store = new Store(root), db = new ProfileDatabase(store.file);
  try { db.commit({ put: [{ table: 'settings', id: 'futureBotAppendPrompt', ordinal: 0, value: 'External change' }], remove: [] }, db.revision); }
  finally { db.close(); }
  await assert.rejects(store.transaction(() => { store.data.bots[0].name = 'Stale'; }), /another writer/);
  assert.equal(readProfileDatabase(store.file).futureBotAppendPrompt, 'External change'); assert.equal(store.data.bots[0].name, 'Chief');
}));

test('close drains an acknowledged commit and retired callbacks cannot write afterward', () => fixture(async root => {
  const store = new Store(root);
  await store.transaction(() => { store.data.bots[0].instructions = 'Durable before close'; });
  await store.close(); const before = profileText(store.file);
  store.data.bots[0].instructions = 'Late callback'; await store.save();
  await assert.rejects(store.transaction(() => {}), /retired/); assert.equal(profileText(store.file), before);
}));
