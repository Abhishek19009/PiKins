import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mainRuntimeUrl } from '../runtime-paths.js';

export function quoteWindowsArgument(value: string): string {
  return '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
}
export function spawnOwnedProcess(command: string, args: string[], env: NodeJS.ProcessEnv, cwd = process.cwd()): ChildProcess {
  if (process.platform === 'win32') {
    const system = path.join(process.env.SystemRoot ?? process.env.SYSTEMROOT ?? 'C:\\Windows', 'System32');
    const worker = fileURLToPath(new URL('./project-task.ps1', mainRuntimeUrl)).replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
    const line = [command, ...args].map(value => !value || /[\s"]/.test(value) ? quoteWindowsArgument(value) : value).join(' ');
    return spawn(path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', worker, '-CommandLine', line, '-WorkingDirectory', cwd], { cwd, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  }
  return spawn(command, args, { cwd, env, shell: false, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
}
export async function terminateOwnedProcess(child: ChildProcess): Promise<void> {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (!child.kill('SIGKILL')) throw new Error('Windows process supervisor could not be terminated.');
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
  }
}
export async function waitOwnedGroup(child: ChildProcess, stopped: () => boolean): Promise<void> {
  if (process.platform === 'win32' || !child.pid) return;
  while (!stopped()) {
    try { process.kill(-child.pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return; throw error; }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}
