import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync, symlinkSync, realpathSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const electron = new URL('./fixtures/electron-stub.mjs', import.meta.url).href;
registerHooks({ resolve(specifier, context, next) { return specifier === 'electron' ? { url: electron, shortCircuit: true } : next(specifier, context); } });
const { safeStorage } = await import('./fixtures/electron-stub.mjs');
const { SecureCredentials } = await import('../dist/main/security/secure-credentials.js');
const { Engine } = await import('../dist/main/agents/engine.js');
const { Store } = await import('../dist/main/storage/store.js');
const { ChatFiles } = await import('../dist/main/media/chat-files.js');
const { Documents } = await import('../dist/main/documents/documents.js');
const { PythonRuntime } = await import('../dist/main/runtime/python-runtime.js');
const { Skills } = await import('../dist/main/skills/skills.js');
const { Approvals } = await import('../dist/main/security/approvals.js');
const { Marimo } = await import('../dist/main/integrations/marimo/marimo.js');
const { notebookValidation } = await import('../dist/main/integrations/marimo/marimo-runtime.js');
const { canonicalDataRoot, dataDirectory, assertDataDirectory, TrustedDataRoot } = await import('../dist/main/app/app-data-path.js');
async function temporary(work) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-startup-regression-'));
  try { await work(root); } finally { rmSync(root, { recursive: true, force: true }); }
}

for (const kind of ['unavailable storage', 'decryption failure', 'invalid JSON', 'invalid schema']) test(`locked credentials isolate ${kind} without changing recovery bytes or permitting writes`, () => temporary(async root => {
  const previous = { ...safeStorage }, original = Buffer.from('ORIGINAL_ENCRYPTED_RECOVERY');
  writeFileSync(path.join(root, 'credentials.dpapi'), original);
  safeStorage.isEncryptionAvailable = () => kind !== 'unavailable storage';
  safeStorage.decryptString = () => { if (kind === 'decryption failure') throw new Error('secret diagnostic'); return kind === 'invalid JSON' ? 'invalid secret JSON' : 'null'; };
  try {
    const credentials = new SecureCredentials(root);
    assert.match(credentials.error, /preserved/); assert.doesNotMatch(credentials.error, /secret/);
    assert.deepEqual(await credentials.list(), []); assert.equal(await credentials.read('openai'), undefined);
    await assert.rejects(credentials.modify('openai', async () => ({ type: 'api_key', key: 'new' })), /unlock/);
    await assert.rejects(credentials.delete('openai'), /unlock/);
    assert.deepEqual(readFileSync(path.join(root, 'credentials.dpapi')), original);
    assert.equal(readdirSync(root).some(name => name === 'auth.json'), false);
  } finally { Object.assign(safeStorage, previous); }
}));

test('explicit credential recovery requires secure storage, retains an encrypted original, and supports retry unlock', () => temporary(async root => {
  const previous = { ...safeStorage }, file = path.join(root, 'credentials.dpapi'), original = Buffer.from('unreadable original');
  writeFileSync(file, original); safeStorage.isEncryptionAvailable = () => false;
  try {
    const credentials = new SecureCredentials(root);
    await assert.rejects(credentials.archiveLocked(), /secure storage/); assert.deepEqual(readFileSync(file), original);
    safeStorage.isEncryptionAvailable = () => true;
    safeStorage.encryptString = text => Buffer.from('encrypted:' + text);
    safeStorage.decryptString = bytes => { if (!bytes.toString().startsWith('encrypted:')) throw new Error('Wrong machine'); return bytes.toString().slice(10); };
    await credentials.archiveLocked(); assert.equal(credentials.error, undefined);
    const recovery = readdirSync(root).find(name => name.startsWith('credentials.dpapi.recovery-'));
    assert.deepEqual(readFileSync(path.join(root, recovery)), original);
    await credentials.modify('openai', async () => ({ type: 'api_key', key: 'fixture' }));
    const reopened = new SecureCredentials(root); assert.equal((await reopened.read('openai')).key, 'fixture');
    safeStorage.decryptString = () => { throw new Error('Temporarily locked'); }; reopened.reload(); assert.ok(reopened.error);
    safeStorage.decryptString = bytes => bytes.toString().slice(10); reopened.reload(); assert.equal(reopened.error, undefined);
    assert.equal((await reopened.read('openai')).key, 'fixture'); assert.deepEqual(readFileSync(path.join(root, recovery)), original);
  } finally { Object.assign(safeStorage, previous); }
}));

