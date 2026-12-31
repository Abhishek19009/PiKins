import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, createBot, closeStores } from './profile-fixture.mjs';
import { Approvals } from '../dist/main/security/approvals.js';
import { workspaceTools } from '../dist/main/workspace/workspace.js';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function pending(store) {
  for (let i = 0; i < 200; i++) {
    const item = store.data.approvals.find(item => item.status === 'pending');
    if (item) return item;
    await delay(10);
  }
  throw new Error('Expected a permission popup.');
}
async function fixture(work) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-file-access-')), store = new Store(root), gate = new Approvals(store);
  const workspace = path.join(root, 'project'), outside = path.join(root, 'other-repo');
  mkdirSync(workspace); mkdirSync(outside);
  const bot = store.data.bots[0]; bot.workspace = workspace; await store.save();
  writeFileSync(path.join(workspace, 'inside.txt'), 'inside content\nsecond line');
  writeFileSync(path.join(outside, 'outside.txt'), 'external content');
  const tools = workspaceTools(bot, gate), tool = name => tools.find(tool => tool.name === name);
  const invoke = (name, args, signal = new AbortController().signal) => tool(name).execute('fixture', args, signal);
  try { await work({ root, store, gate, bot, workspace, outside, tools, tool, invoke }); }
  finally { await gate.shutdown(); await closeStores(root); rmSync(root, { recursive: true, force: true }); }
}

test('inside reads/list/search, including absolute inside paths, need no popup', () => fixture(async ({ store, workspace, invoke }) => {
  assert.match((await invoke('read_file', { path: path.join(workspace, 'inside.txt') })).content[0].text, /inside content/);
  assert.match((await invoke('list_files', {})).content[0].text, /inside.txt/);
  assert.match((await invoke('search_files', { query: 'second' })).content[0].text, /inside.txt:2: second line/);
  assert.equal((await invoke('read_file', { path: 'inside.txt', offset: 2, limit: 1 })).content[0].text, 'second line');
  assert.equal(store.data.approvals.length, 0);
}));

test('external reads ask with canonical destination, deny without returning content, then allow', () => fixture(async ({ store, gate, outside, invoke }) => {
  const denied = invoke('read_file', { path: '../other-repo/outside.txt' }), first = await pending(store);
  assert.equal(first.tool, 'outside_workspace_read'); assert.ok(first.description.includes(outside));
  assert.equal(JSON.parse(first.args).resolvedPath, path.join(outside, 'outside.txt'));
  await gate.respond(first.id, 'deny'); assert.match((await denied).content[0].text, /Denied/);
  const allowed = invoke('read_file', { path: path.join(outside, 'outside.txt') }), next = await pending(store);
  await gate.respond(next.id, 'allow'); assert.equal((await allowed).content[0].text, 'external content');
}));

test('external list and read grants are distinct action types and reusable across destinations', () => fixture(async ({ store, gate, outside, root, invoke }) => {
  const reading = invoke('read_file', { path: '../other-repo/outside.txt' }), item = await pending(store);
  await gate.respond(item.id, 'allow-similar'); await reading;
  const other = path.join(root, 'third-repo'); mkdirSync(other); writeFileSync(path.join(other, 'text.txt'), 'third');
  assert.equal((await invoke('read_file', { path: path.join(other, 'text.txt') })).content[0].text, 'third');
  assert.equal(store.data.approvals.at(-1).status, 'approved');
  const listing = invoke('list_files', { path: outside }), list = await pending(store);
  assert.equal(list.tool, 'outside_workspace_list'); await gate.respond(list.id, 'allow-similar');
  assert.match((await listing).content[0].text, /outside.txt/);
  assert.match((await invoke('list_files', { path: other })).content[0].text, /text.txt/);
}));

test('workspace-write grants never silently grant external writes; approved writes create parents', () => fixture(async ({ store, gate, workspace, outside, invoke }) => {
  const writing = invoke('write_file', { path: 'nested/one.txt', content: 'local' }), local = await pending(store);
  assert.equal(local.tool, 'write_file'); await gate.respond(local.id, 'allow-similar'); await writing;
  assert.equal(readFileSync(path.join(workspace, 'nested/one.txt'), 'utf8'), 'local');
  const external = invoke('write_file', { path: '../other-repo/new/note.txt', content: 'external' }), item = await pending(store);
  assert.equal(item.tool, 'outside_workspace_write'); assert.match(item.args, /external/);
  assert.equal(existsSync(path.join(outside, 'new')), false);
  await gate.respond(item.id, 'allow-similar'); assert.match((await external).content[0].text, /Wrote/);
  assert.equal(readFileSync(path.join(outside, 'new/note.txt'), 'utf8'), 'external');
  await invoke('write_file', { path: path.join(outside, 'again.txt'), content: 'remembered' });
  assert.equal(store.data.approvals.at(-1).status, 'approved');
}));

