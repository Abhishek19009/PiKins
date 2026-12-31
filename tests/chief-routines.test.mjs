import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store, createBot, closeStores } from './profile-fixture.mjs';
import { Scheduler } from '../dist/main/agents/scheduler.js';
import { Approvals } from '../dist/main/security/approvals.js';
import { routineTools } from '../dist/main/agents/routine-tools.js';
const interval = { kind: 'interval', minutes: 30 };
async function fixture(fn) {
  const directory = mkdtempSync(path.join(tmpdir(), 'pikins-chief-routines-')), store = new Store(directory);
  const chief = store.data.bots[0], writer = createBot('Writer'), other = createBot('Other'); store.data.bots.push(writer, other); await store.save();
  const approvals = new Approvals(store), scheduler = new Scheduler(store, async () => 'Done', () => {});
  const tools = bot => Object.fromEntries(routineTools(bot, store, scheduler, approvals, () => ({ rootId: 'chief-origin', taskId: 'chief-task' })).map(tool => [tool.name, tool]));
  const add = (bot, name) => scheduler.add({ botId: bot.id, name, prompt: 'Original instructions', schedule: interval });
  try { await fn({ store, chief, writer, other, approvals, scheduler, tools, add }); }
  finally { await approvals.shutdown(); scheduler.stop(); await closeStores(directory); rmSync(directory, { recursive: true, force: true }); }
}
const text = result => result.content[0].text;

test('Chief lists every owner and can pause/delete foreign routines without lending permissions', () => fixture(async ({ chief, writer, other, tools, add, approvals, store }) => {
  const own = await add(chief, 'Chief routine'), foreign = await add(writer, 'Writer routine'), another = await add(other, 'Other routine'), t = tools(chief);
  const list = JSON.parse(text(await t.list_routines.execute('list', {})));
  assert.deepEqual(list.map(item => item.botId), [chief.id, writer.id, other.id]); assert.equal(list[1].owner, 'Writer');
  assert.equal(JSON.parse(text(await t.list_routines.execute('filter', { recipient: '@writer' }))).length, 1);
  await t.pause_routine.execute('pause', { routineId: foreign.id }); assert.equal(foreign.enabled, false); assert.equal(own.enabled, true);
  await t.remove_routine.execute('remove', { routineId: another.id }); assert.equal(store.data.routines.some(r => r.id === another.id), false);
  assert.equal(store.data.approvals.length, 0); assert.deepEqual(approvals.permissionsFor(writer.id), { all: false, tools: [] });
}));

test('Chief pause-all can be scoped to an owner or explicitly stop every team routine', () => fixture(async ({ chief, writer, other, tools, add }) => {
  const first = await add(chief, 'First'), second = await add(writer, 'Second'), third = await add(other, 'Third'), t = tools(chief);
  await t.pause_routine.execute('scoped', { all: true, recipient: '@writer' }); assert.equal(first.enabled, true); assert.equal(second.enabled, false); assert.equal(third.enabled, true);
  await t.pause_routine.execute('all', { all: true }); assert.equal(first.enabled || second.enabled || third.enabled, false);
}));

test('ordinary bots cannot create, edit, resume, pause or delete another owner’s routines', () => fixture(async ({ writer, other, tools, add, store }) => {
  const foreign = await add(other, 'Foreign'), t = tools(writer);
  for (const [name, params] of [
    ['pause_routine', { routineId: foreign.id }], ['remove_routine', { routineId: foreign.id }],
    ['update_routine', { routineId: foreign.id, prompt: 'Hijack' }],
    ['propose_routine', { recipient: '@other', name: 'Hijack', prompt: 'Hijack', kind: 'interval', minutes: 10 }],
  ]) assert.match(text(await t[name].execute('call', params)), /another bot/);
  assert.equal(foreign.enabled, true); assert.equal(foreign.prompt, 'Original instructions'); assert.equal(store.data.approvals.length, 0);
}));

test('Chief creation requires approval for the owner and preserves the initiating task correlation', () => fixture(async ({ chief, writer, approvals, tools, store }) => {
  const pending = tools(chief).propose_routine.execute('create', { recipient: '@writer', name: 'Writer schedule', prompt: 'Prepare report', kind: 'interval', minutes: 30 });
  await store.flush(); const approval = store.data.approvals.at(-1); assert.equal(approval.botId, writer.id); assert.equal(approval.rootId, 'chief-origin'); assert.equal(approval.taskId, 'chief-task');
  assert.equal(store.data.routines.length, 0); await approvals.respond(approval.id, true); assert.match(text(await pending), /Created routine/);
  assert.equal(store.data.routines[0].botId, writer.id); assert.deepEqual(approvals.permissionsFor(chief.id), { all: false, tools: [] });
}));

test('editing and resuming require approval, while edits preserve paused state and deny leaves the routine unchanged', () => fixture(async ({ chief, writer, tools, add, approvals, scheduler, store }) => {
  const value = await add(writer, 'Writer schedule'); await scheduler.update(value.id, { enabled: false }); const t = tools(chief);
  const edit = t.update_routine.execute('edit', { routineId: value.id, prompt: 'New report instructions' });
  await store.flush(); let approval = store.data.approvals.at(-1); assert.equal(approval.tool, 'edit_routine'); assert.equal(approval.botId, writer.id); assert.equal(value.prompt, 'Original instructions');
  await approvals.respond(approval.id, true); await edit; assert.equal(value.prompt, 'New report instructions'); assert.equal(value.enabled, false);
  const resume = t.update_routine.execute('resume', { routineId: value.id, enabled: true }); await store.flush(); approval = store.data.approvals.at(-1); await approvals.respond(approval.id, false); await resume; assert.equal(value.enabled, false);
  const allowed = t.update_routine.execute('resume2', { routineId: value.id, enabled: true }); await store.flush(); await approvals.respond(store.data.approvals.at(-1).id, true); await allowed; assert.equal(value.enabled, true);
}));

test('routine tools revalidate ownership and edits after an approval wait', () => fixture(async ({ chief, writer, tools, add, approvals, scheduler, store }) => {
  const value = await add(writer, 'Writer schedule'), t = tools(chief);
  const pending = t.update_routine.execute('edit', { routineId: value.id, prompt: 'Approved draft' }); await store.flush(); const approval = store.data.approvals.at(-1);
  await scheduler.update(value.id, { prompt: 'Newer manual draft' }); await approvals.respond(approval.id, true); assert.match(text(await pending), /changed while approval/); assert.equal(value.prompt, 'Newer manual draft');
  const second = t.update_routine.execute('edit2', { routineId: value.id, enabled: false, prompt: 'Foreign change' }); chief.role = 'bot'; writer.role = 'chief';
  await store.flush(); await approvals.respond(store.data.approvals.at(-1).id, true); assert.match(text(await second), /another bot/); assert.equal(value.enabled, true);
}));

test('invalid schedules and DocFoo targets fail before requesting consent or mutating routines', () => fixture(async ({ chief, tools, store }) => {
  const t = tools(chief);
  for (const params of [
    { recipient: '@docfoo', minutes: 30 }, { recipient: '@writer', minutes: 0 },
  ]) assert.ok(text(await t.propose_routine.execute('invalid', { name: 'Invalid', prompt: 'Work', kind: 'interval', ...params })).length);
  assert.equal(store.data.approvals.length, 0); assert.equal(store.data.routines.length, 0);
}));
