import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { createCatalogue } from './catalogue.mjs';
import { createSwitcher } from './switcher.mjs';
import { makeRedactor } from './common.mjs';
import { capturePanelBundle } from './panel-bundle.mjs';
import { PANEL_SERVICE, PANEL_PROTOCOL, listenLoopback, inspectPanel, stopStalePanel } from './panel-lifecycle.mjs';
const policy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

async function bodyJson(request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] ?? '')) throw Object.assign(new Error('Expected an application/json request.'), { status: 415 });
  return new Promise((resolve, reject) => {
    let size = 0, chunks = [], failed = false;
    request.on('data', chunk => {
      size += chunk.length;
      if (size > 8192) { if (!failed) reject(Object.assign(new Error('Request body is too large.'), { status: 413 })); failed = true; chunks = []; }
      else if (!failed) chunks.push(chunk);
    });
    request.on('end', () => {
      if (failed) return;
      try { const value = JSON.parse(Buffer.concat(chunks).toString('utf8')); if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(); resolve(value); }
      catch { reject(Object.assign(new Error('Invalid JSON request.'), { status: 400 })); }
    });
    request.on('error', () => reject(Object.assign(new Error('Request interrupted.'), { status: 400 })));
  });
}

export function createOperatorServer({ catalogue = createCatalogue(), switcher = createSwitcher({ catalogue }), env = process.env, bundle = capturePanelBundle() } = {}) {
  const token = randomBytes(32).toString('hex'), redact = makeRedactor(env);
  const ready = Promise.resolve(bundle);
  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store'); response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY'); response.setHeader('Referrer-Policy', 'no-referrer'); response.setHeader('Content-Security-Policy', policy);
    const json = (status, value) => { response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); response.end(JSON.stringify(value)); };
    try {
      const host = `127.0.0.1:${server.address().port}`, origin = `http://${host}`;
      if (request.headers.host !== host) return json(421, { error: 'Invalid local Host header.' });
      if (request.headers.origin && request.headers.origin !== origin || request.headers['sec-fetch-site'] === 'cross-site') return json(403, { error: 'Cross-origin requests are forbidden.' });
      const url = new URL(request.url, origin), method = request.method;
      const { revision, assets } = await ready;
      if (url.pathname === '/ping' && method === 'GET') return json(200, { service: PANEL_SERVICE, protocol: PANEL_PROTOCOL, revision });
      if (assets.has(url.pathname) && method === 'GET') {
        const { bytes, type } = assets.get(url.pathname);
        const body = url.pathname === '/' ? bytes.toString('utf8').replace('__OPERATOR_TOKEN__', token) : bytes;
        response.writeHead(200, { 'Content-Type': type }); return response.end(body);
      }
      if (!url.pathname.startsWith('/api/')) return json(404, { error: 'Not found.' });
      const authorization = request.headers.authorization ?? '', expected = `Bearer ${token}`;
      if (Buffer.byteLength(authorization) !== Buffer.byteLength(expected) || !timingSafeEqual(Buffer.from(authorization), Buffer.from(expected))) return json(403, { error: 'Panel authorization failed. Reload this local page.' });
      if (method === 'GET' && url.pathname === '/api/state') {
        const saved = await switcher.current();
        const current = { providerModel: saved.providerModel, publicUrl: saved.publicUrl, modelKey: catalogue.keyFor?.(saved.providerModel, saved.endpoint) ?? null };
        return json(200, { ...switcher.state(), current });
      }
      if (method === 'GET' && url.pathname === '/api/models') return json(200, await catalogue.refresh());
      if (method !== 'POST') return json(405, { error: 'Method not allowed.' });
      const body = await bodyJson(request);
      if (url.pathname === '/api/refresh') {
        if (switcher.state().busy) return json(409, { error: 'Wait for the current update before refreshing.' });
        return json(200, await catalogue.refresh(true));
      }
      if (url.pathname === '/api/switch') {
        try { return json(202, switcher.start(body.modelKey)); }
        catch (error) { return json(switcher.state().busy ? 409 : 400, { error: redact(error.message) }); }
      }
      if (url.pathname === '/api/shutdown') {
        if (switcher.state().busy) return json(409, { error: 'An update is running. Wait for it to finish before closing.' });
        json(200, { ok: true }); setImmediate(() => server.close()); return;
      }
      return json(404, { error: 'Not found.' });
    } catch (error) { if (!response.headersSent) json(error.status ?? 500, { error: redact(error.message) }); else response.destroy(); }
  });
  server.requestTimeout = 30_000; server.headersTimeout = 10_000;
  return { server, switcher, ready };
}

function openBrowser(url) {
  const command = process.platform === 'win32' ? 'cmd.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/d', '/c', 'start', '', url] : [url];
  const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => console.log(`Open this address in your browser: ${url}`)); child.unref();
}

export async function startPanel({ port = Number(process.env.PIKINS_MODEL_UI_PORT || 8788), browser = process.env.PIKINS_MODEL_UI_NO_BROWSER !== '1', ...options } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PIKINS_MODEL_UI_PORT must be a valid port number.');
  const { server, switcher, ready } = createOperatorServer(options);
  const { revision } = await ready;
  let restarted = false;
  try {
    await listenLoopback(server, port);
  } catch (error) {
    if (error.code !== 'EADDRINUSE' || !port) throw error;
    const url = `http://127.0.0.1:${port}`;
    const existing = await inspectPanel(url, revision);
    if (existing === 'current') {
      if (browser) openBrowser(url);
      return { reused: true, url };
    }
    if (existing !== 'stale') throw new Error(`Port ${port} is already in use. Close the other service or set PIKINS_MODEL_UI_PORT to another port.`);
    await stopStalePanel(url);
    for (let attempt = 0; ; attempt++) {
      try { await listenLoopback(server, port); break; }
      catch (failure) {
        if (failure.code !== 'EADDRINUSE' || attempt >= 49) throw new Error('The outdated panel has not released its port. Close its console when idle, then relaunch.');
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
    restarted = true;
  }
  const url = `http://127.0.0.1:${server.address().port}`;
  if (browser) openBrowser(url);
  return { server, switcher, url, reused: false, restarted };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Install Node.js 24 or newer, then reopen model-selector.bat.');
    const panel = await startPanel();
    console.log(`PiKins model panel: ${panel.url}`);
    if (panel.reused) console.log('Opened the already-running panel.');
    else {
      if (panel.restarted) console.log('Safely restarted the outdated panel with the current code.');
      console.log('Leave this console open while updating. Use Close panel in the browser when finished.');
      process.once('SIGINT', async () => {
        panel.server.close();
        if (panel.switcher.state().busy) console.log('Waiting for the in-progress update and cleanup before exit…');
        await panel.switcher.wait(); panel.server.closeAllConnections();
      });
    }
  } catch (error) { console.error(makeRedactor()(error.message)); process.exitCode = 1; }
}
