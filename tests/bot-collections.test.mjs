import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BOT_COLLECTION_LIMIT, normalizeSidebar } from '../dist/shared/agents/bot-collections.js';
import { Store, closeStores, profileText, writeProfile, readProfileDatabase, failWrites } from './profile-fixture.mjs';
import { DOCFOO_ID } from '../dist/shared/docfoo/docfoo.js';

async function fixture(work) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-bot-collections-'));
  try { await work(root); } finally { await closeStores(root); rmSync(root, { recursive: true, force: true }); }
}
const collection = (store, id) => store.data.sidebar.collections.find(item => item.id === id);
const selection = { modelKey: 'fixture/model', thinking: 'off' };

test('sidebar migration filters stale/duplicate IDs while preserving pinned membership and valid names', () => {
  const one = randomUUID(), two = randomUUID(), three = randomUUID();
  const raw = { pinned: ['one', 'missing', 'one', 1, 'two'], collections: [
    { id: one, name: '  Research  ', botIds: ['one', 'one', 'missing'], collapsed: true },
    { id: two, name: 'bad\u0000name', botIds: ['one', 'two'], collapsed: 'yes' },
    { id: one, name: 'Duplicate ID', botIds: ['three'] },
    { id: 'invalid', name: 'Invalid', botIds: ['three'] },
    { id: three, name: 'x'.repeat(71), botIds: ['three'] }, null,
  ] };
  assert.deepEqual(normalizeSidebar(raw, ['one', 'two', 'three'].map(id => ({ id }))), {
    pinned: ['one', 'two'], collections: [
      { id: one, name: 'Research', botIds: ['one'], collapsed: true },
      { id: two, name: 'New collection', botIds: ['two'], collapsed: false },
      { id: three, name: 'New collection', botIds: ['three'], collapsed: false },
    ],
  });
  for (const value of [null, undefined, [], 'invalid', {}]) assert.deepEqual(normalizeSidebar(value, []), { pinned: [], collections: [] });
});

test('sidebar normalization and creation enforce the collection limit', () => fixture(async root => {
  const store = new Store(root), groups = Array.from({ length: BOT_COLLECTION_LIMIT + 1 }, () => ({ id: randomUUID(), name: 'Group', botIds: [], collapsed: false }));
  assert.equal(normalizeSidebar({ collections: groups }, store.data.bots).collections.length, BOT_COLLECTION_LIMIT);
  store.data.sidebar = { pinned: [], collections: groups.slice(0, BOT_COLLECTION_LIMIT) }; await store.save();
  const before = profileText(store.file), revision = store.revision;
  await assert.rejects(store.createBotCollection(), /at most 100/);
  assert.equal(store.revision, revision); assert.equal(profileText(store.file), before);
}));

test('old saves receive an empty sidebar without altering bot profiles or DocFoo graph selection', () => fixture(async root => {
  const store = new Store(root); store.data.docfoo.scope = 'paper'; await store.save();
  const old = readProfileDatabase(store.file); delete old.sidebar; writeProfile(store.file, old);
  const reopened = new Store(root);
  assert.deepEqual(reopened.data.sidebar, { pinned: [], collections: [] });
  assert.deepEqual(reopened.data.bots, old.bots); assert.equal(reopened.data.docfoo.scope, 'paper');
  assert.deepEqual(readProfileDatabase(store.file).sidebar, reopened.data.sidebar);
}));

test('Chief and DocFoo can be pinned without changing identity; Unpin restores and expands membership', () => fixture(async root => {
  const store = new Store(root), chief = store.data.bots.find(bot => bot.role === 'chief'), group = await store.createBotCollection(chief.id);
  await store.moveBot(DOCFOO_ID, group); await store.collapseBotCollection(group, true);
  const profiles = structuredClone(store.data.bots), active = store.data.activeBotId;
  await store.pinBot(chief.id, true); await store.pinBot(DOCFOO_ID, true); await store.pinBot(chief.id, true);
  assert.deepEqual(store.data.sidebar.pinned, [DOCFOO_ID, chief.id]);
  assert.deepEqual(collection(store, group).botIds, [chief.id, DOCFOO_ID]); assert.equal(collection(store, group).collapsed, true);
  await store.pinBot(chief.id, false);
  assert.deepEqual(store.data.sidebar.pinned, [DOCFOO_ID]); assert.equal(collection(store, group).collapsed, false);
  assert.deepEqual(store.data.bots, profiles); assert.equal(store.data.activeBotId, active);
  assert.deepEqual(readProfileDatabase(store.file).sidebar, store.data.sidebar);
}));

