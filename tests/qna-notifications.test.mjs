import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { QnaNotifications } from '../dist/main/security/qna-notifications.js';
import { Qna } from '../dist/main/agents/qna.js';

function fixture() {
  const state = { background: true, supported: true, name: 'Researcher', shown: [], opened: [], errors: [] };
  const notifications = new QnaNotifications({
    background: () => state.background, supported: () => state.supported, botName: () => state.name,
    create: (title, body) => { const toast = new EventEmitter(); Object.assign(toast, { title, body, shows: 0, closes: 0, show() { this.shows++; }, close() { this.closes++; this.emit('close'); } }); state.shown.push(toast); return toast; },
    open: async id => { state.opened.push(id); }, error: error => state.errors.push(error),
  });
  return { state, notifications };
}
const questions = [{ id: 'choice', label: 'Private project', prompt: 'password=private-value C:\\private\\plan.md', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }];
const batch = (botId = 'bot', id = 'call') => ({ id, botId, questions, status: 'pending', createdAt: Date.now() });

test('questions use private, background-only, deduplicated native notifications', async () => {
  const { state, notifications } = fixture(), item = batch();
  state.background = false; notifications.pending(item); assert.equal(state.shown.length, 0);
  state.background = true; state.supported = false; notifications.pending(item); assert.equal(state.shown.length, 0);
  state.supported = true; notifications.pending(item); notifications.pending(item);
  assert.equal(state.shown.length, 1); assert.equal(state.shown[0].shows, 1);
  assert.equal(state.shown[0].title, 'Researcher needs your answers'); assert.equal(state.shown[0].body, 'Open PiKins to review the questions.');
  assert.ok(!JSON.stringify(state.shown[0]).includes('private-value'));
  state.shown[0].emit('click'); await Promise.resolve(); assert.deepEqual(state.opened, ['bot']); assert.equal(item.status, 'pending');
  notifications.pending(item); assert.equal(state.shown.length, 1);
});

test('tool-call IDs are bot-scoped, resolved/stale/deleted toasts cannot open newer questions', () => {
  const { state, notifications } = fixture(), one = batch(), two = batch('other');
  notifications.pending(one); notifications.pending(two); assert.equal(state.shown.length, 2);
  notifications.sync([two]); assert.equal(state.shown[0].closes, 1); assert.equal(state.shown[1].closes, 0);
  state.shown[0].emit('click'); assert.deepEqual(state.opened, []);
  const newer = batch(); notifications.pending(newer); notifications.sync([newer]);
  state.shown[0].emit('click'); state.shown[1].emit('click'); assert.deepEqual(state.opened, []);
  notifications.sync([{ ...newer, status: 'cancelled' }]); assert.equal(state.shown[2].closes, 1);
  state.shown[2].emit('click'); assert.deepEqual(state.opened, []);
  notifications.pending(batch('deleted')); state.name = undefined; notifications.sync([batch('deleted')]);
  state.shown[3].emit('click'); assert.deepEqual(state.opened, []);
});

test('closing/failed notifications do not reappear; dispose invalidates pending click handlers', () => {
  const { state, notifications } = fixture(), item = batch();
  notifications.pending(item); state.shown[0].emit('close'); notifications.pending(item); assert.equal(state.shown.length, 1);
  notifications.pending(batch('other')); state.shown[1].emit('failed'); assert.equal(state.errors.length, 1);
  notifications.pending(batch('third')); notifications.dispose(); assert.equal(state.shown[2].closes, 1);
  state.shown[0].emit('click'); state.shown[2].emit('click'); assert.deepEqual(state.opened, []);
});

test('live Q&A lifecycle closes native toasts synchronously for answers and cancellations', async () => {
  const { state, notifications } = fixture(), qna = new Qna();
  qna.onPending = item => notifications.pending(item);
  qna.onChange = () => notifications.sync(qna.pendingFor('bot'));
  for (const mode of ['answer', 'cancel', 'abort', 'shutdown']) {
    const signal = new AbortController(), execution = qna.request('bot', mode, questions, signal.signal), toast = state.shown.at(-1);
    if (mode === 'answer') qna.respond('bot', mode, [{ questionId: 'choice', values: ['a'] }]);
    else if (mode === 'cancel') qna.cancel('bot', mode);
    else if (mode === 'abort') signal.abort(); else qna.shutdown();
    assert.equal(toast.closes, 1); toast.emit('click'); assert.deepEqual(state.opened, []); await execution;
  }
});

test('Windows failures cannot strand an awaiting question batch', async () => {
  const qna = new Qna(), errors = [];
  const notifications = new QnaNotifications({ background: () => true, supported: () => true, botName: () => 'Bot', create: () => { throw new Error('Windows unavailable'); }, open: async () => {}, error: error => errors.push(error) });
  qna.onPending = item => notifications.pending(item);
  const pending = qna.request('bot', 'call', questions); assert.equal(errors.length, 1); assert.equal(qna.pendingFor('bot').length, 1);
  qna.cancel('bot', 'call'); assert.equal((await pending).status, 'cancelled');
});
