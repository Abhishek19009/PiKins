import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import electron from 'electron';

const fixtures = [
  ['subagent-card-ui.cjs', 'PIKINS_SUBAGENT_UI_READY'],
  ['subagent-setup-ui.cjs', 'PIKINS_SUBAGENT_SETUP_UI_READY'],
];
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
for (const [file, marker] of fixtures) {
  if (process.argv.includes('--setup-only') && file !== 'subagent-setup-ui.cjs') continue;
  const ok = await new Promise(resolve => {
    const entry = fileURLToPath(new URL(`../tests/fixtures/${file}`, import.meta.url));
    const child = spawn(electron, [entry], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { const text = chunk.toString(); output += text; process.stdout.write(text); });
    const watchdog = setTimeout(() => {
      console.error(`${file} exceeded 55 seconds.`);
      if (process.platform === 'win32') spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }); else child.kill('SIGKILL');
    }, 55000);
    child.once('error', error => { clearTimeout(watchdog); console.error(error); resolve(false); });
    child.once('close', code => { clearTimeout(watchdog); resolve(code === 0 && output.includes(marker)); });
  });
  if (!ok) { process.exitCode = 1; break; }
}
