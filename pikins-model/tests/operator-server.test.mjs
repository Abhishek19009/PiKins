import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest, createServer } from 'node:http';
import { createOperatorServer, startPanel } from '../operator/server.mjs';
import { PANEL_PROTOCOL } from '../operator/panel-lifecycle.mjs';

async function fixture(work) {
  let busy = false, job = null;
  const catalogue = { refresh: async () => ({ models: [{ key: 'fixture/model', name: '<script>not executable</script>' }], warnings: [], checkedAt: 1 }), keyFor: () => 'fixture/model' };
  const switcher = {
    state: () => ({ busy, job }), current: async () => ({ providerModel: 'model', endpoint: 'https://private-upstream.test', publicUrl: 'https://public.test/v1' }),
    start(key) { if (busy) throw new Error('Already running'); busy = true; job = { id: 'job', modelKey: key, status: 'running' }; return job; }, wait: async () => {},
  };
  const { server } = createOperatorServer({ catalogue, switcher, env: { OPENCODE_API_KEY: 'private-server-key' } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const page = await fetch(url), html = await page.text();
  const token = html.match(/name="operator-token" content="([a-f0-9]+)"/)[1];
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  try { await work({ url, headers, server, catalogue, switcher, token, html, setBusy: value => { busy = value; } }); }
  finally { await new Promise(resolve => server.close(resolve)); server.closeAllConnections(); }
}

test('panel binds only loopback, has restrictive CSP and serves no arbitrary project paths', () => fixture(async ({ url, server, html }) => {
  assert.equal(server.address().address, '127.0.0.1'); assert.ok(!html.includes('private-server-key'));
  const page = await fetch(url); assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/); assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  const ping = await (await fetch(url + '/ping')).json();
  assert.equal(ping.protocol, PANEL_PROTOCOL); assert.match(ping.revision, /^[a-f0-9]{64}$/);
  for (const file of ['/ui.js', '/ui.css', '/icon.svg']) assert.equal((await fetch(url + file)).status, 200);
  const script = await fetch(url + '/ui.js');
  assert.match(script.headers.get('content-type'), /^text\/javascript/);
  const code = await script.text();
  assert.match(code, /class ModelPicker/); assert.doesNotMatch(code, /import\s.*model-picker/);
  for (const file of ['/wrangler.toml', '/.env', '/operator/server.mjs', '/api/../../wrangler.toml']) assert.equal((await fetch(url + file)).status, 404);
}));

test('API requires page token and rejects cross-site Origin, fetch metadata, and DNS-rebound Host', () => fixture(async ({ url, headers }) => {
  assert.equal((await fetch(url + '/api/models')).status, 403);
  assert.equal((await fetch(url + '/api/models', { headers: { ...headers, Origin: 'https://attacker.test' } })).status, 403);
  assert.equal((await fetch(url + '/api/models', { headers: { ...headers, 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await fetch(url + '/ui.js', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  const status = await new Promise(resolve => {
    const req = httpRequest(url + '/api/models', { headers: { ...headers, Host: 'attacker.test' } }, response => { response.resume(); resolve(response.statusCode); }); req.end();
  });
  assert.equal(status, 421);
  assert.equal((await fetch(url + '/api/models', { headers })).status, 200);
}));

test('operator routes return public-safe state, validate JSON, and guard concurrent updates/closing', () => fixture(async ({ url, headers, setBusy }) => {
  const state = await (await fetch(url + '/api/state', { headers })).json();
  assert.equal(state.current.modelKey, 'fixture/model'); assert.ok(!JSON.stringify(state).includes('private-upstream'));
  const post = (route, body, extra = {}) => fetch(url + route, { method: 'POST', headers: { ...headers, ...extra }, body });
  assert.equal((await post('/api/refresh', '{')).status, 400);
  assert.equal((await post('/api/refresh', '{}', { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post('/api/refresh', 'x'.repeat(9000))).status, 413);
  const launched = await post('/api/switch', JSON.stringify({ modelKey: 'fixture/model' }));
  assert.equal(launched.status, 202);
  assert.equal((await post('/api/switch', JSON.stringify({ modelKey: 'fixture/model' }))).status, 409);
  assert.equal((await post('/api/shutdown', '{}')).status, 409);
  assert.equal((await post('/api/refresh', '{}')).status, 409);
  setBusy(false);
  assert.equal((await post('/api/refresh', '{}')).status, 200);
}));

test('server redacts unexpected errors rather than exposing credentials', () => fixture(async ({ url, headers, catalogue }) => {
  catalogue.refresh = async () => { throw new Error('Network rejected private-server-key'); };
  const response = await fetch(url + '/api/models', { headers });
  assert.equal(response.status, 500); const text = await response.text();
  assert.match(text, /Network rejected/); assert.ok(!text.includes('private-server-key'));
}));

test('relaunching reuses the existing panel but never opens an unrelated service', () => fixture(async ({ url, catalogue, switcher }) => {
  const port = Number(new URL(url).port);
  const panel = await startPanel({ port, browser: false, catalogue, switcher });
  assert.equal(panel.reused, true); assert.equal(panel.url, url);
  const other = createServer((_req, res) => { res.end('{}'); });
  await new Promise(resolve => other.listen(0, '127.0.0.1', resolve));
  try { await assert.rejects(startPanel({ port: other.address().port, browser: false, catalogue, switcher }), /already in use/); }
  finally { await new Promise(resolve => other.close(resolve)); }
}));
