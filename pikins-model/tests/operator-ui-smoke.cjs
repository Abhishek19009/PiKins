const { app, BrowserWindow } = require('electron');
const { createServer } = require('node:http');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const root = mkdtempSync(path.join(tmpdir(), 'pikins-operator-ui-'));
app.setPath('userData', root);
let server, legacyServer, win;
const waitFor = async (expression) => {
  for (let i = 0; i < 100; i++) { if (await win.webContents.executeJavaScript(expression)) return; await new Promise(resolve => setTimeout(resolve, 50)); }
  throw new Error(`UI condition timed out: ${expression}`);
};
app.whenReady().then(async () => {
  try {
    const { createOperatorServer } = await import('../operator/server.mjs');
    const models = [
      { key: 'inferx/test', name: 'InferX test model', id: 'test', provider: 'inferx', providerName: 'InferX', contextWindow: 128000, maxTokens: 8192, input: ['text'], reasoning: true, pricing: null },
      { key: 'opencode-go/test', name: '<img src=x onerror=alert(1)>', id: 'test', provider: 'opencode-go', providerName: 'OpenCode Go', contextWindow: 1000000, maxTokens: 32768, input: ['text', 'image'], reasoning: true, pricing: { input: 0.15, output: 0.6 } },
    ];
    let job = null, busy = false, fail = true;
    const catalogue = { refresh: async () => ({ models, warnings: ['Fixture warning: InferX pricing is unknown.'] }), keyFor: () => 'inferx/test' };
    const switcher = {
      state: () => ({ busy, job }), current: async () => ({ providerModel: 'test', endpoint: 'https://private.test', publicUrl: 'https://public.test/v1' }),
      start(key) {
        busy = true; job = { id: 'job', status: 'running', modelKey: key, messages: [{ text: 'Testing…' }] };
        setTimeout(() => { busy = false; job = fail ? { ...job, status: 'error', error: 'Insufficient account balance. Production was not changed.', messages: [...job.messages, { text: 'Preflight failed.' }] } : { ...job, status: 'done', version: 'test-version', messages: [...job.messages, { text: 'Updated successfully.' }] }; }, 150);
        return job;
      }, wait: async () => {},
    };
    ({ server } = createOperatorServer({ catalogue, switcher }));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const requests = [];
    legacyServer = createServer(async (request, response) => {
      requests.push(request.url);
      if (!['/', '/ui.js', '/ui.css', '/icon.svg'].includes(request.url) && !request.url.startsWith('/api/')) {
        response.writeHead(404, { 'Content-Type': 'application/json' }); return response.end('{"error":"Not found"}');
      }
      try {
        const chunks = []; for await (const chunk of request) chunks.push(chunk);
        const upstream = await fetch(`http://127.0.0.1:${server.address().port}${request.url}`, {
          method: request.method, headers: { ...(request.headers.authorization ? { Authorization: request.headers.authorization } : {}), ...(request.headers['content-type'] ? { 'Content-Type': request.headers['content-type'] } : {}) },
          ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
        });
        response.writeHead(upstream.status, Object.fromEntries(upstream.headers)); response.end(Buffer.from(await upstream.arrayBuffer()));
      } catch { response.writeHead(500); response.end(); }
    });
    await new Promise(resolve => legacyServer.listen(0, '127.0.0.1', resolve));
    win = new BrowserWindow({ show: false, width: 1000, height: 1000, webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } });
    const errors = []; win.webContents.on('console-message', (_event, level, message) => { if (level >= 3) errors.push(message); });
    await win.loadURL(`http://127.0.0.1:${legacyServer.address().port}`);
    await waitFor("document.getElementById('models').options.length === 2 && !document.getElementById('update').disabled");
    assert.equal(await win.webContents.executeJavaScript("document.getElementById('models').value"), 'inferx/test');
    assert.match(await win.webContents.executeJavaScript("document.getElementById('details').textContent"), /pricing unknown/);
    await win.webContents.executeJavaScript("document.getElementById('price-sort').click()");
    assert.equal(await win.webContents.executeJavaScript("document.getElementById('models').options[0].value"), 'opencode-go/test');
    assert.equal(await win.webContents.executeJavaScript("document.getElementById('models').hidden && document.getElementById('search')===null"), true);
    await win.webContents.executeJavaScript("document.getElementById('model-input').focus(); document.getElementById('model-input').click()");
    assert.equal(await win.webContents.executeJavaScript("document.getElementById('model-input').getAttribute('aria-expanded')"), 'true');
    assert.equal(await win.webContents.executeJavaScript("document.querySelectorAll('#model-options [role=option]').length"), 2);
    assert.equal(await win.webContents.executeJavaScript("document.querySelectorAll('#model-options img').length"), 0);
    await win.webContents.executeJavaScript("document.getElementById('model-input').value='no such model'; document.getElementById('model-input').dispatchEvent(new Event('input'))");
    assert.match(await win.webContents.executeJavaScript("document.getElementById('model-options').textContent"), /No matching configured models/);
    assert.equal(await win.webContents.executeJavaScript("document.getElementById('models').value"), 'inferx/test');
    assert.equal(await win.webContents.executeJavaScript("document.getElementById('update').disabled"), true);
    await win.webContents.executeJavaScript("document.getElementById('model-input').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    assert.equal(await win.webContents.executeJavaScript("document.getElementById('model-options').hidden && !document.getElementById('update').disabled"), true);
    assert.match(await win.webContents.executeJavaScript("document.getElementById('model-input').value"), /InferX test model/);
    await win.webContents.executeJavaScript("document.getElementById('model-input').click(); document.getElementById('model-input').value='opencode test'; document.getElementById('model-input').dispatchEvent(new Event('input'))");
    assert.equal(await win.webContents.executeJavaScript("document.querySelectorAll('#model-options [role=option]').length"), 1);
    await win.webContents.executeJavaScript("document.getElementById('model-input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))");
    assert.equal(await win.webContents.executeJavaScript("document.getElementById('models').value"), 'opencode-go/test');
    assert.equal(await win.webContents.executeJavaScript("document.getElementById('model-input').getAttribute('aria-expanded')"), 'false');
    await win.webContents.executeJavaScript("document.getElementById('model-input').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true})); document.getElementById('model-input').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}))");
    assert.equal(await win.webContents.executeJavaScript("document.getElementById('model-input').getAttribute('aria-activedescendant')"), 'model-option-1');
    await win.webContents.executeJavaScript("document.getElementById('model-input').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true})); document.getElementById('model-input').dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true}))");
    assert.equal(await win.webContents.executeJavaScript("document.getElementById('model-options').hidden"), true);
    assert.equal(await win.webContents.executeJavaScript("document.getElementById('models').value"), 'opencode-go/test');
    await win.webContents.executeJavaScript("document.getElementById('model-input').click(); document.getElementById('model-input').value='InferX'; document.getElementById('model-input').dispatchEvent(new Event('input')); document.querySelector('#model-options [role=option]').click()");
    assert.equal(await win.webContents.executeJavaScript("document.getElementById('models').value"), 'inferx/test');
    await win.webContents.executeJavaScript("document.getElementById('model-input').click(); document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))");
    assert.equal(await win.webContents.executeJavaScript("document.getElementById('model-options').hidden"), true);
    await win.webContents.executeJavaScript("window.confirm=()=>true; document.getElementById('update').click()");
    await waitFor("document.getElementById('update').disabled && !document.getElementById('progress').hidden");
    await waitFor("document.getElementById('error').textContent.includes('Insufficient account balance') && !document.getElementById('update').disabled");
    fail = false;
    await win.webContents.executeJavaScript("document.getElementById('update').click()");
    await waitFor("document.getElementById('status').textContent==='Worker updated' && !document.getElementById('update').disabled");
    assert.equal(await win.webContents.executeJavaScript("document.getElementById('error').hidden"), true);
    assert.match(await win.webContents.executeJavaScript("document.getElementById('notice').textContent"), /test-version/);
    assert.deepEqual(errors, []); assert.ok(!requests.some(url => url.includes('model-picker.js')));
    console.log('PIKINS_OPERATOR_UI_OK: legacy-server compatibility, integrated search, keyboard/click selection, price sorting, progress, failure and success states.');
    win.destroy();
    const closed = [legacyServer, server].map(listener => new Promise(resolve => listener.close(resolve)));
    legacyServer.closeAllConnections(); server.closeAllConnections(); await Promise.all(closed);
    app.exit(0);
  } catch (error) { console.error(error.stack); win?.destroy(); legacyServer?.close(); legacyServer?.closeAllConnections(); server?.close(); server?.closeAllConnections(); app.exit(1); }
});
app.on('window-all-closed', () => {});
process.on('exit', () => { try { rmSync(root, { recursive: true, force: true }); } catch {} });
