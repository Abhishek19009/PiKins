import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { physicalKeyboardSmokeEnabled, windowsTestKeyboard } from '../dist/main/smoke/ui-keyboard-smoke.js';

function fixture(reply = () => 'ok', options = {}) {
  const commands = [], child = new EventEmitter(), state = { focused: true, script: '' };
  child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.stdin = new Writable({ write(chunk, _encoding, done) {
    for (const value of chunk.toString().trim().split('\n')) {
      commands.push(value);
      queueMicrotask(() => {
        if (value === 'quit') { child.emit('exit', 0, null); return; }
        const response = reply(value, state);
        if (response !== undefined) child.stdout.write(response + '\n');
      });
    }
    done();
  } });
  child.kill = () => { child.emit('exit', null, 'SIGTERM'); return true; };
  const handle = Buffer.alloc(8); handle.writeBigUInt64LE(1234n);
  const win = { isDestroyed: () => false, isFocused: () => state.focused, getNativeWindowHandle: () => handle };
  const spawn = (_command, args) => { state.script = args.at(-1); queueMicrotask(() => child.stdout.write('ready\n')); return child; };
  return { child, state, commands, start: () => windowsTestKeyboard(win, { platform: 'win32', spawn, focusAttempts: 3, focusDelayMs: 0, ...options }) };
}

test('keyboard fixture verifies native foreground focus and preserves SendInput safety guards', async () => {
  const f = fixture(), keyboard = await f.start();
  try {
    await keyboard.focus(); await keyboard.verifyFocus(); await keyboard.down('alt'); await keyboard.down('backquote');
    await keyboard.up('backquote'); await keyboard.up('alt');
    assert.deepEqual(f.commands, ['window:1234', 'focus', 'check', 'down:56', 'down:41', 'up:41', 'up:56']);
    assert.match(f.state.script, /if \(!up\) VerifyFocus\(\)/);
    assert.match(f.state.script, /held.Count != 0/);
    assert.match(f.state.script, /finally \{ \[PiKinsTestKeys\]::Release\(\) \}/);
    assert.match(f.state.script, /Marshal.GetLastWin32Error\(\)/);
  } finally { await keyboard.close(); }
  assert.equal(f.commands.at(-1), 'quit');
});

test('only acquiring foreground focus is retried, with a finite attempt limit', async () => {
  let focus = 0;
  const f = fixture(value => value === 'focus' && ++focus < 3 ? 'failed:Test window is not foreground: expected HWND=1234, actual HWND=9999' : 'ok');
  const keyboard = await f.start();
  try { await keyboard.focus(); assert.equal(f.commands.filter(value => value === 'focus').length, 3); }
  finally { await keyboard.close(); }
  const blocked = fixture(value => value === 'focus' ? 'failed:Test window is not foreground: expected HWND=1234, actual HWND=9999' : 'ok');
  const second = await blocked.start();
  try {
    await assert.rejects(second.focus(), /command focus.*expected HWND=1234, actual HWND=9999/);
    assert.equal(blocked.commands.filter(value => value === 'focus').length, 3);
  } finally { await second.close(); }
});

test('a failed key-down retains native reason and focus state, and never replays input', async () => {
  const f = fixture((value, state) => {
    if (value.startsWith('down:')) { state.focused = false; return 'failed:Test window is not foreground: expected HWND=1234, actual HWND=9999'; }
    return 'ok';
  });
  const keyboard = await f.start(); f.child.stderr.write('native fixture diagnostic');
  try {
    await assert.rejects(keyboard.down('alt'), error => /command down:56/.test(error.message) && /actual HWND=9999/.test(error.message) && /Electron focused=false/.test(error.message) && /native fixture diagnostic/.test(error.message));
    assert.deepEqual(f.commands, ['window:1234', 'down:56']);
  } finally { await keyboard.close(); }
});

test('held keys forbid refocusing, but releases remain possible after losing focus', async () => {
  const f = fixture(), keyboard = await f.start();
  try {
    await keyboard.down('alt');
    await assert.rejects(keyboard.focus(), /Refusing to refocus/);
    assert.equal(f.commands.includes('focus'), false);
    f.state.focused = false; await keyboard.up('alt');
    f.state.focused = true; await keyboard.focus();
  } finally { await keyboard.close(); }
});

test('Win32 input refusal and focus-check errors are diagnostic, not retried', async () => {
  const f = fixture(value => value === 'focus' ? 'failed:SendInput refused scan=56, sent=0, Win32 error=5' : 'ok');
  const keyboard = await f.start();
  try {
    await assert.rejects(keyboard.focus(), /Win32 error=5/);
    assert.equal(f.commands.filter(value => value === 'focus').length, 1);
  } finally { await keyboard.close(); }
  const check = fixture(value => value === 'check' ? 'failed:Test window is not foreground: actual HWND=9999' : 'ok');
  const second = await check.start();
  try { await assert.rejects(second.verifyFocus(), /command check.*actual HWND=9999/); }
  finally { await second.close(); }
});

test('missing command acknowledgements fail with the command name and still quit cleanly', async () => {
  const f = fixture(value => value === 'check' ? undefined : 'ok', { timeoutMs: 10 });
  const keyboard = await f.start();
  try { await assert.rejects(keyboard.verifyFocus(), /command check.*response timed out/); }
  finally { await keyboard.close(); }
  assert.equal(f.commands.at(-1), 'quit');
});

test('physical keyboard injection is explicitly opt-in and Windows-only', () => {
  assert.equal(physicalKeyboardSmokeEnabled({}, 'win32'), false);
  assert.equal(physicalKeyboardSmokeEnabled({ PIKINS_PHYSICAL_KEYBOARD_SMOKE: '0' }, 'win32'), false);
  assert.equal(physicalKeyboardSmokeEnabled({ PIKINS_PHYSICAL_KEYBOARD_SMOKE: 'true' }, 'win32'), false);
  assert.equal(physicalKeyboardSmokeEnabled({ PIKINS_PHYSICAL_KEYBOARD_SMOKE: '1' }, 'win32'), true);
  assert.equal(physicalKeyboardSmokeEnabled({ PIKINS_PHYSICAL_KEYBOARD_SMOKE: '1' }, 'linux'), false);
});

test('non-Windows keyboard checks do not start a native input process', async () => {
  assert.equal(await windowsTestKeyboard({}, { platform: 'linux', spawn: () => assert.fail('No native process expected.') }), undefined);
});
