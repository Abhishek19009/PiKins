import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { SUBAGENT_PROGRESS, startSubagent, finishSubagent, describeSubagentAction, subagentProgress, subagentCurrentAction } from '../dist/shared/agents/subagent-progress.js';
import { transcriptMessages, transcriptEntryMessages } from '../dist/main/chat/messages.js';
import { conversationEntries } from '../dist/renderer/chat/conversation.js';
import { subagentElapsed, subagentActivity, groupedSubagentActivities } from '../dist/renderer/agents/subagent-card.js';
import { archiveMessage, transcriptRecord } from '../dist/shared/chat/transcript.js';
import { HistoryIndex } from '../dist/main/chat/history/history-index.js';
import { PEER_REQUEST } from '../dist/shared/chat/history.js';
import { ViewUpdates } from '../dist/main/ipc/view-updates.js';
import { applyViewUpdate } from '../dist/shared/contracts/view-update.js';

function progress(id = 'call-1', state = 'running') {
  const value = startSubagent(id, 'explore', 'Inspect the workspace', 1000);
  value.actions.push({ id: 'read-1', ...describeSubagentAction('read_file', { path: 'src/main/agents/engine.ts' }), state: 'running', startedAt: 1200 });
  return state === 'running' ? value : finishSubagent(value, state, state === 'completed' ? undefined : 'Task interrupted', 5000);
}

test('progress is bounded display metadata with readable action labels, never raw output or reasoning', () => {
  const value = progress(); assert.equal(subagentProgress(value), value);
  assert.match(subagentCurrentAction(value), /Read file · src\/main\/agents\/engine.ts/);
  assert.equal(describeSubagentAction('run_shell', { command: 'npm test', password: 'do not display' }).detail, 'npm test');
  assert.equal(subagentProgress({ ...value, output: 'private tool output' }), undefined);
  assert.equal(subagentProgress({ ...value, actions: [{ ...value.actions[0], reasoning: 'private' }] }), undefined);
  assert.equal(subagentProgress({ ...value, actions: Array(65).fill(value.actions[0]) }), undefined);
  assert.equal(subagentProgress({ ...value, actions: [value.actions[0], value.actions[0]] }), undefined);
  assert.ok(startSubagent('x', 'work', 'x'.repeat(32000)).task.length <= 8000);
});

test('compact activity labels hide commands and paths, and group repeated successful actions', () => {
  const raw = 'ls -l file.html && grep PRIVATE_COMMAND file.html';
  const command = { id: 'command', tool: 'run_shell', label: 'Run command', detail: raw, state: 'completed', startedAt: 1000 };
  assert.deepEqual(subagentActivity(command), { label: 'Run task step', file: '' });
  assert.equal(JSON.stringify(subagentActivity(command)).includes(raw), false);
  const file = { ...command, id: 'read', tool: 'read_file', detail: 'C:\\Users\\private\\project\\file.html' };
  assert.equal(subagentActivity(file).file, 'file.html');
  const groups = groupedSubagentActivities([command, { ...command, id: 'command-2' }, { ...command, id: 'command-3', state: 'failed' }, file]);
  assert.equal(groups.length, 3); assert.equal(groups[0].count, 2); assert.equal(groups[1].state, 'failed');
  assert.equal(JSON.stringify(groups).includes('PRIVATE_COMMAND'), false);
});

test('terminal states finalize working rows without mislabelling failed/stopped work as done', () => {
  for (const state of ['completed', 'failed', 'stopped']) {
    const value = progress('id', state); assert.equal(value.state, state); assert.equal(value.actions[0].state, state); assert.equal(value.finishedAt, 5000);
  }
  const value = progress(); value.actions[0].state = 'failed';
  assert.equal(finishSubagent(value, 'completed').actions[0].state, 'failed');
  assert.equal(subagentElapsed(value, 18500), '17s'); assert.equal(subagentElapsed(progress('id', 'completed'), 99000), '4s');
});