test('move, rename, reorder and collapse persist; moving a pinned bot explicitly unpins it', () => fixture(async root => {
  const store = new Store(root), bot = await store.addBot('Researcher', '#59c3b0', '', selection), first = await store.createBotCollection(bot.id), second = await store.createBotCollection();
  const profiles = structuredClone(store.data.bots), choices = structuredClone(store.data.lastBotSelection);
  await store.renameBotCollection(first, '  Research  '); await store.collapseBotCollection(second, true); await store.pinBot(bot.id, true); await store.moveBot(bot.id, second);
  assert.equal(collection(store, first).name, 'Research'); assert.deepEqual(collection(store, first).botIds, []);
  assert.deepEqual(collection(store, second).botIds, [bot.id]); assert.equal(collection(store, second).collapsed, false); assert.deepEqual(store.data.sidebar.pinned, []);
  await store.reorderBotCollection(second, 'up'); assert.deepEqual(store.data.sidebar.collections.map(item => item.id), [second, first]);
  const revision = store.revision; await store.reorderBotCollection(second, 'up'); await store.reorderBotCollection(first, 'down'); assert.equal(store.revision, revision);
  await store.collapseBotCollection(first, true); assert.deepEqual(readProfileDatabase(store.file).sidebar, store.data.sidebar);
  await store.moveBot(bot.id, null); assert.ok(store.data.sidebar.collections.every(item => !item.botIds.includes(bot.id)));
  assert.deepEqual(store.data.bots, profiles); assert.deepEqual(store.data.lastBotSelection, choices);
}));

test('invalid bot/collection operations leave placement and persisted data untouched', () => fixture(async root => {
  const store = new Store(root), bot = store.data.bots[0], group = await store.createBotCollection(bot.id); await store.pinBot(bot.id, true);
  for (const attempt of [
    () => store.pinBot('missing', true), () => store.moveBot(bot.id, 'missing'), () => store.moveBot('missing', group),
    () => store.createBotCollection('missing'), () => store.renameBotCollection('missing', 'Name'),
    () => store.renameBotCollection(group, ''), () => store.renameBotCollection(group, 'x'.repeat(71)),
    () => store.renameBotCollection(group, 'bad\u0000name'), () => store.reorderBotCollection('missing', 'up'), () => store.collapseBotCollection('missing', true),
  ]) {
    const before = profileText(store.file), placement = structuredClone(store.data.sidebar), revision = store.revision;
    await assert.rejects(async () => attempt()); assert.deepEqual(store.data.sidebar, placement); assert.equal(store.revision, revision); assert.equal(profileText(store.file), before);
  }
}));

test('drag placement inserts and reorders, remembers pinned membership, and leaves bot identities/creation order unchanged', () => fixture(async root => {
  const store=new Store(root),one=await store.addBot('One','#59c3b0','',selection),two=await store.addBot('Two','#7f87f8','',selection),three=await store.addBot('Three','#ed7557','',selection),group=await store.createBotCollection(one.id),other=await store.createBotCollection(two.id),profiles=structuredClone(store.data.bots);
  await store.placeSidebarBot(three.id,group,one.id);assert.deepEqual(collection(store,group).botIds,[three.id,one.id]);
  await store.placeSidebarBot(one.id,group,three.id);assert.deepEqual(collection(store,group).botIds,[one.id,three.id]);
  await store.placeSidebarBot(three.id,'pinned');await store.placeSidebarBot(one.id,'pinned',three.id);assert.deepEqual(store.data.sidebar.pinned,[one.id,three.id]);assert.deepEqual(collection(store,group).botIds,[one.id,three.id]);
  await store.collapseBotCollection(other,true);await store.placeSidebarBot(one.id,other,two.id);assert.deepEqual(collection(store,other).botIds,[one.id,two.id]);assert.equal(collection(store,other).collapsed,false);assert.deepEqual(store.data.sidebar.pinned,[three.id]);
  await store.placeSidebarBot(three.id,'unassigned');assert.deepEqual(store.data.sidebar.pinned,[]);assert.deepEqual(collection(store,group).botIds,[]);assert.deepEqual(store.data.bots,profiles);assert.deepEqual(readProfileDatabase(store.file).sidebar,store.data.sidebar);
  const before=profileText(store.file);for(const attempt of [()=>store.placeSidebarBot(one.id,group,two.id),()=>store.placeSidebarBot(one.id,'missing'),()=>store.placeSidebarBot('missing','pinned'),()=>store.placeSidebarBot(one.id,'unassigned',two.id)]){await assert.rejects(async()=>attempt());assert.equal(profileText(store.file),before);}
}));

