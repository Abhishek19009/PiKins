import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { browserAddress, BrowserFileAccess } from '../dist/main/browser/browser-files.js';

const fixture = async fn => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'pikins-browser-files-')));
  const workspace = path.join(root, 'workspace'), outside = path.join(root, 'external');
  mkdirSync(workspace); mkdirSync(outside);
  const bot = { id: 'local-preview', workspace }, calls = [];
  let epoch = 0, approve = async () => true;
  const approval = {
    authorizationEpoch: () => epoch,
    request: async (...args) => { calls.push(args); return approve(...args); },
  };
  const files = new BrowserFileAccess(() => bot, approval);
  try { await fn({ root, workspace, outside, bot, files, calls, revoke: () => epoch++, decide: fn => { approve = fn; } }); }
  finally { rmSync(root, { recursive: true, force: true }); }
};
const fileAddress = name => ({ kind: 'file', path: name, search: '', hash: '' });

test('browser addresses preserve web URLs/domains/ports while recognizing local paths', () => {
  for (const [input, url] of [
    ['https://example.com/page.html?x=1#section', 'https://example.com/page.html?x=1#section'],
    ['EXAMPLE.com:8443/page.html', 'https://EXAMPLE.com:8443/page.html'],
    ['localhost:3000', 'http://localhost:3000'],
    ['127.0.0.1:3000/image.png', 'http://127.0.0.1:3000/image.png'],
    ['[::1]:3000', 'http://[::1]:3000'],
  ]) assert.deepEqual(browserAddress(input), { kind: 'url', url });
  for (const input of ['report.html', 'report.pdf', 'image with spaces.png', './any.extension', '../page.html', 'build/page.html', 'assets\\preview.svg', 'C:\\My project\\page.html', 'D:/output/report.pdf', '/tmp/page.html']) {
    assert.deepEqual(browserAddress(` ${input} `), fileAddress(input));
  }
  for (const input of ['', 'search for pictures', 'javascript:alert(1)', 'data:text/html,hello', 'ftp://example.com/page.html', 'pikins-marimo://notebook/test', 'bad\0path']) {
    assert.throws(() => browserAddress(input));
  }
});

test('existing arbitrary filenames take precedence over bare-domain inference', () => fixture(async ({ workspace }) => {
  for (const name of ['custom.browser-format', 'example.com', 'a file without extension']) {
    writeFileSync(path.join(workspace, name), 'test');
    assert.deepEqual(browserAddress(name, workspace), fileAddress(name));
  }
}));

test('file URLs decode filenames once and retain PDF page fragments/query strings', () => fixture(async ({ workspace, files, calls }) => {
  const file = path.join(workspace, 'résumé #1 %20.pdf'); writeFileSync(file, '%PDF-1.4');
  const url = pathToFileURL(file); url.search = '?version=2'; url.hash = '#page=2';
  const address = browserAddress(url.href, workspace);
  assert.deepEqual(address, { kind: 'file', path: file, search: '?version=2', hash: '#page=2' });
  assert.equal(await files.authorize(address), url.href);
  assert.equal(files.canRead(url.href), true); assert.equal(files.readUrl(url.href), pathToFileURL(file).href); assert.equal(calls.length, 0);
  assert.equal(fileURLToPath(await files.authorize(fileAddress(file))), file);
  assert.throws(() => browserAddress('file:///invalid%2Fpath.html'));
}));

test('workspace previews allow neighbouring assets and other browser-compatible files, not outside resources', () => fixture(async ({ workspace, outside, files, calls }) => {
  const html = path.join(workspace, 'preview.html'), asset = path.join(workspace, 'assets', 'graphic.svg'), secret = path.join(outside, 'secret.txt');
  mkdirSync(path.dirname(asset)); writeFileSync(html, '<img src="assets/graphic.svg">'); writeFileSync(asset, '<svg/>'); writeFileSync(secret, 'secret');
  assert.equal(files.canRead(pathToFileURL(html).href), false);
  assert.equal(await files.authorize(browserAddress('preview.html', workspace)), pathToFileURL(html).href);
  assert.equal(files.canRead(pathToFileURL(asset).href), true);
  assert.equal(files.canRead(pathToFileURL(secret).href), false);
  assert.equal(files.canRead(pathToFileURL(workspace).href), false);
  assert.equal(files.canRead('https://example.com'), false);
  assert.equal(calls.length, 0);
  await assert.rejects(files.authorize(fileAddress('missing.png')), /does not exist/);
  await assert.rejects(files.authorize(fileAddress('.')), /regular file/);
  files.clear(); assert.equal(files.canRead(pathToFileURL(html).href), false);
}));

