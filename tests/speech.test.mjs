import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SpeechService, transcriptionModels, parseSpeechAudio } from '../dist/main/speech/speech.js';
import { speechCredential, saveSpeechKey } from '../dist/main/providers/openrouter-key.js';
import { SpeechInput, microphoneRequestAllowed } from '../dist/main/speech/speech-input.js';
import { DEFAULT_SPEECH_MODEL, DEFAULT_SPEECH, speechSettings, parseSpeechSettings, parseSpeechHotkey, speechHotkeyLabel, SpeechHotkeyLatch, releasesSpeechHotkey, releasesWindowsSpeechHotkey, SPEECH_MAX_BYTES } from '../dist/shared/speech/speech.js';
import { speechWav, insertSpeechText } from '../dist/shared/speech/speech-audio.js';
import { researchSettings } from '../dist/shared/app/research.js';
import { Store, createBot, closeStores, profileText, writeProfile, settleProfiles, blockWrites, unblockWrites } from './profile-fixture.mjs';
import { collectBackup } from '../dist/main/backup/backup-content.js';
const key = 'offline-fixture-key-never-real';
const audio = () => ({ id: randomUUID(), data: Buffer.from(speechWav([new Float32Array(16000)], 16000)).toString('base64'), format: 'wav', durationMs: 1000 });
const credential = async () => ({ key, source: 'saved' });
const json = value => new Response(JSON.stringify(value));
async function fixture(fn) { const root = mkdtempSync(path.join(tmpdir(), 'pikins-speech-')); try { return await fn(root); } finally { await closeStores(root);rmSync(root, { recursive: true, force: true }); } }

