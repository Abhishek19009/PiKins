import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PermissionNotifications, permissionNotificationBackground } from '../dist/main/security/permission-notifications.js';
import { Approvals } from '../dist/main/security/approvals.js';
import { Store, closeStores, failWrites, readProfileDatabase } from './profile-fixture.mjs';

function fixture() {
  const state = { background: true, supported: true, name: 'Researcher', shown: [], opened: [], errors: [] };
  const notifications = new PermissionNotifications({
    background: () => state.background, supported: () => state.supported, botName: () => state.name,
    create: (title, body) => { const toast = new EventEmitter(); Object.assign(toast, { title, body, shows: 0, closes: 0, show() { this.shows++; }, close() { this.closes++; this.emit('close'); } }); state.shown.push(toast); return toast; },
    open: async id => { state.opened.push(id); }, error: error => state.errors.push(error),
  });
  return { state, notifications };
}
const approval = (id = 'one') => ({ id, botId: 'bot', tool: 'run_shell', description: 'password: do-not-display; private path/code', status: 'pending', createdAt: Date.now(), expiresAt: Date.now() + 60_000 });

test('background policy includes hidden, minimized and unfocused windows, but not destroyed ones', () => {
  let visible = true, minimized = false, focused = true, destroyed = false;
  const win = { isVisible: () => visible, isMinimized: () => minimized, isFocused: () => focused, isDestroyed: () => destroyed };
  assert.equal(permissionNotificationBackground(win), false);
  focused = false; assert.equal(permissionNotificationBackground(win), true);
  focused = true; minimized = true; assert.equal(permissionNotificationBackground(win), true);
  minimized = false; visible = false; assert.equal(permissionNotificationBackground(win), true);
  destroyed = true; assert.equal(permissionNotificationBackground(win), false);
});

test('pending permission toasts show only in the background and never expose action bodies', async () => {
  const { state, notifications } = fixture(), item = approval();
  state.background = false; notifications.pending(item); assert.equal(state.shown.length, 0);
  state.background = true; state.supported = false; notifications.pending(item); assert.equal(state.shown.length, 0);
  state.supported = true; notifications.pending(item); notifications.pending(item);
  assert.equal(state.shown.length, 1); assert.equal(state.shown[0].shows, 1);
  assert.equal(state.shown[0].title, 'Researcher needs permission'); assert.ok(!state.shown[0].body.includes('password'));
  state.shown[0].emit('click'); await Promise.resolve(); assert.deepEqual(state.opened, ['bot']); assert.equal(item.status, 'pending');
});
test('completed, expired, interrupted and deleted-owner requests are not actionable; resolved toasts close', () => {
  const { state, notifications } = fixture(), one = approval(), two = approval('two');
  notifications.pending(one); notifications.pending(two); one.status = 'approved';
  notifications.sync([one, two]); assert.equal(state.shown[0].closes, 1); assert.equal(state.shown[1].closes, 0);
  state.shown[0].emit('click'); assert.deepEqual(state.opened, []);
  two.expiresAt = 0; state.shown[1].emit('click'); assert.deepEqual(state.opened, []);
  for (const patch of [{ status: 'approved' }, { status: 'interrupted' }, { expiresAt: 0 }]) notifications.pending({ ...approval('new'), ...patch });
  state.name = undefined; notifications.pending(approval('missing')); assert.equal(state.shown.length, 2);
});
test('notification failures leave approval decisions and application lifecycle independent', () => {
  const { state, notifications } = fixture(); notifications.pending(approval());
  state.shown[0].emit('failed'); notifications.dispose(); assert.equal(state.shown[0].closes, 0);
  const failures = [], broken = new PermissionNotifications({ background: () => true, supported: () => true, botName: () => 'Bot', create: () => { throw new Error('Windows unavailable'); }, open: async () => {}, error: error => failures.push(error) });
  assert.doesNotThrow(() => broken.pending(approval())); assert.equal(failures.length, 1);
});
test('the approval hook runs once after durable admission, skips remembered consent and failed/aborted admissions', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-approval-toasts-')), store = new Store(root), gate = new Approvals(store), botId = store.data.activeBotId, pending = [];
  try {
    gate.onPending = item => { pending.push(item); assert.ok(readProfileDatabase(store.file).approvals.some(saved => saved.id === item.id && saved.status === 'pending')); };
    const waiting = gate.request(botId, 'click', 'First'); await store.flush(); assert.equal(pending.length, 1);
    await gate.respond(pending[0].id, 'allow-similar'); assert.equal(await waiting, true);
    assert.equal(await gate.request(botId, 'click', 'Remembered'), true); assert.equal(pending.length, 1);
    const abort = new AbortController(); abort.abort(); assert.equal(await gate.request(botId, 'type', 'Aborted', abort.signal), false);
    const recover = failWrites(store, 'disk failure');
    try { await assert.rejects(gate.request(botId, 'type', 'Failed admission'), /disk failure/); } finally { recover(); }
    assert.equal(pending.length, 1);
    gate.onPending = () => { throw new Error('toast failed'); }; gate.onError = () => {};
    const next = gate.request(botId, 'type', 'Still reviewable'); await store.flush(); await gate.respond(store.data.approvals.at(-1).id, 'deny'); assert.equal(await next, false);
  } finally { await gate.shutdown(); await closeStores(root); rmSync(root, { recursive: true, force: true }); }
});
