import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, closeStores, failWrites, profileText, until } from './profile-fixture.mjs';
import { Scheduler } from '../dist/main/agents/scheduler.js';
import { ChiefInbox } from '../dist/main/agents/chief-inbox.js';
import { Approvals } from '../dist/main/security/approvals.js';

async function fixture(work) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pikins-profile-failure-')), store = new Store(root);
  try { await work(store, root); } finally { await closeStores(root); fs.rmSync(root, { recursive: true, force: true }); }
}
function before(store) { return { memory: JSON.stringify(store.data), disk: profileText(store.file), revision: store.revision }; }
function unchanged(store, prior) { assert.equal(JSON.stringify(store.data), prior.memory); assert.equal(profileText(store.file), prior.disk); assert.equal(store.revision, prior.revision); }

test('failed bot creation rolls back selections, preferences, identities and later saves', () => fixture(async store => {
  const prior = before(store), data = store.data, bots = store.data.bots, recover = failWrites(store);
  await assert.rejects(store.addBot('Failed bot', '#abcdef', 'Instructions', { modelKey: 'provider/model', thinking: 'off' }));
  unchanged(store, prior); assert.equal(store.data, data); assert.equal(store.data.bots, bots);
  recover(); await store.setAppearance({ ...store.data.appearance, animations: !store.data.appearance.animations });
  assert.equal(JSON.parse(profileText(store.file)).bots.some(bot => bot.name === 'Failed bot'), false);
}));

test('rollback preserves live bot, memory, workspace, role and settings references', () => fixture(async store => {
  const bot = store.data.bots[0], memory = bot.memory, data = store.data, recover = failWrites(store);
  for (const mutation of [
    () => Object.assign(bot, { name: 'Changed', instructions: 'Changed', defaultModelKey: 'another/model' }),
    () => { bot.memory.push('Uncommitted fact'); bot.workspace = 'C:/uncommitted'; },
    () => { for (const bot of store.data.bots) bot.role = 'bot'; },
    () => { store.data.resources.piSleepMinutes = 99; store.data.futureBotAppendPrompt = 'Changed'; },
  ]) {
    const prior = before(store); await assert.rejects(store.transaction(mutation)); unchanged(store, prior);
    assert.equal(store.data, data); assert.equal(store.bot(bot.id), bot); assert.equal(bot.memory, memory);
  }
  recover(); await store.save();
}));

test('failed sidebar mutations preserve pin, collection, ordering and collapsed state', () => fixture(async store => {
  const bot = store.data.bots[0], one = await store.createBotCollection(bot.id), two = await store.createBotCollection();
  const sidebar = store.data.sidebar, collection = sidebar.collections[0], recover = failWrites(store);
  for (const change of [
    () => store.pinBot(bot.id, true), () => store.moveBot(bot.id, two), () => store.placeSidebarBot(bot.id, 'pinned'),
    () => store.createBotCollection(bot.id), () => store.renameBotCollection(one, 'Changed'),
    () => store.reorderBotCollection(one, 'down'), () => store.collapseBotCollection(one, true),
  ]) {
    const prior = before(store); await assert.rejects(change()); unchanged(store, prior);
    assert.equal(store.data.sidebar, sidebar); assert.equal(sidebar.collections[0], collection);
  }
  recover(); await store.save();
}));

test('SQLite failures after entity writes roll back every table and the durable revision', () => fixture(async store => {
  const prior = before(store), recover = failWrites(store);
  await assert.rejects(store.transaction(() => { store.data.bots[0].name = 'Not committed'; store.data.futureBotAppendPrompt = 'Not committed'; }), /profile write denied/);
  unchanged(store, prior); recover(); await store.save();
}));

test('failed routine add/update/remove does not change state or abort an existing run', () => fixture(async store => {
  const scheduler = new Scheduler(store, async () => 'Done', () => {}), input = { botId: store.data.activeBotId, name: 'Routine', prompt: 'Task', schedule: { kind: 'interval', minutes: 2 } };
  const routine = await scheduler.add(input), controller = new AbortController(); scheduler.active.set(routine.id, controller);
  const recover = failWrites(store);
  for (const change of [() => scheduler.add(input), () => scheduler.update(routine.id, { name: 'Changed', enabled: false }), () => scheduler.remove(routine.id)]) {
    const prior = before(store); await assert.rejects(change()); unchanged(store, prior);
    assert.equal(store.routine(routine.id), routine); assert.equal(controller.signal.aborted, false);
  }
  recover(); scheduler.active.clear();
}));