test('speech defaults to Qwen ASR and Alt+Backquote; preferences and keyboard capture are strictly validated', () => {
  assert.equal(speechSettings(undefined).model, DEFAULT_SPEECH_MODEL); assert.equal(speechHotkeyLabel(DEFAULT_SPEECH.hotkey), 'Alt + `');
  for (const bad of [{ ...DEFAULT_SPEECH, model: 'bad' }, { ...DEFAULT_SPEECH, enabled: 'true' }, { ...DEFAULT_SPEECH, hotkey: {} }]) assert.equal(parseSpeechSettings(bad), null);
  for (const bad of [{ ...DEFAULT_SPEECH.hotkey, alt: false }, { ...DEFAULT_SPEECH.hotkey, code: 'F4' }, { ...DEFAULT_SPEECH.hotkey, code: 'Escape' }]) assert.equal(parseSpeechHotkey(bad), null);
  assert.ok(parseSpeechHotkey({ code: 'KeyK', alt: false, control: true, shift: true, meta: false }));
  assert.equal(researchSettings(undefined).provider, 'parallel');
});
test('hold-to-talk ignores repeat, stops on either key release and resets on loss of context', () => {
  const latch = new SpeechHotkeyLatch(), hotkey = DEFAULT_SPEECH.hotkey, input = { type: 'keyDown', code: 'Backquote', alt: true, control: false, shift: false, meta: false };
  assert.equal(latch.input(input, hotkey), 'start'); assert.equal(latch.input({ ...input, isAutoRepeat: true }, hotkey), null);
  assert.equal(latch.input({ ...input, type: 'keyUp', code: 'AltLeft', alt: false }, hotkey), 'stop'); assert.equal(latch.input({ ...input, type: 'keyUp' }, hotkey), null);
  latch.input(input, hotkey); latch.reset(); assert.equal(latch.active, false); assert.equal(latch.input({ ...input, alt: false }, hotkey), null);
});
test('Windows releases match physical scan codes and modifiers even when Chromium omits key-up codes', () => {
  const hotkey = DEFAULT_SPEECH.hotkey;
  assert.equal(releasesWindowsSpeechHotkey(0xc0, 0x29, false, hotkey), true);
  assert.equal(releasesWindowsSpeechHotkey(0xde, 0x29, false, hotkey), true);
  assert.equal(releasesWindowsSpeechHotkey(0x12, 0x38, false, hotkey), true);
  assert.equal(releasesWindowsSpeechHotkey(0xa5, 0x38, true, hotkey), true);
  assert.equal(releasesWindowsSpeechHotkey(0x41, 0x1e, false, hotkey), false);
  assert.equal(releasesWindowsSpeechHotkey(0x11, 0x1d, false, hotkey), false);
  const custom = { code: 'KeyK', control: true, shift: true, alt: false, meta: false };
  assert.equal(releasesWindowsSpeechHotkey(0x4b, 0x25, false, custom), true);
  assert.equal(releasesWindowsSpeechHotkey(0x11, 0x1d, true, custom), true);
  assert.equal(releasesWindowsSpeechHotkey(0x10, 0x36, false, custom), true);
  assert.equal(releasesSpeechHotkey('', hotkey, 'Alt'), true);
  assert.equal(releasesSpeechHotkey('Unidentified', hotkey, '`'), true);
  assert.equal(releasesSpeechHotkey('', custom, 'k'), true);
  assert.equal(releasesSpeechHotkey('KeyX', hotkey, 'x'), false);
});
test('window-local WM_SYSKEYUP stops a held gesture without native/DOM key-up or a recording IPC acknowledgement', { skip: process.platform !== 'win32' }, () => {
  const win = new EventEmitter(), wc = new EventEmitter(), hooks = new Map(); let focused = true;
  wc.getURL = () => 'file:///app/index.html'; wc.session = { setPermissionCheckHandler() {}, setPermissionRequestHandler() {} };
  win.webContents = wc; win.isFocused = () => focused; win.isDestroyed = () => false; win.hookWindowMessage = (message, callback) => hooks.set(message, callback);
  const events = [], routing = new SpeechInput(win, () => speechSettings(undefined), value => events.push(value), 'file:///app/index.html');
  assert.ok(hooks.has(0x0101)); assert.ok(hooks.has(0x0105));
  routing.updateContext({ available: true, active: false, recording: false });
  const press = { type: 'keyDown', key: '`', code: 'Backquote', alt: true, control: false, shift: false, meta: false };
  wc.emit('before-input-event', { preventDefault() {} }, press);
  routing.updateContext({ available: true, active: false, recording: false });
  const key = Buffer.alloc(8), flags = Buffer.alloc(8); key.writeUInt32LE(0xc0); flags.writeUInt32LE((0x29 << 16 | 0x80000000) >>> 0);
  hooks.get(0x0105)(key, flags); assert.deepEqual(events, ['start', 'stop']);
  routing.updateContext({ available: true, active: false, recording: false }); wc.emit('before-input-event', { preventDefault() {} }, press);
  focused = false; hooks.get(0x0105)(key, flags); assert.equal(events.at(-1), 'start');
  win.emit('blur'); assert.equal(events.at(-1), 'cancel-recording');
});
test('environment key wins over the shared provider key; saved keys use Pi login, not plaintext files', async () => {
  let calls = 0; const runtime = { getAuth: async () => { calls++; return { auth: { apiKey: 'saved-fixture-key' } }; } };
  assert.deepEqual(await speechCredential(runtime, async () => 'environment-fixture-key'), { key: 'environment-fixture-key', source: 'environment' }); assert.equal(calls, 0);
  assert.deepEqual(await speechCredential(runtime, async () => undefined), { key: 'saved-fixture-key', source: 'saved' }); assert.equal(calls, 1);
  assert.deepEqual(await speechCredential(null, async () => undefined), { source: 'none' });
  await saveSpeechKey({ login: async (provider, type, interaction) => { assert.equal(provider, 'openrouter'); assert.equal(type, 'api_key'); assert.equal(await interaction.prompt({ type: 'secret' }), key); } }, key);
  await assert.rejects(saveSpeechKey(runtime, 'abc\nheader'), /valid/);
});
test('transcription catalogue filtering excludes ordinary audio-input chat and speech-output models', () => {
  const raw = { data: [{ id: DEFAULT_SPEECH_MODEL, name: 'Qwen ASR', architecture: { output_modalities: ['transcription'] } }, { id: 'audio/chat', name: 'Audio chat', architecture: { input_modalities: ['audio'], output_modalities: ['text'] } }, { id: 'audio/tts', architecture: { output_modalities: ['audio'] } }] };
  assert.deepEqual(transcriptionModels(raw), [{ id: DEFAULT_SPEECH_MODEL, name: 'Qwen ASR' }]); assert.throws(() => transcriptionModels({}), /invalid/);
});
test('catalogue refresh is explicit and keyless, preserves cache/selection on failure and excludes secrets', () => fixture(async root => {
  const cache = path.join(root, 'speech-models.json'); let fail = false, calls = 0;
  const service = new SpeechService(() => speechSettings(undefined), credential, cache, async (url, options) => { calls++; assert.ok(url.endsWith('/models?output_modalities=transcription')); assert.equal(options.headers.Authorization, undefined); if (fail) throw new TypeError('offline'); return json({ data: [{ id: 'openai/whisper-1', name: 'Whisper', architecture: { output_modalities: ['transcription'] } }] }); });
  assert.equal((await service.status()).models[0].id, DEFAULT_SPEECH_MODEL); assert.equal(calls, 0);
  const loaded = await service.refreshModels(); assert.equal(loaded.models[0].id, 'openai/whisper-1'); assert.equal(calls, 1);
  fail = true; await assert.rejects(service.refreshModels(), /offline/); assert.deepEqual((await service.status()).models, loaded.models);
  assert.equal(readFileSync(cache, 'utf8').includes(key), false); assert.equal(JSON.stringify(await service.status()).includes(key), false);
  const restored = new SpeechService(() => speechSettings(undefined), credential, cache); assert.deepEqual((await restored.status()).models, loaded.models);
}));
test('STT uploads only a bounded WAV to OpenRouter with the selected model and never sends the draft', async () => {
  const recording = audio(), calls = [], service = new SpeechService(() => speechSettings(undefined), credential, undefined, async (url, options) => { calls.push({ url, options, body: JSON.parse(options.body) }); return json({ text: ' hello world ', usage: { cost: 0.0001 } }); });
  assert.deepEqual(await service.transcribe(recording), { text: 'hello world' }); assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://openrouter.ai/api/v1/audio/transcriptions'); assert.equal(calls[0].options.headers.Authorization, `Bearer ${key}`); assert.equal(calls[0].body.model, DEFAULT_SPEECH_MODEL); assert.deepEqual(calls[0].body.input_audio, { data: recording.data, format: 'wav' }); assert.deepEqual(Object.keys(calls[0].body).sort(), ['input_audio', 'model']); assert.equal(service.busy, false);
});
test('audio validation rejects spoofed format, invalid base64 and size/duration excess before uploading', () => {
  const recording = audio(); assert.equal(parseSpeechAudio(recording).id, recording.id);
  for (const bad of [{ ...recording, id: 'wrong' }, { ...recording, data: '@@@@' }, { ...recording, data: 'YWJj' }, { ...recording, format: 'mp3' }, { ...recording, durationMs: 400000 }, { ...recording, data: 'A'.repeat(Math.ceil(SPEECH_MAX_BYTES / 3) * 4 + 4) }]) assert.throws(() => parseSpeechAudio(bad), /Invalid/);
});
test('transcription errors redact keys/audio, failure never retries and clears in-memory work', async () => {
  const recording = audio(); let calls = 0;
  const failed = new SpeechService(() => speechSettings(undefined), credential, undefined, async () => { calls++; return new Response(JSON.stringify({ error: { message: `${key}: ${recording.data}` } }), { status: 401 }); });
  await assert.rejects(failed.transcribe(recording), error => error.message.includes('401') && !error.message.includes(key) && !error.message.includes(recording.data)); assert.equal(calls, 1); assert.equal(failed.busy, false);
  const missing = new SpeechService(() => speechSettings(undefined), async () => ({ source: 'none' }), undefined, async () => { throw new Error('should not upload'); }); await assert.rejects(missing.transcribe(audio()), /OPENROUTER_API_KEY/);
});
test('cancel and timeout abort uploads, suppress concurrent work and do not make a paid retry', async () => {
  let started; const began = new Promise(resolve => { started = resolve; }); let calls = 0;
  const service = new SpeechService(() => speechSettings(undefined), credential, undefined, async (_url, options) => { calls++; started(); return new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })); });
  const recording = audio(), pending = service.transcribe(recording); await began; await assert.rejects(service.transcribe(audio()), /current transcription/); service.cancel(recording.id); await assert.rejects(pending, /cancelled/); assert.equal(calls, 1); assert.equal(service.busy, false);
  const timed = new SpeechService(() => speechSettings(undefined), credential, undefined, async (_url, options) => new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })), 10);
  const keepAlive = setTimeout(() => {}, 100); try { await assert.rejects(timed.transcribe(audio()), /timed out/); } finally { clearTimeout(keepAlive); }
});
test('WAV conversion is bounded mono PCM16 and transcript insertion never replaces typed text', () => {
  const bytes = speechWav([new Float32Array([1, -1, 0]), new Float32Array([1, -1, 0])], 16000), view = new DataView(bytes.buffer);
  assert.equal(Buffer.from(bytes).toString('ascii', 0, 4), 'RIFF'); assert.equal(view.getUint16(22, true), 1); assert.equal(view.getUint32(24, true), 16000); assert.equal(view.getInt16(44, true), 32767); assert.equal(view.getInt16(46, true), -32768);
  assert.deepEqual(insertSpeechText('before after', 'spoken', 7), { text: 'before spoken after', cursor: 14 }); assert.equal(insertSpeechText('draft', 'spoken').text, 'draft spoken'); assert.equal(insertSpeechText('draft', '').text, 'draft'); assert.throws(() => insertSpeechText('x'.repeat(12000), 'a'), /limit/);
});
test('five-minute WAV cap stays below the audio payload limit', () => {
  const bytes = speechWav([new Float32Array(16000 * 301)], 16000);
  assert.equal(bytes.byteLength, 44 + 16000 * 300 * 2); assert.ok(bytes.byteLength < SPEECH_MAX_BYTES);
});
test('malformed successful API responses cannot leak a raw key/audio body in errors', async () => {
  const service = new SpeechService(() => speechSettings(undefined), credential, undefined, async () => new Response(`${key} not-json raw audio`));
  await assert.rejects(service.transcribe(audio()), error => /invalid transcription response/.test(error.message) && !error.message.includes(key) && !error.message.includes('raw audio'));
});
test('microphone policy allows only leased audio from the focused local app main frame, never sites/camera', async () => {
  const local = 'file:///app/index.html', win = new EventEmitter(), wc = new EventEmitter(); let focus = true, check, request;
  wc.getURL = () => local; wc.session = { setPermissionCheckHandler: value => { check = value; }, setPermissionRequestHandler: value => { request = value; } }; win.webContents = wc; win.isFocused = () => focus;
  const events = [], input = new SpeechInput(win, () => speechSettings(undefined), value => events.push(value), local); input.updateContext({ available: true, active: false, recording: false });
  const details = { requestingUrl: local, isMainFrame: true, mediaType: 'audio' }; assert.equal(check(wc, 'media', 'file://', details), false);
  await input.prepare(randomUUID(), 'bot', async () => true); assert.equal(check(wc, 'media', 'file://', details), true); assert.equal(check(wc, 'media', 'file://', { ...details, mediaType: 'video' }), false); assert.equal(check(wc, 'media', 'file://', { ...details, isMainFrame: false }), false); assert.equal(check({}, 'media', 'file://', details), false);
  let allowed; request(wc, 'media', value => { allowed = value; }, { ...details, mediaTypes: ['audio', 'video'] }); assert.equal(allowed, false);
  focus = false; assert.equal(check(wc, 'media', 'file://', details), false); win.emit('blur'); assert.equal(events.at(-1), 'cancel-recording');
  assert.equal(microphoneRequestAllowed({ chrome: true, focused: true, leased: true, localUrl: false, mainFrame: true, mediaTypes: ['audio'] }), false);
});
test('native key release works across chrome/browser and late microphone setup cannot reauthorize after cancellation', async () => {
  const win = new EventEmitter(), wc = new EventEmitter(), local = 'file:///app/index.html'; wc.getURL = () => local; wc.session = { setPermissionCheckHandler() {}, setPermissionRequestHandler() {} }; win.webContents = wc; win.isFocused = () => true;
  const events = [], routing = new SpeechInput(win, () => speechSettings(undefined), event => events.push(event), local); routing.updateContext({ available: true, active: false, recording: false }); let prevented = 0;
  const event = { preventDefault: () => { prevented++; } }, input = { type: 'keyDown', key: '`', code: 'Backquote', alt: true, control: false, shift: false, meta: false };
  wc.emit('before-input-event', event, input); routing.updateContext({ available: true, active: true, recording: true }); routing.key(event, { ...input, type: 'keyUp', code: 'AltLeft', alt: false }); assert.deepEqual(events, ['start', 'stop']); assert.equal(prevented, 2);
  routing.key(event, { ...input, key: 'Escape', code: 'Escape' }); assert.equal(events.at(-1), 'cancel');
  routing.updateContext({ available: true, active: false, recording: false }); routing.key(event, input);
  routing.updateContext({ available: true, active: false, recording: false }); routing.updateContext({ available: true, active: true, recording: true });
  routing.key(event, { ...input, type: 'keyUp', code: 'AltLeft', alt: false }); assert.equal(events.at(-1), 'stop');
  let release; const id = randomUUID(), prepare = routing.prepare(id, 'bot', () => new Promise(resolve => { release = resolve; })); routing.release(id); release(true); await assert.rejects(prepare, /cancelled/);
});
test('preferences migrate and back up, but audio/catalogue/credentials and session grants never do', () => fixture(async root => {
  const store = new Store(root); store.data.research = { enabled: true, provider: 'exa' }; store.data.speech = { ...speechSettings(undefined), model: 'openai/whisper-1' }; await store.save();
  const reopened = new Store(root); assert.equal(reopened.data.speech.model, 'openai/whisper-1'); assert.equal(reopened.data.research.provider, 'exa');
  writeFileSync(path.join(root, 'speech-models.json'), 'CATALOGUE_CACHE'); writeFileSync(path.join(root, 'recording.wav'), 'AUDIO_PRIVATE');
  const destination = path.join(root, 'backup'), manifest = collectBackup(root, destination), data = JSON.parse(readFileSync(path.join(destination, 'pikins.json')));
  assert.deepEqual(data.speech, store.data.speech); assert.deepEqual(data.research, store.data.research); assert.equal(manifest.files.some(file => /speech-models|recording|credential/.test(file.path)), false);
}));
