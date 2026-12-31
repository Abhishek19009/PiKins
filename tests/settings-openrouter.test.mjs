import test from 'node:test';
import assert from 'node:assert/strict';
import { docfooDecisionSettings } from '../dist/renderer/docfoo/docfoo-decision-settings.js';
import { researchSpeechSettings } from '../dist/renderer/settings/research-speech-settings.js';
import { DEFAULT_SPEECH_MODEL } from '../dist/shared/speech/speech.js';
import { Element, find, withDom } from './fixtures/minimal-dom.mjs';

class SettingsElement extends Element {
  get options() { return this.children; }
  add(option) { this.append(option); }
}
const elementById = (root, id) => find(root, element => element.id === id)[0];
const settle = () => new Promise(resolve => setImmediate(resolve));
const withSettingsDom = work => withDom(async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'Option');
  document.createElement = tag => new SettingsElement(tag);
  globalThis.Option = class extends Element {
    constructor(text, value) { super('option'); this.textContent = text; this.value = value; }
  };
  try { await work(new SettingsElement('section')); }
  finally { if (descriptor) Object.defineProperty(globalThis, 'Option', descriptor); else delete globalThis.Option; }
});

test('DocFoo card has a compact provider-only label, no instruction paragraph, and shared configuration button', () => withSettingsDom(async host => {
  const calls = []; let configured = 0;
  const state = { model: 'typesafe/jev-1.13', configured: true, updatedAt: 1, models: [{ id: 'typesafe/jev-1.13', name: 'Jev' }, { id: 'nace-ai/drex-v2', name: 'Drex' }] };
  docfooDecisionSettings(host, async (action, payload) => { calls.push({ action, payload }); return action === 'docfoo:decision-state' ? state : true; }, () => { configured++; });
  await settle();
  const select = elementById(host, 'docfoo-decision-model'), connect = elementById(host, 'docfoo-configure-openrouter');
  assert.equal(select.getAttribute('aria-label'), 'Decision model · OpenRouter only');
  assert.ok(find(host, element => element.tagName === 'LABEL')[0].textContent.startsWith('Decision model · OpenRouter only'));
  assert.equal(find(host, element => element.tagName === 'P').length, 1);
  assert.ok(!host.textContent.includes('Jev is the initial saved choice'));
  assert.equal(connect.textContent, 'Configure OpenRouter'); connect.click(); assert.equal(configured, 1);
  select.value = 'nace-ai/drex-v2'; select.onchange(); await elementById(host, 'save-docfoo-decision').click();
  assert.deepEqual(calls.at(-1), { action: 'docfoo:decision-model', payload: { model: 'nace-ai/drex-v2' } });
  assert.equal(elementById(host, 'docfoo-decision-status').textContent, 'Saved.');
}));

test('Speech settings has no separate API-key field and uses shared provider configuration without displaying key-source instructions', () => withSettingsDom(async host => {
  const calls = []; let configured = 0, changed = 0;
  const state = { configured: true, source: 'environment', models: [{ id: DEFAULT_SPEECH_MODEL, name: 'Qwen ASR' }] };
  researchSpeechSettings(host, {}, async (action, payload) => { calls.push({ action, payload }); return action === 'speech:status' ? state : true; }, async () => { changed++; }, () => { configured++; });
  await settle();
  const card = elementById(host, 'speech-settings');
  assert.equal(elementById(host, 'speech-key'), undefined); assert.equal(elementById(host, 'speech-key-save'), undefined);
  assert.ok(!card.textContent.includes('OpenRouter API key')); assert.ok(!card.textContent.includes('environment takes precedence'));
  assert.ok(card.textContent.includes('Transcription model · OpenRouter only')); assert.ok(card.textContent.includes('discarded locally'));
  assert.equal(elementById(host, 'speech-connection-status').hidden, true);
  const connect = elementById(host, 'speech-configure-openrouter'); assert.equal(connect.textContent, 'Configure OpenRouter'); connect.click(); assert.equal(configured, 1);
  await elementById(host, 'speech-save').click(); assert.equal(changed, 1);
  assert.deepEqual(calls.at(-1), { action: 'settings:speech', payload: { enabled: true, model: DEFAULT_SPEECH_MODEL } });
  assert.ok(calls.every(call => call.action !== 'speech:key-save'));
}));

test('missing speech credentials show only a concise connection notice, not a replacement key editor', () => withSettingsDom(async host => {
  researchSpeechSettings(host, {}, async () => ({ configured: false, source: 'none', models: [] }), async () => {}, () => {});
  await settle();
  const status = elementById(host, 'speech-connection-status'); assert.equal(status.hidden, false); assert.equal(status.textContent, 'OpenRouter is not configured.');
  assert.equal(elementById(host, 'speech-key'), undefined); assert.ok(elementById(host, 'speech-configure-openrouter'));
}));
