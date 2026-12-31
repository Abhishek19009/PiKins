import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

const executable = path.resolve(process.argv[2] ?? 'release/win-unpacked/PiKins.exe');
const runs = Number(process.argv[3] ?? 3), output = process.argv[4];
if (!Number.isInteger(runs) || runs < 1 || runs > 10) throw new Error('Use 1–10 launches.');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}
async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') {
    await new Promise((resolve, reject) => {
      const killer = spawn(`${process.env.SystemRoot || 'C:\\Windows'}/System32/taskkill.exe`, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      killer.once('error', reject); killer.once('close', resolve);
    });
  } else child.kill();
}
async function launch() {
  const port = await freePort(), start = performance.now();
  const child = spawn(executable, [`--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1'], {
    env: { ...process.env, PIKINS_SMOKE: '1', PIKINS_LIVE_SMOKE: '0', PIKINS_COMPOSIO_SMOKE: '0', PIKINS_UI_SMOKE: '0', PIKINS_DOCFOO_SMOKE: '0', PIKINS_FEATURE_SMOKE: '0', PIKINS_MARIMO_SMOKE: '0' },
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let failure, socket, log = '';
  child.once('error', error => { failure = error; });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => { log = (log + bytes.toString()).slice(-3000); });
  try {
    while (performance.now() - start < 30000) {
      if (failure) throw failure;
      if (child.exitCode !== null) throw new Error(`App exited before its UI was usable (${child.exitCode}).\n${log}`);
      if (!socket) {
        let pages;
        try { pages = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(500) })).json(); } catch { await pause(20); continue; }
        const page = pages.find(page => page.type === 'page' && /\/renderer\/index\.html$/.test(page.url));
        if (!page) { await pause(20); continue; }
        socket = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
      }
      const reply = new Promise((resolve, reject) => {
        const timer = setTimeout(() => { socket.removeEventListener('message', receive); reject(new Error('Renderer readiness probe timed out.')); }, 5000);
        const receive = event => {
          const message = JSON.parse(event.data);
          if (message.id === 1) { clearTimeout(timer); socket.removeEventListener('message', receive); resolve(message); }
        };
        socket.addEventListener('message', receive);
      });
      socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: {
        expression: "(async()=>{if(!window.pikins||document.querySelectorAll('.bot-row').length<2||!document.getElementById('bot-title')?.textContent)return false;await window.pikins.action('window:state');return true})()",
        awaitPromise: true, returnByValue: true,
      } }));
      const result = await reply;
      if (result.result?.result?.value === true) return Math.round(performance.now() - start);
      await pause(20);
    }
    throw new Error(`Startup exceeded 30 seconds.\n${log}`);
  } finally { socket?.close(); await stop(child); }
}
const samples = [];
for (let i = 0; i < runs; i++) {
  samples.push(await launch());
  console.log(`Launch ${i + 1}: ${samples.at(-1)} ms to populated UI + responsive IPC`);
  await pause(500);
}
const sorted = [...samples].sort((a, b) => a - b);
const report = { executable, samplesMs: samples, medianMs: sorted[Math.floor(sorted.length / 2)], method: 'Fresh smoke profiles, existing filesystem cache, loopback DevTools probe; not a cold-start benchmark.' };
console.log(JSON.stringify(report, null, 2));
if (output) { mkdirSync(path.dirname(output), { recursive: true }); writeFileSync(output, JSON.stringify(report, null, 2) + '\n'); }
