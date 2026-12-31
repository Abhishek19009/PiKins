import { app, BrowserWindow, nativeImage } from 'electron';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BrowserController } from '../../dist/main/browser/browser.js';
import { BrowserFileAccess } from '../../dist/main/browser/browser-files.js';
import { browserTools } from '../../dist/main/browser/browser-tools.js';

const root = process.env.PIKINS_BROWSER_FILES_SMOKE_ROOT;
if (!root) throw new Error('Run through scripts/browser-files-smoke.mjs.');
mkdirSync(path.join(root, 'profile'));
app.setPath('userData', path.join(root, 'profile'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(name, predicate) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    let timer;
    try {
      const expired = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Local browser check stalled: ${name}`)), 5000); });
      if (await Promise.race([predicate(), expired])) return;
    } finally { clearTimeout(timer); }
    await sleep(100);
  }
  throw new Error(`Local browser check timed out: ${name}`);
}

// A real PDF with a large red rectangle distinguishes its rendered document
// from an empty/failed viewer, its toolbar, or the previous (blue) image.
function pdf() {
  const stream = '1 0 0 rg\n72 500 300 150 re f\n0 0 0 rg\nBT /F1 24 Tf 72 700 Td (Local PDF preview) Tj ET\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`,
  ];
  let text = '%PDF-1.4\n', offsets = [0];
  for (let i = 0; i < objects.length; i++) { offsets.push(Buffer.byteLength(text)); text += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`; }
  const xref = Buffer.byteLength(text);
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  return `${text}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}
function containsColor(shot, channel) {
  if (!shot) return false;
  const bitmap = nativeImage.createFromBuffer(Buffer.from(shot.data, 'base64')).toBitmap();
  let matches = 0;
  for (let i = 0; i < bitmap.length; i += 4) {
    if (bitmap[i + channel] > 220 && bitmap[i + 1] < 40 && bitmap[i + (2 - channel)] < 40) matches++;
  }
  return matches > 1000;
}

let win, browser, server;
void app.whenReady().then(async () => {
  try {
    const workspace = path.join(root, 'project #1 %'), outside = path.join(root, 'external');
    mkdirSync(workspace); mkdirSync(outside); mkdirSync(path.join(workspace, 'assets'));
    const image = path.join(workspace, 'image #1 %.png'), html = path.join(workspace, 'grid.html'), document = path.join(workspace, 'report #1 %.pdf');
    const bitmap = Buffer.alloc(100 * 100 * 4);
    for (let i = 0; i < bitmap.length; i += 4) { bitmap[i] = 255; bitmap[i + 3] = 255; }
    const png = nativeImage.createFromBitmap(bitmap, { width: 100, height: 100 }).toPNG();
    writeFileSync(image, png); writeFileSync(path.join(outside, 'secret.png'), png);
    writeFileSync(path.join(workspace, 'assets', 'styles.css'), '#local { width: 100px; height: 100px; }');
    writeFileSync(path.join(workspace, 'assets', 'script.js'), 'window.localScriptLoaded = true;');
    writeFileSync(html, '<title>Local HTML preview</title><link rel="stylesheet" href="assets/styles.css"><script src="assets/script.js"></script><h1>Local visual preview</h1><img id="local" src="image%20%231%20%25.png"><img id="blocked" src="../external/secret.png">');
    writeFileSync(document, pdf());
    writeFileSync(path.join(outside, 'preview.html'), '<title>External preview</title><img id="external" src="secret.png">');
    win = new BrowserWindow({ width: 1000, height: 800, show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    win.show();
    let epoch = 0, allowExternal = false, screenshots = 0;
    const bot = { id: 'browser-files-smoke', workspace };
    const approvals = {
      authorizationEpoch: () => epoch,
      request: async (_bot, tool) => { if (tool === 'screenshot') { screenshots++; return true; } assert.equal(tool, 'outside_workspace_read'); return allowExternal; },
    };
    const files = new BrowserFileAccess(() => bot, approvals);
    browser = new BrowserController(win, bot.id, files);
    browser.setBounds({ x: 0, y: 0, width: 900, height: 700 }); browser.show();
    const tools = browserTools(bot.id, browser, approvals), navigate = tools.find(tool => tool.name === 'navigate'), screenshot = tools.find(tool => tool.name === 'screenshot');
    const open = async (url, new_tab = false) => {
      const result = await navigate.execute('native-navigate', { url, new_tab });
      assert.notEqual(result.details.failed, true, result.content[0].text);
      assert.match(result.content[0].text, /Navigated to|Opened tab/);
    };
    assert.equal(browser.createTab(pathToFileURL(html).href), -1); // No file scope yet.
    await open(html);
    const wc = browser.getWebContents();
    await until('local assets and blocked outside image', () => wc.executeJavaScript("window.localScriptLoaded === true && document.getElementById('local').naturalWidth === 100 && getComputedStyle(document.getElementById('local')).width === '100px' && document.getElementById('blocked').complete && document.getElementById('blocked').naturalWidth === 0"));
    assert.equal((await browser.pageContext()).url, pathToFileURL(html).href);
    assert.match((await tools.find(tool => tool.name === 'read_page').execute('read', {})).content[0].text, /Local visual preview/);
    await until('HTML screenshot', async () => containsColor(await browser.screenshot(), 0));
    const shared = await screenshot.execute('capture-local', {}); assert.equal(shared.content[0].type, 'image'); assert.equal(screenshots, 1);
    await open(image, true); assert.equal(browser.getTabs().length, 2);
    await until('standalone image', () => browser.getWebContents().executeJavaScript('document.images[0]?.naturalWidth === 100'));
    await until('image screenshot', async () => containsColor(await browser.screenshot(), 0));
    const pdfUrl = pathToFileURL(document); pdfUrl.hash = '#page=1';
    await open(pdfUrl.href);
    await until('rendered PDF screenshot', async () => containsColor(await browser.screenshot(), 2));

    server = createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<title>Web still works</title><h1>Web navigation</h1>'); });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const webUrl = `http://127.0.0.1:${server.address().port}/`;
    await open(webUrl);
    assert.equal(browser.getTabs().find(tab => tab.id === browser.getActiveId()).title, 'Web still works');
    await browser.backAndWait(); await until('PDF history', async () => containsColor(await browser.screenshot(), 2));
    await browser.forwardAndWait(); assert.equal(browser.getWebContents().getTitle(), 'Web still works');

    const credential = path.join(workspace, 'credential.html'); writeFileSync(credential, '<input type="password">');
    // A human can open a credential page; agent reads/captures remain blocked.
    await browser.navigateAndWait(pathToFileURL(credential).href); await browser.refreshPrivacy();
    assert.equal(browser.isPrivate(), true);
    assert.match((await screenshot.execute('private-local', {})).content[0].text, /private/); assert.equal(screenshots, 1);
    await browser.navigateAndWait(webUrl); await browser.refreshPrivacy();
    assert.equal(browser.isPrivate(), false);

    const external = path.join(outside, 'preview.html');
    const denied = await navigate.execute('external-denied', { url: external }); assert.match(denied.content[0].text, /Denied/);
    allowExternal = true; await open(external);
    await until('approved external resource', () => browser.getWebContents().executeJavaScript("document.getElementById('external').naturalWidth === 100"));
    epoch++; assert.equal(browser.isPrivate(), true); assert.equal(await browser.pageContext(), null);
    assert.match((await screenshot.execute('revoked', {})).content[0].text, /private/); assert.equal(screenshots, 1);
    browser.disposeTabs(); assert.equal(files.canRead(pathToFileURL(html).href), false);
    console.log('PIKINS_BROWSER_FILES_READY', JSON.stringify({ html: true, image: true, pdf: true, screenshots: true, history: true, blockedAssets: true, permissions: true }));
    win.destroy(); if (server) await new Promise(resolve => server.close(resolve));
    app.exit(0);
  } catch (error) {
    console.error(error);
    browser?.disposeTabs(); win?.destroy(); server?.close(); app.exit(1);
  }
});
