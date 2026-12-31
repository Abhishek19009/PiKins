import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { acquireSmokeLock } from './smoke-lock.mjs';

const release = acquireSmokeLock(); process.once('exit', release);
const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-sketch-smoke-'));
const env = { ...process.env, PIKINS_SKETCH_SMOKE_ROOT: root }; delete env.ELECTRON_RUN_AS_NODE;
try {
  const ok = await new Promise(resolve => {
    const entry = fileURLToPath(new URL('../tests/fixtures/sketch-theme-smoke.mjs', import.meta.url));
    const child = spawn(electron, [entry], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { const text = chunk.toString(); output += text; process.stdout.write(text); });
    const terminate = () => {
      if (process.platform === 'win32' && child.pid) spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      else child.kill('SIGKILL');
    };
    const interrupted = () => { process.exitCode = 130; terminate(); };
    process.once('SIGINT', interrupted); process.once('SIGTERM', interrupted);
    const timer = setTimeout(() => { console.error('Sketch theme smoke timed out.'); terminate(); }, 60_000);
    const finish = value => { clearTimeout(timer); process.removeListener('SIGINT', interrupted); process.removeListener('SIGTERM', interrupted); resolve(value); };
    child.once('error', error => { console.error(error); finish(false); });
    child.once('close', code => finish(code === 0 && output.includes('PIKINS_SKETCH_READY')));
  });
  if (!ok) process.exitCode = 1;
} finally { release(); }
