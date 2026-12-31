import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { startPanel, createOperatorServer } from '../operator/server.mjs';
import { capturePanelBundle } from '../operator/panel-bundle.mjs';
import { PANEL_SERVICE, PANEL_PROTOCOL } from '../operator/panel-lifecycle.mjs';

const catalogue = { refresh: async () => ({ models: [], warnings: [] }) };
const switcher = { state: () => ({ busy: false, job: null }), current: async () => ({ providerModel: 'test', endpoint: 'https://private.test', publicUrl: 'https://public.test/v1' }) };
async function close(server) {
  if (!server) return;
  const done = new Promise(resolve => server.close(resolve)); server.closeAllConnections(); await done;
}
async function legacy(work, { busy = false, racing = false, protocol = 1, token = true } = {}) {
  const secret = 'a'.repeat(64), calls = [];
  const server = createServer((request, response) => {
    const json = (value, status = 200) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)); };
    request.resume(); calls.push(request.url);
    if (request.url === '/ping') return json({ service: PANEL_SERVICE, protocol, revision: 'old-revision' });
    if (request.url === '/') { response.writeHead(200, { 'Content-Type': 'text/html' }); return response.end(token ? `<meta name="operator-token" content="${secret}">` : '<p>No token</p>'); }
    if (request.headers.authorization !== `Bearer ${secret}`) return json({ error: 'Unauthorized' }, 403);
    if (request.url === '/api/state') return json({ busy });
    if (request.url === '/api/shutdown') {
      if (racing) return json({ error: 'Update just started' }, 409);
      json({ ok: true }); setImmediate(() => server.close()); return;
    }
    return json({ error: 'Not found' }, 404);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try { await work({ server, port, calls }); } finally { await close(server); }
}

test('launcher replaces an idle protocol-1 panel instead of reusing its stale route table', () => legacy(async ({ port, calls }) => {
  const panel = await startPanel({ port, browser: false, catalogue, switcher });
  try {
    assert.equal(panel.reused, false); assert.equal(panel.restarted, true);
    assert.ok(calls.includes('/api/state')); assert.ok(calls.includes('/api/shutdown'));
    const ping = await (await fetch(panel.url + '/ping')).json();
    assert.equal(ping.protocol, PANEL_PROTOCOL); assert.match(ping.revision, /^[a-f0-9]{64}$/);
    const script = await fetch(panel.url + '/ui.js');
    assert.equal(script.status, 200); assert.match(script.headers.get('content-type'), /^text\/javascript/);
    assert.doesNotMatch(await script.text(), /import\s.*model-picker/);
  } finally { await close(panel.server); }
}));

test('a stale revision of the current protocol is safely restarted too', () => legacy(async ({ port }) => {
  const panel = await startPanel({ port, browser: false, catalogue, switcher });
  try { assert.equal(panel.restarted, true); } finally { await close(panel.server); }
}, { protocol: PANEL_PROTOCOL }));

for (const racing of [false, true]) test(`a busy stale panel is never interrupted (${racing ? 'shutdown race' : 'already busy'})`, () => legacy(async ({ port, calls, server }) => {
  await assert.rejects(startPanel({ port, browser: false, catalogue, switcher }), /model update.*not been interrupted/);
  assert.equal(server.listening, true);
  assert.equal(calls.includes('/api/shutdown'), racing);
}, { busy: !racing, racing }));

test('unverifiable old-panel authentication fails safely without terminating the listener', () => legacy(async ({ port, calls, server }) => {
  await assert.rejects(startPanel({ port, browser: false, catalogue, switcher }), /Could not authenticate/);
  assert.equal(server.listening, true); assert.ok(!calls.includes('/api/shutdown'));
}, { token: false }));

test('UI bytes and source revision are captured together, not reread while an old server is serving pages', async () => {
  let generation = 'one';
  const capture = () => capturePanelBundle({ list: async () => ['ui.html', 'ui.js', 'ui.css', 'server.mjs'], read: async url => Buffer.from(`generation-${generation}:${url.pathname}`) });
  const first = await capture(); generation = 'two'; const second = await capture();
  assert.notEqual(first.revision, second.revision);
  assert.match(first.assets.get('/ui.js').bytes.toString(), /generation-one/);
  assert.match(second.assets.get('/ui.js').bytes.toString(), /generation-two/);
  const { server } = createOperatorServer({ catalogue, switcher, bundle: first });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}`;
    const ping = await (await fetch(url + '/ping')).json();
    assert.equal(ping.revision, first.revision);
    assert.match(await (await fetch(url + '/ui.js')).text(), /generation-one/);
  } finally { await close(server); }
});
