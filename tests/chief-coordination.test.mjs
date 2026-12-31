import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store, createBot, closeStores, settleProfiles } from './profile-fixture.mjs';
import { Collaboration } from '../dist/main/agents/collaboration.js';
import { ChiefInbox, ChiefChanged } from '../dist/main/agents/chief-inbox.js';
import { Approvals } from '../dist/main/security/approvals.js';
import { Qna } from '../dist/main/agents/qna.js';

const settle = settleProfiles;
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
async function fixture(fn) {
  const directory = mkdtempSync(path.join(tmpdir(), 'pikins-chief-')), store = new Store(directory);
  const chief = store.data.bots[0], writer = createBot('Writer'), researcher = createBot('Researcher'), other = createBot('Other');
  store.data.bots.push(writer, researcher, other); await store.save();
  let handler = async () => 'Worker result';
  const completed = [];
  const team = new Collaboration(store, async (task, text) => {
    try { team.begin(task); team.started(task, 'session:' + task.botId); return await handler(task, text); }
    finally { team.finish(task); }
  }, (_task, exchange) => { exchange.fromEntryId = 'outgoing:' + exchange.id; }, () => {});
  team.onComplete = exchange => completed.push(exchange);
  const parent = team.task(chief.id); team.begin(parent);
  try { await fn({ directory, store, chief, writer, researcher, other, team, parent, completed, handle: fn => { handler = fn; } }); }
  finally { team.shutdown(); team.finish(parent); await settle(); await closeStores(directory); rmSync(directory, { recursive: true, force: true }); }
}

test('Chief dispatch acknowledges before recipient completion; stopping Chief does not cancel detached work', () => fixture(async ({ team, chief, writer, parent, completed, handle }) => {
  const gate = deferred(); let recipient;
  handle(async task => { recipient = task; await gate.promise; return 'Report complete'; });
  const exchange = await team.dispatch(chief.id, '@writer', 'Write a report'); await settle();
  assert.equal(exchange.detached, true); assert.equal(exchange.status, 'running'); assert.equal(completed.length, 0);
  assert.equal(team.waitingOn(chief.id), undefined); assert.equal(recipient.root, parent.root); assert.notEqual(recipient.scopeId, parent.scopeId);
  team.stop(chief.id); team.finish(parent);
  assert.equal(parent.controller.signal.aborted, true); assert.equal(recipient.controller.signal.aborted, false);
  gate.resolve(); await settle();
  assert.equal(exchange.status, 'done'); assert.equal(exchange.answer, 'Report complete'); assert.equal(exchange.reportStatus, 'pending');
  assert.deepEqual(completed.map(item => item.id), [exchange.id]); assert.equal(team.hasWork(parent.root.id), false);
}));

test('task cancellation stops a dispatched subtree, not a sibling in the same origin', () => fixture(async ({ team, chief, writer, researcher, other, handle, store }) => {
  const nested = deferred(), sibling = deferred(); let siblingTask;
  handle(async task => {
    if (task.botId === writer.id) return (await team.request(writer.id, researcher.id, 'Verify report')).answer;
    if (task.botId === other.id) { siblingTask = task; await sibling.promise; return 'Independent result'; }
    nested.resolve(); await new Promise(resolve => task.controller.signal.addEventListener('abort', resolve, { once: true })); throw new Error('Stopped verifier');
  });
  const first = await team.dispatch(chief.id, writer.id, 'Write verified report');
  const second = await team.dispatch(chief.id, other.id, 'Independent work'); await nested.promise;
  assert.equal(team.cancel(first.id), true); assert.equal(team.cancel(first.id), false);
  await settle(); assert.equal(first.status, 'cancelled'); assert.equal(store.data.handoffs.find(item => item.toId === researcher.id).status, 'cancelled');
  assert.equal(siblingTask.controller.signal.aborted, false); sibling.resolve(); await settle(); assert.equal(second.status, 'done');
}));

