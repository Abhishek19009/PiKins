import test from 'node:test';
import assert from 'node:assert/strict';
import { appShortcut } from '../dist/shared/app/app-shortcuts.js';
import { AppShortcutInput } from '../dist/main/app/app-shortcuts.js';
import { DEFAULT_SPEECH, parseSpeechHotkey, speechSettings } from '../dist/shared/speech/speech.js';

const input = { type: 'keyDown', code: 'KeyN', key: 'n', control: true, alt: false, shift: false, meta: false, isComposing: false, isAutoRepeat: false };
test('creation shortcuts match exact modifiers, with no key-up or IME activation', () => {
  assert.equal(appShortcut(input), 'new-bot');
  assert.equal(appShortcut({ ...input, shift: true }), 'new-collection');
  for (const patch of [{ type: 'keyUp' }, { control: false }, { alt: true }, { meta: true }, { code: 'KeyM' }, { isComposing: true }]) assert.equal(appShortcut({ ...input, ...patch }), null);
});
test('native routing works for chrome and forwarded browser input, never globally or on repeat', () => {
  let focused = true, destroyed = false, handler, prevented = 0;
  const sent = [], win = { isDestroyed: () => destroyed, isFocused: () => focused, webContents: { on: (name, callback) => { assert.equal(name, 'before-input-event'); handler = callback; } } };
  const router = new AppShortcutInput(win, action => sent.push(action)), event = { preventDefault: () => prevented++ };
  handler(event, input); router.key(event, { ...input, shift: true });
  handler(event, { ...input, isAutoRepeat: true });
  assert.deepEqual(sent, ['new-bot', 'new-collection']); assert.equal(prevented, 3);
  focused = false; handler(event, input); focused = true; destroyed = true; handler(event, input);
  assert.equal(prevented, 3); assert.equal(sent.length, 2);
});
test('transcription cannot take either creation shortcut, but other custom combinations still work', () => {
  const hotkey = { code: 'KeyN', control: true, alt: false, shift: false, meta: false };
  assert.equal(parseSpeechHotkey(hotkey), null); assert.equal(parseSpeechHotkey({ ...hotkey, shift: true }), null);
  assert.ok(parseSpeechHotkey({ ...hotkey, alt: true })); assert.ok(parseSpeechHotkey({ ...hotkey, code: 'KeyK' }));
  assert.deepEqual(speechSettings({ enabled: false, model: 'saved/asr', hotkey }), { enabled: false, model: 'saved/asr', hotkey: DEFAULT_SPEECH.hotkey });
});