test('external preview consent explicitly authorizes only its resource folder and expires on revocation', () => fixture(async ({ root, workspace, outside, files, calls, revoke }) => {
  const html = path.join(outside, 'preview.html'), asset = path.join(outside, 'asset.png'), unrelated = path.join(root, 'unrelated.png');
  for (const file of [html, asset, unrelated]) writeFileSync(file, 'test');
  const url = await files.authorize(fileAddress(html));
  assert.equal(calls.length, 1); assert.equal(calls[0][1], 'outside_workspace_read');
  assert.match(calls[0][2], /folder and its subdirectories/);
  const detail = JSON.parse(calls[0][6]); assert.equal(detail.resolvedPath, outside); assert.match(detail.details, /Browser preview/);
  assert.equal(files.canRead(url), true); assert.equal(files.canRead(pathToFileURL(asset).href), true);
  assert.equal(files.canRead(pathToFileURL(unrelated).href), false);
  revoke(); assert.equal(files.canRead(url), false);
  writeFileSync(path.join(workspace, 'local.html'), 'local');
  const local = await files.authorize(fileAddress('local.html'));
  revoke(); assert.equal(files.canRead(local), true);
}));

test('denied, cancelled and revoked-during-approval previews never grant file access', () => fixture(async ({ outside, files, decide, revoke }) => {
  const file = path.join(outside, 'page.html'); writeFileSync(file, 'test'); const url = pathToFileURL(file).href;
  decide(async () => false); await assert.rejects(files.authorize(fileAddress(file)), /Denied/); assert.equal(files.canRead(url), false);
  decide(async () => { revoke(); return true; }); await assert.rejects(files.authorize(fileAddress(file)), /revoked/); assert.equal(files.canRead(url), false);
  const abort = new AbortController(); decide(async () => { abort.abort(); return true; });
  await assert.rejects(files.authorize(fileAddress(file), abort.signal), { name: 'AbortError' }); assert.equal(files.canRead(url), false);
}));

test('workspace changes or removal invalidate live file scopes and pending previews', () => fixture(async ({ workspace, outside, files, bot, decide }) => {
  const file = path.join(workspace, 'preview.html'); writeFileSync(file, 'test');
  const url = await files.authorize(fileAddress(file)); bot.workspace = outside;
  assert.equal(files.canRead(url), false);
  const external = path.join(workspace, 'external.html'); writeFileSync(external, 'test');
  decide(async () => { bot.workspace = null; return true; });
  await assert.rejects(files.authorize(fileAddress(external)), /revoked|changed/);
  await assert.rejects(files.authorize(fileAddress(file)), /Choose a coding workspace/);
}));

test('symlink escapes are checked for both the preview file and every linked resource', () => fixture(async ({ workspace, outside, files, calls, decide }) => {
  const local = path.join(workspace, 'local.html'), secret = path.join(outside, 'secret.svg'), link = path.join(workspace, 'escape');
  writeFileSync(local, 'test'); writeFileSync(secret, '<svg/>');
  try { symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (error.code === 'EPERM' || error.code === 'EACCES') return; throw error; }
  await files.authorize(fileAddress(local));
  const safe = path.join(workspace, 'assets'), safeLink = path.join(workspace, 'safe-link');
  mkdirSync(safe); writeFileSync(path.join(safe, 'image.svg'), '<svg/>');
  symlinkSync(safe, safeLink, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(files.readUrl(pathToFileURL(path.join(safeLink, 'image.svg')).href), pathToFileURL(path.join(safe, 'image.svg')).href);
  const escapedUrl = pathToFileURL(path.join(link, 'secret.svg')).href;
  assert.equal(files.canRead(escapedUrl), false);
  decide(async () => false); await assert.rejects(files.authorize(fileAddress(path.join(link, 'secret.svg'))), /Denied/);
  assert.equal(calls.at(-1)[1], 'outside_workspace_read'); assert.equal(files.canRead(escapedUrl), false);
}));