test('worker approvals and questions retain their origin and no permissions transfer after dispatch', () => fixture(async ({ team, chief, writer, parent, handle, store }) => {
  const approvals = new Approvals(store), questions = new Qna(), question = { id: 'style', label: 'Style', prompt: 'Which style?', options: [{ value: 'a', label: 'Brief' }, { value: 'b', label: 'Detailed' }] };
  approvals.contextFor = id => ({ rootId: team.current(id)?.root.id, taskId: team.current(id)?.id });
  handle(async task => {
    assert.equal(await approvals.request(writer.id, 'write_file', 'Write report', task.controller.signal), true);
    const batch = await questions.request(writer.id, 'q', [question], task.controller.signal, { rootId: task.root.id, taskId: task.id });
    return batch.answers[0].values[0];
  });
  const exchange = await team.dispatch(chief.id, writer.id, 'Make report'); team.finish(parent);
  await store.flush(); const approval = store.data.approvals.at(-1); assert.equal(approval.botId, writer.id); assert.equal(approval.rootId, parent.root.id); assert.equal(approval.taskId, exchange.toTaskId);
  assert.equal(await approvals.respond(approval.id, 'allow-similar'), true); assert.equal(await approvals.respond(approval.id, true), false);
  await settle(); const batch = questions.pendingFor(writer.id)[0]; assert.equal(batch.rootId, parent.root.id);
  questions.respond(writer.id, batch.id, [{ questionId: 'style', values: ['a'] }]); await settle();
  assert.equal(exchange.status, 'done'); assert.equal(exchange.answer, 'a'); assert.deepEqual(approvals.permissionsFor(chief.id), { all: false, tools: [] });
  assert.deepEqual(approvals.permissionsFor(writer.id), { all: false, tools: ['write_file'] }); questions.shutdown(); await approvals.shutdown();
}));

test('detached failures are durable and notify Chief once without an unhandled rejection or replay', () => fixture(async ({ team, chief, writer, handle, completed, directory, store }) => {
  handle(async () => { throw new Error('Tool failed with token sk-abcdefghijklmnop'); });
  const exchange = await team.dispatch(chief.id, writer.id, 'Fail safely'); await settle();
  assert.equal(exchange.status, 'failed'); assert.equal(completed.length, 1); assert.equal(exchange.answer.includes('sk-abcdefghijklmnop'), false);
  const pending = { ...exchange, id: 'pending', status: 'running' }; store.data.handoffs.push(pending); await store.save();
  const reopened = new Store(directory);
  assert.equal(reopened.data.handoffs.find(item => item.id === pending.id).status, 'interrupted');
  assert.equal(reopened.data.handoffs.find(item => item.id === exchange.id).reportStatus, 'interrupted'); assert.equal(completed.length, 1);
}));

test('app shutdown records unfinished dispatches as interrupted, with no automatic response or replay', () => fixture(async ({ team, chief, writer, handle, completed, directory }) => {
  handle(async task => { await new Promise(resolve => task.controller.signal.addEventListener('abort', resolve, { once: true })); throw new Error('Process closing'); });
  const exchange = await team.dispatch(chief.id, writer.id, 'Long-running work'); team.shutdown(); await settle();
  assert.equal(exchange.status, 'interrupted'); assert.equal(exchange.reportStatus, 'interrupted'); assert.equal(completed.length, 0);
  const reopened = new Store(directory); assert.equal(reopened.data.handoffs.at(-1).status, 'interrupted'); assert.equal(reopened.data.handoffs.at(-1).reportStatus, 'interrupted');
}));

test('only Chief can detach, and inherited budgets still apply', () => fixture(async ({ team, chief, writer, parent, store }) => {
  const workerTask = team.task(writer.id); team.begin(workerTask);
  await assert.rejects(team.dispatch(writer.id, chief.id, 'Try to detach'), /Only Chief/);
  assert.equal(store.data.handoffs.length, 0); team.finish(workerTask);
  parent.root.requests = 12; await assert.rejects(team.dispatch(chief.id, writer.id, 'Thirteenth'), /12-request/);
}));

function result(chief, writer, id = 'exchange') { return { id, detached: true, fromId: chief.id, toId: writer.id, question: 'Original task', answer: 'Done', status: 'done', createdAt: Date.now(), rootId: 'origin' }; }