test('bulk moves commit once, include Chief/DocFoo, unpin, expand and preserve every bot profile', () => fixture(async root => {
  const store = new Store(root), chief = store.data.bots.find(bot => bot.role === 'chief'), one = await store.addBot('One', '#59c3b0', '', selection), source = await store.createBotCollection(one.id), target = await store.createBotCollection();
  await store.pinBot(one.id, true); await store.collapseBotCollection(target, true);
  const profiles = structuredClone(store.data.bots), active = store.data.activeBotId, revision = store.revision;
  await store.moveBots([one.id, chief.id, DOCFOO_ID], target);
  assert.equal(store.revision, revision + 1); assert.deepEqual(collection(store, target).botIds, [one.id, chief.id, DOCFOO_ID]);
  assert.equal(collection(store, target).collapsed, false); assert.deepEqual(collection(store, source).botIds, []); assert.deepEqual(store.data.sidebar.pinned, []);
  assert.deepEqual(store.data.bots, profiles); assert.equal(store.data.activeBotId, active); assert.deepEqual(readProfileDatabase(store.file).sidebar, store.data.sidebar);
  await store.moveBots([chief.id, one.id], null); assert.deepEqual(collection(store, target).botIds, [DOCFOO_ID]);
}));

test('bulk drag inserts a stable group and bulk pinning retains collection membership', () => fixture(async root => {
  const store = new Store(root), bots = [];
  for (const name of ['One', 'Two', 'Three', 'Four']) bots.push(await store.addBot(name, '#59c3b0', '', selection));
  const [one, two, three, four] = bots, group = await store.createBotCollection(bots.map(bot => bot.id)), other = await store.createBotCollection();
  await store.placeSidebarBots([three.id, four.id], group, two.id); assert.deepEqual(collection(store, group).botIds, [one.id, three.id, four.id, two.id]);
  await store.placeSidebarBots([four.id, three.id], 'pinned'); assert.deepEqual(store.data.sidebar.pinned, [four.id, three.id]); assert.ok(collection(store, group).botIds.includes(four.id));
  await store.placeSidebarBots([one.id, two.id], 'pinned', four.id); assert.deepEqual(store.data.sidebar.pinned, [one.id, two.id, four.id, three.id]);
  await store.collapseBotCollection(other, true); await store.placeSidebarBots([one.id, four.id], other);
  assert.deepEqual(collection(store, other).botIds, [one.id, four.id]); assert.equal(collection(store, other).collapsed, false); assert.deepEqual(store.data.sidebar.pinned, [two.id, three.id]);
  await store.placeSidebarBots([one.id, four.id], 'unassigned'); assert.deepEqual(collection(store, other).botIds, []);
}));

test('invalid bulk requests and stale IDs cannot partially move bots or create collections', () => fixture(async root => {
  const store = new Store(root), bot = store.data.bots[0], group = await store.createBotCollection(bot.id);
  for (const attempt of [
    () => store.moveBots([bot.id, 'missing'], group), () => store.moveBots([], group), () => store.moveBots([bot.id], 'missing'),
    () => store.placeSidebarBots([bot.id, 'missing'], 'pinned'), () => store.placeSidebarBots([bot.id], group, 'missing'),
    () => store.placeSidebarBots([bot.id], 'unassigned', DOCFOO_ID), () => store.createBotCollection([bot.id, 'missing']),
  ]) {
    const placement = structuredClone(store.data.sidebar), revision = store.revision, before = profileText(store.file);
    await assert.rejects(async () => attempt()); assert.deepEqual(store.data.sidebar, placement); assert.equal(store.revision, revision); assert.equal(profileText(store.file), before);
  }
}));

test('failed bulk writes roll back every placement and new collection together', () => fixture(async root => {
  const store = new Store(root), bot = store.data.bots[0], group = await store.createBotCollection(bot.id), ids = [bot.id, DOCFOO_ID];
  const before = profileText(store.file), placement = structuredClone(store.data.sidebar), revision = store.revision, recover = failWrites(store, 'bulk disk failure');
  try {
    for (const attempt of [() => store.moveBots(ids, null), () => store.placeSidebarBots(ids, 'pinned'), () => store.createBotCollection(ids)]) {
      await assert.rejects(attempt(), /bulk disk failure/); assert.deepEqual(store.data.sidebar, placement); assert.equal(store.revision, revision); assert.equal(profileText(store.file), before);
    }
  } finally { recover(); }
  await store.moveBots(ids, group); assert.deepEqual(collection(store, group).botIds, ids);
}));

test('deleting an empty collection preserves unrelated sidebar state and survives reopening', () => fixture(async root => {
  const store = new Store(root), kept = await store.createBotCollection(store.data.bots[0].id), removed = await store.createBotCollection();
  await store.renameBotCollection(kept, 'Keep this collection'); await store.collapseBotCollection(kept, true);
  const expected = structuredClone(store.data), revision = store.revision;
  expected.sidebar.collections = expected.sidebar.collections.filter(item => item.id !== removed);
  await store.deleteBotCollection(removed);
  assert.equal(store.revision, revision + 1); assert.deepEqual(store.data, expected);
  assert.deepEqual(readProfileDatabase(store.file).sidebar, expected.sidebar);
  await store.close();
  const reopened = new Store(root);
  assert.deepEqual(reopened.data.sidebar, expected.sidebar); assert.deepEqual(reopened.data.bots, expected.bots);
}));