test('edit requires one exact match, shares write consent and detects changes while approving', () => fixture(async ({ store, gate, workspace, invoke }) => {
  const edit = invoke('edit_file', { path: 'inside.txt', oldText: 'inside', newText: 'updated' }), item = await pending(store);
  assert.equal(item.tool, 'write_file'); await gate.respond(item.id, 'allow-similar'); await edit;
  assert.match(readFileSync(path.join(workspace, 'inside.txt'), 'utf8'), /updated content/);
  assert.match((await invoke('edit_file', { path: 'inside.txt', oldText: 'absent', newText: '' })).content[0].text, /exactly one/);
  gate.revoke(store.data.activeBotId, 'write_file');
  const raced = invoke('edit_file', { path: 'inside.txt', oldText: 'updated', newText: 'stale' }), next = await pending(store);
  writeFileSync(path.join(workspace, 'inside.txt'), 'concurrent change'); await gate.respond(next.id, 'allow');
  assert.match((await raced).content[0].text, /changed during approval/);
  assert.equal(readFileSync(path.join(workspace, 'inside.txt'), 'utf8'), 'concurrent change');
}));

test('external deletion still needs individual approval and never inherits broad consent', () => fixture(async ({ store, gate, outside, invoke }) => {
  const first = gate.request(store.data.activeBotId, 'run_shell', 'shell'), item = await pending(store);
  await gate.respond(item.id, 'allow-all'); await first;
  const deletion = invoke('delete_file', { path: '../other-repo/outside.txt' }), approval = await pending(store);
  assert.equal(approval.tool, 'delete_file'); assert.match(approval.description, /OUTSIDE/);
  await gate.respond(approval.id, 'deny'); assert.match((await deletion).content[0].text, /Denied/);
  assert.equal(readFileSync(path.join(outside, 'outside.txt'), 'utf8'), 'external content');
}));

test('changing the workspace invalidates grants and cannot approve an old request', () => fixture(async ({ store, gate, bot, outside, invoke }) => {
  const grant = gate.request(bot.id, 'run_shell', 'shell'), first = await pending(store);
  await gate.respond(first.id, 'allow-similar'); await grant;
  const reading = invoke('read_file', { path: '../other-repo/outside.txt' }), item = await pending(store);
  bot.workspace = outside;
  assert.deepEqual(gate.permissionsFor(bot.id), { all: false, tools: [] });
  await gate.respond(item.id, 'allow-all'); assert.match((await reading).content[0].text, /Denied|revoked/);
  assert.deepEqual(gate.permissionsFor(bot.id), { all: false, tools: [] });
}));

test('read-only child tools share external grants without gaining mutation or shell tools', () => fixture(async ({ store, gate, bot, outside, invoke }) => {
  const reading = invoke('read_file', { path: '../other-repo/outside.txt' }), item = await pending(store);
  await gate.respond(item.id, 'allow-similar'); await reading;
  const child = workspaceTools(bot, gate, undefined, undefined, { readOnly: true, requester: 'explore subagent' });
  assert.deepEqual(child.map(tool => tool.name), ['workspace_info', 'list_files', 'read_file', 'search_files', 'find_files']);
  const result = await child.find(tool => tool.name === 'read_file').execute('child', { path: path.join(outside, 'outside.txt') }, new AbortController().signal);
  assert.equal(result.content[0].text, 'external content'); assert.equal(store.data.approvals.at(-1).status, 'approved');
  const peer = createBot('Other'); peer.workspace = bot.workspace; store.data.bots.push(peer); await store.save();
  const other = workspaceTools(peer, gate).find(tool => tool.name === 'read_file').execute('peer', { path: path.join(outside, 'outside.txt') }, new AbortController().signal);
  const request = await pending(store); assert.equal(request.botId, peer.id); await gate.respond(request.id, 'deny'); await other;
}));

test('external symlink reads ask for the actual destination, and search does not follow links', () => fixture(async ({ store, gate, workspace, outside, invoke }) => {
  try { symlinkSync(outside, path.join(workspace, 'linked'), 'junction'); }
  catch (error) { if (error.code === 'EPERM') return; throw error; }
  const reading = invoke('read_file', { path: 'linked/outside.txt' }), item = await pending(store);
  assert.equal(item.tool, 'outside_workspace_read'); assert.equal(JSON.parse(item.args).resolvedPath, path.join(outside, 'outside.txt'));
  await gate.respond(item.id, 'allow'); assert.equal((await reading).content[0].text, 'external content');
  assert.equal((await invoke('search_files', { query: 'external' })).content[0].text, 'No matches.');
}));

test('destination changes or cancellation during approval cannot mutate files', () => fixture(async ({ store, gate, bot, workspace, outside, invoke }) => {
  const controller = new AbortController(), writing = invoke('write_file', { path: '../other-repo/blocked.txt', content: 'no' }, controller.signal);
  await pending(store); controller.abort(); assert.match((await writing).content[0].text, /Denied|Abort/);
  assert.equal(existsSync(path.join(outside, 'blocked.txt')), false);
  await store.flush();
  try { symlinkSync(outside, path.join(workspace, 'link'), 'junction'); }
  catch (error) { if (error.code === 'EPERM') return; throw error; }
  const replacement = path.join(workspace, 'other'); mkdirSync(replacement);
  const external = invoke('write_file', { path: 'link/race.txt', content: 'no' }), item = await pending(store);
  rmSync(path.join(workspace, 'link')); symlinkSync(replacement, path.join(workspace, 'link'), 'junction');
  await gate.respond(item.id, 'allow'); assert.match((await external).content[0].text, /destination changed/);
  assert.equal(existsSync(path.join(outside, 'race.txt')), false); assert.equal(existsSync(path.join(replacement, 'race.txt')), false);
}));