test('Chief inbox defers automatic responses while busy, then routes pending work to the newly designated Chief', () => fixture(async ({ store, chief, writer, other }) => {
  const available = new Set(), calls = [], deliveries = [];
  const inbox = new ChiefInbox(store, id => available.has(id), async (id, exchange) => { calls.push([id, exchange.id]); return 'Summary of original task'; }, () => {}, (...args) => deliveries.push(args));
  const exchange = result(chief, writer); store.data.handoffs.push(exchange);
  await inbox.enqueue(exchange); await inbox.enqueue(exchange); await settle(); assert.equal(calls.length, 0);
  chief.role = 'bot'; other.role = 'chief'; available.add(other.id); inbox.flush(); await settle();
  assert.deepEqual(calls, [[other.id, exchange.id]]); assert.equal(exchange.reportStatus, 'delivered'); assert.equal(exchange.reportedToId, other.id); assert.equal(deliveries.length, 1);
  await inbox.enqueue(exchange); await settle(); assert.equal(calls.length, 1); inbox.close();
}));

test('inbox reroutes a delivery whose Chief changed and preserves per-result ordering', () => fixture(async ({ store, chief, writer, other }) => {
  const calls = [], gate = deferred(), deliveries = [];
  const inbox = new ChiefInbox(store, () => true, async (id, exchange) => {
    calls.push([id, exchange.id]); if (calls.length === 1) { await gate.promise; throw new ChiefChanged(); } return exchange.answer;
  }, () => {}, (...args) => deliveries.push(args));
  const first = result(chief, writer, 'first'), second = result(chief, writer, 'second'); store.data.handoffs.push(first, second);
  await inbox.enqueue(first); await inbox.enqueue(second); await settle(); chief.role = 'bot'; other.role = 'chief'; gate.resolve(); await settle(); await settle();
  assert.deepEqual(calls, [[chief.id, 'first'], [other.id, 'first'], [other.id, 'second']]); assert.equal(deliveries.length, 2); inbox.close();
}));

test('a failed Chief summary is recorded, notified once, and never retries the task or model automatically', () => fixture(async ({ store, chief, writer }) => {
  let calls = 0, deliveries = 0;
  const inbox = new ChiefInbox(store, () => true, async () => { calls++; throw new Error('Provider unavailable'); }, () => {}, () => { deliveries++; });
  const exchange = result(chief, writer); store.data.handoffs.push(exchange); await inbox.enqueue(exchange); await settle(); inbox.flush(); await settle();
  assert.equal(exchange.reportStatus, 'failed'); assert.match(exchange.reportError, /Provider unavailable/); assert.equal(calls, 1); assert.equal(deliveries, 1); assert.equal(exchange.status, 'done'); inbox.close();
}));

test('closing the inbox interrupts pending notifications without replaying persisted tasks', () => fixture(async ({ store, chief, writer, directory }) => {
  let calls = 0;
  const inbox = new ChiefInbox(store, () => false, async () => { calls++; return 'unused'; }, () => {}, () => {});
  const exchange = result(chief, writer); store.data.handoffs.push(exchange); await inbox.enqueue(exchange); inbox.close(); await store.flush();
  const reopened = new Store(directory); assert.equal(reopened.data.handoffs.at(-1).reportStatus, 'interrupted');
  const next = new ChiefInbox(reopened, () => true, async () => { calls++; return 'unused'; }, () => {}, () => {}); next.flush(); await settle(); assert.equal(calls, 0); next.close();
}));

test('started delegated cancellation is reported only after owned effects finish draining',()=>fixture(async({team,chief,writer,handle,completed})=>{
  const started=deferred(),cleanup=deferred();
  handle(async task=>{started.resolve();await new Promise(resolve=>task.controller.signal.addEventListener('abort',resolve,{once:true}));await cleanup.promise;throw new Error('Stopped after process cleanup');});
  const exchange=await team.dispatch(chief.id,writer.id,'Owned process');await started.promise;
  team.deny(exchange.toTaskId,exchange.rootId);await settle();assert.equal(exchange.status,'running');assert.equal(completed.length,0);
  cleanup.resolve();await settle();assert.equal(exchange.status,'cancelled');assert.equal(exchange.denied,true);assert.equal(completed.length,1);
}));