test('failed scheduler admission releases state without launching work and can recover', () => fixture(async store => {
  let calls = 0;
  const scheduler = new Scheduler(store, async () => { calls++; return 'Done'; }, () => {}), routine = await scheduler.add({ botId: store.data.activeBotId, name: 'Routine', prompt: 'Task', schedule: { kind: 'interval', minutes: 2 } });
  const next = routine.nextRunAt, recover = failWrites(store);
  await assert.rejects(scheduler.tick(next)); assert.equal(calls, 0); assert.equal(routine.running, false); assert.equal(scheduler.active.size, 0); assert.equal(routine.nextRunAt, next);
  recover(); await scheduler.tick(next); await until(() => !scheduler.active.size); await store.flush(); assert.equal(calls, 1); assert.equal(routine.running, false);
}));

test('scheduler completion/start-loop failures are reported without replay or stuck locks', () => fixture(async store => {
  let calls = 0, release; const reports = [], wait = new Promise(resolve => { release = resolve; });
  const scheduler = new Scheduler(store, async () => { calls++; await wait; return 'Done'; }, () => {}); scheduler.onError = error => reports.push(error);
  const routine = await scheduler.add({ botId: store.data.activeBotId, name: 'Routine', prompt: 'Task', schedule: { kind: 'interval', minutes: 2 } });
  await scheduler.tick(routine.nextRunAt); const recover = failWrites(store); release(); await until(() => reports.length === 1);
  assert.equal(scheduler.active.size, 0); assert.equal(calls, 1);
  routine.nextRunAt = 0; scheduler.start(); await until(() => reports.length === 2); scheduler.stop(); assert.equal(calls, 1);
  recover();
}));

test('Chief admission failure retains notification, unlocks delivery and resumes after recovery', () => fixture(async store => {
  let ready = false, calls = 0; const reports = [], exchange = { id: 'result', detached: true, fromId: store.data.activeBotId, toId: 'worker', question: 'Task', answer: 'Done', status: 'done', createdAt: Date.now() };
  store.data.handoffs.push(exchange); await store.save();
  const inbox = new ChiefInbox(store, () => ready, async () => { calls++; return 'Summary'; }, () => {}, () => {}); inbox.onError = error => reports.push(error);
  await inbox.enqueue(exchange); const recover = failWrites(store); ready = true; inbox.flush(); await until(() => reports.length === 1);
  assert.equal(inbox.running, false); assert.equal(inbox.pending.length, 1); assert.equal(exchange.reportStatus, 'pending'); assert.equal(calls, 0);
  recover(); inbox.flush(); await until(() => !inbox.busy); assert.equal(calls, 1); assert.equal(exchange.reportStatus, 'delivered'); inbox.close();
}));

test('Chief completion-write failures report once and never repeat an executed summary', () => fixture(async store => {
  let calls = 0, release; const reports = [], deliveries = [], wait = new Promise(resolve => { release = resolve; });
  const exchange = { id: 'result', detached: true, fromId: store.data.activeBotId, toId: 'worker', question: 'Task', answer: 'Done', status: 'done', createdAt: Date.now() };
  store.data.handoffs.push(exchange); await store.save();
  const inbox = new ChiefInbox(store, () => true, async () => { calls++; await wait; return 'Summary'; }, () => {}, (...args) => deliveries.push(args)); inbox.onError = error => reports.push(error);
  await inbox.enqueue(exchange); await until(() => calls === 1); const recover = failWrites(store); release(); await until(() => !inbox.busy);
  assert.equal(calls, 1); assert.equal(deliveries.length, 1); assert.equal(reports.length, 1);
  recover(); inbox.flush(); assert.equal(calls, 1); inbox.close();
}));

test('failed approval creation leaves no phantom pending record or waiter', () => fixture(async store => {
  const gate = new Approvals(store), prior = before(store), recover = failWrites(store);
  await assert.rejects(gate.request(store.data.activeBotId, 'write_file', 'Write')); unchanged(store, prior); assert.equal(gate.waiters.size, 0);
  recover(); await gate.shutdown();
}));
