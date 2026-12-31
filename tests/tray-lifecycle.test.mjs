import test from 'node:test';
import assert from 'node:assert/strict';
import { TrayLifecycle } from '../dist/main/app/tray-lifecycle.js';
const fixture = (overrides = {}) => {
  const calls = [], hooks = { hide: () => calls.push('hide'), show: () => calls.push('show'), quit: () => calls.push('quit'), immediateExit: () => false, blocked: () => undefined, confirm: async () => true, shutdown: async () => { calls.push('shutdown'); }, warning: value => calls.push(value), ...overrides };
  return { calls, lifecycle: new TrayLifecycle(hooks) };
};
const event = () => ({ prevented: false, preventDefault() { this.prevented = true; } });

test('X/Alt+F4 hide the existing window without terminating work or clearing drafts', () => {
  const f = fixture(), e = event(); f.lifecycle.close(e); assert.equal(e.prevented, true); assert.deepEqual(f.calls, ['hide']);
});
test('explicit native app quit is intercepted; shutdown completes once before exit', async () => {
  let finish, started; const began = new Promise(resolve => { started = resolve; });
  const f = fixture({ shutdown: async () => { f.calls.push('shutdown'); started(); await new Promise(resolve => { finish = resolve; }); } });
  const e = event(); f.lifecycle.beforeQuit(e); assert.equal(e.prevented, true);
  const quit = f.lifecycle.requestQuit(); await began; assert.deepEqual(f.calls, ['shutdown']);
  assert.equal(f.lifecycle.requestQuit(), quit); finish(); assert.equal(await quit, true); assert.deepEqual(f.calls, ['shutdown', 'quit']);
  const nativeClose = event(), nativeQuit = event(); f.lifecycle.close(nativeClose); f.lifecycle.beforeQuit(nativeQuit);
  assert.equal(nativeClose.prevented, false); assert.equal(nativeQuit.prevented, false);
  await f.lifecycle.requestQuit(); assert.deepEqual(f.calls, ['shutdown', 'quit']);
});
test('a pending backup/update blocks Quit, not hide; cancellation and failed cleanup remain recoverable', async () => {
  const f = fixture({ blocked: () => 'Wait for backup.' });
  assert.equal(await f.lifecycle.requestQuit(), false); assert.deepEqual(f.calls, ['show', 'Wait for backup.']);
  const e = event(); f.lifecycle.close(e); assert.equal(e.prevented, true); assert.equal(f.calls.at(-1), 'hide');
  const cancelled = fixture({ confirm: async () => false }); assert.equal(await cancelled.lifecycle.requestQuit(), false); assert.deepEqual(cancelled.calls, []);
  let attempts = 0; const failed = fixture({ shutdown: async () => { if (!attempts++) throw new Error('Retry cleanup.'); } });
  assert.equal(await failed.lifecycle.requestQuit(), false); assert.deepEqual(failed.calls, ['show', 'Retry cleanup.']);
  assert.equal(await failed.lifecycle.requestQuit(), true); assert.equal(failed.calls.at(-1), 'quit');
});
test('verified update/restore restarts and Windows shutdown are not converted into hide-to-tray', () => {
  for (const system of [false, true]) {
    const f = fixture({ immediateExit: () => !system }); if (system) f.lifecycle.sessionEnding();
    const close = event(), quit = event(); f.lifecycle.close(close); f.lifecycle.beforeQuit(quit);
    assert.equal(close.prevented, false); assert.equal(quit.prevented, false); assert.deepEqual(f.calls, []);
  }
});
