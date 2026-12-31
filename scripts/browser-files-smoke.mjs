import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { acquireSmokeLock } from './smoke-lock.mjs';

const release = acquireSmokeLock();
process.once('exit', release);
const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-browser-files-smoke-'));
const env = { ...process.env, PIKINS_BROWSER_FILES_SMOKE_ROOT: root };
delete env.ELECTRON_RUN_AS_NODE;
try {
  const ok = await new Promise(resolve => {
    const entry = fileURLToPath(new URL('../tests/fixtures/browser-files-smoke.mjs', import.meta.url));
    const child = spawn(electron, [entry], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => {
      const text = chunk.toString(); output += text; process.stdout.write(text);
    });
    const terminate = () => {
      if (process.platform === 'win32' && child.pid) spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
      else child.kill('SIGKILL');
    };
    const timer = setTimeout(() => { console.error('Local browser smoke timed out.'); terminate(); }, 60_000);
    child.once('error', error => { clearTimeout(timer); console.error(error); resolve(false); });
    child.once('close', code => { clearTimeout(timer); resolve(code === 0 && output.includes('PIKINS_BROWSER_FILES_READY')); });
  });
  if (!ok) process.exitCode = 1;
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  release();
}