for (const catalogue of ['not JSON', 'null', '[null]', '[{"id":"unsafe"}]']) test(`Engine reaches a usable cached snapshot with locked credentials and catalogue ${catalogue}`, () => temporary(async root => {
  mkdirSync(path.join(root, 'marimo')); writeFileSync(path.join(root, 'marimo', 'catalogue.json'), catalogue);
  mkdirSync(path.join(root, 'pi')); writeFileSync(path.join(root, 'pi', 'credentials.dpapi'), 'locked original');
  const store = new Store(root), engine = new Engine(store, {}, root, path.join(root, 'docfoo-home'));
  const refresh = engine.refreshModels.bind(engine), modes = [];
  engine.refreshModels = (...args) => { modes.push(args); return refresh(...args); };
  try {
    await engine.init(); const snapshot = engine.snapshot();
    assert.ok(snapshot.views.length >= 2); assert.ok(engine.getRuntime()); assert.match(snapshot.error, /credentials/);
    assert.equal(snapshot.marimo.installed, false); assert.match(snapshot.marimo.error, /Original/);
    assert.deepEqual(modes, [[false, false]]); assert.deepEqual(engine.marimo.tools(store.data.bots[0]), []);
    assert.throws(() => engine.marimo.list(), /repair/i); await assert.rejects(engine.marimo.install(), /repair/i);
    assert.equal(readFileSync(path.join(root, 'marimo', 'catalogue.json'), 'utf8'), catalogue);
    assert.equal(readFileSync(path.join(root, 'pi', 'credentials.dpapi'), 'utf8'), 'locked original');
    await store.setAppearance({ ...store.data.appearance, theme: 'light', animations: true, chatFontSize: 16 });
    assert.equal(engine.snapshot().data.appearance.theme, 'light');
  } finally { await engine.dispose(); }
}));

test('slow optional model refresh and Marimo verification do not gate core initialization or settings', () => temporary(async root => {
  const store = new Store(root), engine = new Engine(store, {}, root, path.join(root, 'docfoo-home'));
  let release, verified = false;
  const gate = new Promise(resolve => { release = resolve; });
  engine.marimo.init = async () => { await gate; verified = true; };
  try {
    await engine.init(); assert.equal(verified, false); assert.ok(engine.snapshot().views.length);
    const refresh = engine.refreshModels.bind(engine); engine.refreshModels = async () => { await gate; return refresh(false, false); };
    const optional = engine.startOptionalServices();
    await store.setAppearance({ ...store.data.appearance, theme: 'light', animations: true, chatFontSize: 16 }); assert.equal(verified, false);
    release(); await optional; assert.equal(verified, true);
  } finally { release(); await engine.dispose(); }
}));

test('Documents, ChatFiles and Marimo accept a trusted root reached through an ancestor junction', () => temporary(async parent => {
  const real = path.join(parent, 'real'), alias = path.join(parent, 'alias'); mkdirSync(real);
  symlinkSync(real, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const root = path.join(alias, 'profile'), store = new Store(root), files = new ChatFiles(root), python = new PythonRuntime(root);
  const documents = new Documents(python, files, {}, root), skills = new Skills(store, canonicalDataRoot(root)), approvals = new Approvals(store), marimo = new Marimo(store, skills, approvals, root, () => {});
  try {
    assert.equal(documents.scratch, path.join(realpathSync(root), 'python', 'document-jobs'));
    const ref = files.put(store.data.bots[0].id, 'trusted.txt', Buffer.from('safe')); assert.equal(files.read(store.data.bots[0].id, ref).toString(), 'safe');
    marimo.python.installMarimo = async () => {}; marimo.python.hasMarimo = async () => true; marimo.runtime.check = async () => notebookValidation();
    await marimo.install(); const saved = await marimo.write({ name: 'Relocated' }); assert.equal(marimo.read(saved.id).name, 'Relocated');
  } finally { await documents.shutdown(); await marimo.shutdown(); await approvals.shutdown(); await store.close(); }
}));

test('canonical trusted roots do not permit linked children, replaced roots or post-construction escapes', () => temporary(async parent => {
  const root = canonicalDataRoot(path.join(parent, 'root')), outside = canonicalDataRoot(path.join(parent, 'outside'));
  const trusted = new TrustedDataRoot(root);
  writeFileSync(path.join(outside, 'keep.txt'), 'unchanged');
  symlinkSync(outside, path.join(root, 'python'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => new Documents(new PythonRuntime(root), {}, {}, root), /link/);
  assert.throws(() => dataDirectory(root, '..', 'outside'), /trusted/);
  const files = new ChatFiles(root); rmSync(files.root, { recursive: true }); symlinkSync(outside, files.root, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => files.put('12345678-1234-1234-1234-123456789abc', 'escape.txt', Buffer.from('no')), /link/);
  rmSync(root, { recursive: true }); symlinkSync(outside, root, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => assertDataDirectory(root, root), /link/); assert.throws(() => new ChatFiles(trusted), /link/); assert.deepEqual(readdirSync(outside), ['keep.txt']);
}));
