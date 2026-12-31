import { spawn, execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, createWriteStream, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../', import.meta.url));
const artifacts = path.join(root, 'artifacts');
mkdirSync(artifacts, { recursive: true });
const output = createWriteStream(path.join(artifacts, 'browser-check.log'));
const child = spawn(require('electron'), [path.join(root, 'tools/browser-check.cjs')], {
  stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true,
});
child.stdout.pipe(output, { end: false }); child.stderr.pipe(output, { end: false });
let finished = false;
function finish(code, reason) {
  if (finished) return;
  finished = true; clearTimeout(timer);
  const result = { code, reason, completedAt: new Date().toISOString() };
  writeFileSync(path.join(artifacts, 'browser-check-result.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(reason); output.end(); process.exitCode = code;
}
const timer = setTimeout(() => {
  const reason = 'FAIL: browser checks exceeded the 60-second hard limit; terminated the test process tree.';
  if (process.platform === 'win32') {
    execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { timeout: 5000 }, () => { finish(1, reason); process.exit(1); });
    setTimeout(() => { finish(1, reason); process.exit(1); }, 6000).unref();
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch {  }
    finish(1, reason); process.exit(1);
  }
}, 60_000);
child.on('error', error => finish(1, `FAIL: ${error.message}`));
child.on('close', code => finish(code === 0 ? 0 : 1, code === 0 ? 'PASS: bounded browser checks.' : `FAIL: browser process exited ${code}. See artifacts/browser-check.log.`));
console.log(`Browser checks started (PID ${child.pid}); hard limit 60 seconds.`);