test('one stable inline card per invocation transitions from live to persisted before the parent answer', () => {
  const user = { role: 'user', text: 'Inspect', id: 'user', time: 500 }, draft = { role: 'assistant', text: 'Parent answer', id: 'answer', time: 6000 };
  const live = conversationEntries('bot', [user, draft], undefined, [], [], [progress()]);
  assert.deepEqual(live.filter(entry => entry.kind !== 'day').map(entry => entry.kind), ['user', 'subagent', 'assistant']);
  const saved = { role: 'subagent', text: '', id: 'record', time: 1000, subagent: progress('call-1', 'completed') };
  const completed = conversationEntries('bot', [user, saved, draft], undefined, [], [], [progress('call-1', 'completed')]);
  assert.equal(completed.filter(entry => entry.kind === 'subagent').length, 1);
  assert.equal(completed.find(entry => entry.kind === 'subagent').key, live.find(entry => entry.kind === 'subagent').key);
  const concurrent = conversationEntries('bot', [user], undefined, [], [], [progress(), progress('call-2')]);
  assert.equal(concurrent.filter(entry => entry.kind === 'subagent').length, 2);
  assert.notEqual(conversationEntries('peer', [saved]).find(entry => entry.kind === 'subagent').key, completed.find(entry => entry.kind === 'subagent').key);
});

test('display-only completion survives session reopen without entering model context', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-progress-session-'));
  try {
    const manager = SessionManager.create(root, root); manager.appendMessage({ role: 'user', content: 'Inspect', timestamp: 500 });
    manager.appendCustomEntry(SUBAGENT_PROGRESS, progress('call-1', 'completed'));
    const file = manager.getSessionFile(), reopened = SessionManager.open(file), messages = transcriptMessages({ sessionManager: reopened });
    assert.equal(messages.find(message => message.role === 'subagent').subagent.state, 'completed');
    assert.equal(JSON.stringify(reopened.buildSessionContext()).includes('src/main/agents/engine.ts'), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('history indexing retains progress in ordinary, failed and teammate turns', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-progress-history-')), file = path.join(root, 'chat.jsonl');
  try {
    for (const peer of [false, true]) {
      const header = { type: 'session', version: 3, id: 'fixture', timestamp: new Date(0).toISOString(), cwd: root };
      const first = { type: 'message', id: 'user', parentId: null, timestamp: new Date(500).toISOString(), message: peer ? { role: 'custom', customType: PEER_REQUEST, content: 'Inspect', details: {}, timestamp: 500 } : { role: 'user', content: 'Inspect', timestamp: 500 } };
      const card = { type: 'custom', id: 'card', parentId: 'user', timestamp: new Date(5000).toISOString(), customType: SUBAGENT_PROGRESS, data: progress('call-1', 'failed') };
      const error = { type: 'message', id: 'error', parentId: 'card', timestamp: new Date(6000).toISOString(), message: { role: 'assistant', content: [], timestamp: 6000, stopReason: 'error' } };
      writeFileSync(file, [header, first, card, error].map(value => JSON.stringify(value)).join('\n') + '\n');
      const page = new HistoryIndex().read({ file, revision: 'fixture', direction: 'latest' });
      const messages = page.slices.flatMap(slice => transcriptEntryMessages(slice.entries, [], [], undefined, slice.turn));
      assert.equal(messages.find(message => message.role === 'subagent')?.subagent.state, 'failed');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('archives preserve only validated display metadata and reject hidden payloads', () => {
  const message = { role: 'subagent', text: '', id: 'card', time: 1000, subagent: progress('call-1', 'completed') };
  const archived = archiveMessage(message), record = { type: 'transcript', id: 'card', messages: [archived] };
  assert.equal(transcriptRecord(record).messages[0].subagent.actions[0].state, 'completed');
  assert.equal(archived.readOnly, true);
  assert.throws(() => transcriptRecord({ ...record, messages: [{ ...archived, subagent: { ...archived.subagent, output: 'private' } }] }), /subagent/);
  assert.throws(() => transcriptRecord({ ...record, messages: [{ ...archived, subagent: progress() }] }), /subagent/);
});

test('progress updates traverse status-only IPC deltas without resending history', () => {
  const messages = [{ role: 'user', text: 'Inspect' }], bot = { id: 'bot' }, data = { bots: [bot], activeBotId: 'bot' };
  const view = { data, models: [], views: [{ bot, messages, subagents: [progress()], busy: true, activity: 'Working', activitySince: 1000 }] }, publisher = new ViewUpdates();
  publisher.next(view, 1);
  const update = publisher.next({ ...view, views: [{ ...view.views[0], subagents: [progress('call-1', 'completed')] }] }, 1).update;
  assert.equal(update.views[0].messages, undefined); assert.equal(update.data, undefined);
  const merged = applyViewUpdate(view, update);
  assert.equal(merged.views[0].subagents[0].state, 'completed'); assert.equal(merged.views[0].messages, messages);
});
