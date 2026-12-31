import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url), env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(require('electron'), [fileURLToPath(new URL('./operator-ui-smoke.cjs', import.meta.url))], { env, stdio: 'inherit', windowsHide: true });
const timer = setTimeout(() => { child.kill(); console.error('Operator UI smoke timed out.'); process.exitCode = 1; }, 45_000);
child.on('error', error => { clearTimeout(timer); console.error(error.message); process.exitCode = 1; });
child.on('exit', code => { clearTimeout(timer); process.exitCode = code ?? 1; });
