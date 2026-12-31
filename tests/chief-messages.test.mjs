import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { PEER_REQUEST, PEER_RESULT, PEER_OUTGOING } from '../dist/main/agents/collaboration.js';
import { toMessages, transcriptMessages } from '../dist/main/chat/messages.js';
import { conversationEntries } from '../dist/renderer/chat/conversation.js';
import { botUiState } from '../dist/shared/agents/bot-ui-state.js';
const assistant = (text, timestamp) => ({ role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop', timestamp, api: 'openai-completions', provider: 'openai', model: 'fixture', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
const custom = (type, id, timestamp) => ({ role: 'custom', customType: type, content: 'INTERNAL CONTEXT THAT MUST NOT BE A USER BUBBLE', display: false, details: { exchangeId: id }, timestamp });

test('asynchronous completion starts a new visible assistant turn even after Chief was answering a teammate', () => {
  const messages = toMessages([
    custom(PEER_REQUEST, 'incoming', 1), assistant('Private peer answer', 2),
    custom(PEER_RESULT, 'completed', 3), assistant('The original task finished.', 4),
  ]);
  assert.deepEqual(messages.map(item => [item.role, item.text]), [['collaboration', ''], ['collaboration', ''], ['assistant', 'The original task finished.']]);
  assert.equal(JSON.stringify(messages).includes('INTERNAL CONTEXT'), false);
});

test('dispatch and completion markers for the same exchange render once, while separate summaries stay visible', () => {
  const exchange = { id: 'task', threadId: 'thread', fromId: 'chief', toId: 'writer', question: 'Work', answer: 'Done', status: 'done', createdAt: 1 };
  const messages = toMessages([custom(PEER_OUTGOING, exchange.id, 1), assistant('Dispatched.', 2), custom(PEER_RESULT, exchange.id, 3), assistant('Task finished.', 4)]);
  const entries = conversationEntries('chief', messages, undefined, [], [exchange]);
  assert.equal(entries.filter(item => item.kind === 'collaboration').length, 1); assert.equal(entries.find(item => item.kind === 'collaboration').exchanges.length, 1);
  assert.deepEqual(entries.filter(item => item.kind === 'assistant').map(item => item.message.text), ['Dispatched.', 'Task finished.']);
});

test('a native completion message and its summary survive SDK session reopening', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'pikins-chief-messages-'));
  try {
    const manager = SessionManager.create(directory, path.join(directory, 'sessions'));
    manager.appendCustomMessageEntry(PEER_RESULT, 'Private result envelope', false, { exchangeId: 'done' }); manager.appendMessage(assistant('Task result for the user.', Date.now()));
    const reopened = SessionManager.open(manager.getSessionFile()), messages = transcriptMessages({ sessionManager: reopened });
    assert.deepEqual(messages.map(item => item.role), ['collaboration', 'assistant']); assert.equal(messages[0].collaborationId, 'done'); assert.ok(messages.every(item => item.id));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('Chief signals all pending team interactions without becoming busy or transferring them to itself', () => {
  const approval = { botId: 'writer', status: 'pending' }, chief = { bot: { id: 'chief', role: 'chief' }, busy: false };
  assert.equal(botUiState('chief', chief, [approval]), 'approval'); assert.equal(chief.busy, false);
  assert.equal(botUiState('other', { bot: { id: 'other', role: 'bot' }, busy: false }, [approval]), 'idle');
  assert.equal(botUiState('chief', { ...chief, qna: [{ botId: 'writer', status: 'pending' }] }, []), 'qna'); assert.equal(approval.botId, 'writer');
});