test('deleting a populated collection preserves all bots, pins, session references, routines and active selection', () => fixture(async root => {
  const store = new Store(root), chief = store.data.bots.find(bot => bot.role === 'chief');
  const bot = await store.addBot('Keep my conversation', '#59c3b0', 'Keep my instructions', selection);
  await store.updateBot(bot.id, item => { item.sessionFile = 'retained-session.jsonl'; item.memory = ['Retained memory']; });
  const removed = await store.createBotCollection([bot.id, chief.id, DOCFOO_ID]), other = await store.createBotCollection();
  await store.pinBot(DOCFOO_ID, true); await store.pinBot(chief.id, true); await store.collapseBotCollection(removed, true);
  await store.transaction(() => { store.data.routines.push({ id: randomUUID(), botId: bot.id, name: 'Keep routine', prompt: 'Keep working', enabled: true, schedule: { kind: 'interval', minutes: 30 }, nextRunAt: Date.now() + 1800000, lastRunAt: null, lastResult: '', running: false }); });
  const expected = structuredClone(store.data);
  expected.sidebar.collections = expected.sidebar.collections.filter(item => item.id !== removed);
  await store.deleteBotCollection(removed);
  assert.deepEqual(store.data, expected); assert.deepEqual(store.data.sidebar.pinned, [DOCFOO_ID, chief.id]);
  assert.equal(collection(store, other).id, other); assert.ok(store.data.sidebar.collections.every(item => !item.botIds.includes(bot.id)));
  await store.pinBot(chief.id, false);
  assert.ok(store.data.sidebar.collections.every(item => !item.botIds.includes(chief.id)));
  assert.equal(store.bot(chief.id).role, 'chief'); assert.equal(store.bot(bot.id).sessionFile, 'retained-session.jsonl');
  assert.deepEqual(readProfileDatabase(store.file).sidebar, store.data.sidebar);
}));

test('collection deletion rejects built-in and stale IDs without mutating memory or disk', () => fixture(async root => {
  const store = new Store(root); await store.createBotCollection(store.data.bots[0].id);
  const expected = structuredClone(store.data), revision = store.revision, disk = profileText(store.file);
  for (const id of ['', 'pinned', 'unassigned', 'missing', randomUUID()]) {
    await assert.rejects(store.deleteBotCollection(id), /collection no longer exists/);
    assert.deepEqual(store.data, expected); assert.equal(store.revision, revision); assert.equal(profileText(store.file), disk);
  }
}));

test('failed collection deletion is rolled back completely and can be retried', () => fixture(async root => {
  const store = new Store(root), removed = await store.createBotCollection(store.data.bots[0].id);
  await store.pinBot(store.data.bots[0].id, true);
  const expected = structuredClone(store.data), revision = store.revision, disk = profileText(store.file), recover = failWrites(store, 'delete collection write failure');
  try {
    await assert.rejects(store.deleteBotCollection(removed), /delete collection write failure/);
    assert.deepEqual(store.data, expected); assert.equal(store.revision, revision); assert.equal(profileText(store.file), disk);
  } finally { recover(); }
  await store.deleteBotCollection(removed); assert.equal(collection(store, removed), undefined);
  assert.deepEqual(store.data.bots, expected.bots); assert.deepEqual(store.data.sidebar.pinned, expected.sidebar.pinned);
}));

test('queued duplicate collection deletions commit only once and do not remove a different collection', () => fixture(async root => {
  const store = new Store(root), removed = await store.createBotCollection(), kept = await store.createBotCollection(), revision = store.revision;
  const results = await Promise.allSettled([store.deleteBotCollection(removed), store.deleteBotCollection(removed)]);
  assert.deepEqual(results.map(result => result.status), ['fulfilled', 'rejected']);
  assert.equal(store.revision, revision + 1); assert.equal(collection(store, removed), undefined); assert.equal(collection(store, kept).id, kept);
}));

test('deleting a bot prunes stale pins and membership, but keeps its empty collection', () => fixture(async root => {
  const store = new Store(root), bot = await store.addBot('Temporary', '#59c3b0', '', selection), group = await store.createBotCollection(bot.id);
  await store.pinBot(bot.id, true); store.data.bots = store.data.bots.filter(item => item.id !== bot.id); await store.save();
  assert.deepEqual(store.data.sidebar.pinned, []); assert.deepEqual(collection(store, group).botIds, []);
  assert.equal(collection(store, group).name, 'New collection'); assert.deepEqual(readProfileDatabase(store.file).sidebar, store.data.sidebar);
}));
