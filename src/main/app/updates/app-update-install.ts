import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile, rm, access, rename } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { AppInstallMode } from '../../../shared/app/app-update.js';
import type { PreparedAppUpdate } from './app-updater.js';
import { downloadAppRelease, unpackAppRelease, type AppRelease, type StagedFile } from './app-release.js';

interface Plan {
  nonce: string; mode: AppInstallMode; version: string; parent: number;
  directory: string; payload: string; sha256: string; stage?: string;
  files: StagedFile[]; profile: string; elevate: boolean;
}
export interface PreparedInstall extends PreparedAppUpdate { work: string; plan: Plan; }
export async function prepareAppUpdate(options: { directory: string; profile: string; mode: AppInstallMode; template: string }, release: AppRelease, signal: AbortSignal, progress: (phase: 'downloading' | 'verifying', percent?: number) => void): Promise<PreparedInstall> {
  const nonce = randomUUID(), work = path.join(os.tmpdir(), `pikins-update-${nonce}`);
  await mkdir(work);
  const payload = path.join(work, release.asset.name); let stage: string | undefined;
  const cleanup = async () => { if (stage) await rm(stage, { recursive: true, force: true }); await rm(work, { recursive: true, force: true }); };
  try {
    const sha256 = await downloadAppRelease(release, payload, signal, percent => progress('downloading', percent));
    progress('verifying'); signal.throwIfAborted();
    let elevate = false, files: StagedFile[] = [];
    if (options.mode === 'portable') {
      stage = await mkdtemp(path.join(options.directory, '.pikins-update-stage-'));
      files = await unpackAppRelease(payload, stage, signal);
    } else {
      const probe = path.join(options.directory, `.pikins-update-probe-${nonce}`);
      try { await writeFile(probe, '', { flag: 'wx' }); await rm(probe); } catch { elevate = true; }
    }
    signal.throwIfAborted();
    await writeFile(path.join(work, 'update.ps1'), await readFile(options.template));
    await writeFile(path.join(work, 'launch.ps1'), await readFile(path.join(path.dirname(options.template), 'app-update-launcher.ps1')));
    const plan: Plan = { nonce, mode: options.mode, version: release.version, parent: process.pid, directory: options.directory, payload, sha256, stage, files, profile: options.profile, elevate };
    await writeFile(path.join(work, 'plan.json'), JSON.stringify(plan));
    return { version: release.version, work, plan, cleanup };
  } catch (error) { await cleanup(); throw error; }
}
export async function armAppUpdate(update: PreparedInstall): Promise<{ cancel(): Promise<void> }> {
  const ready = path.join(update.work, 'ready.json'); await rm(ready, { force: true });
  await writeFile(path.join(update.plan.profile, '.app-update-pending.json'), JSON.stringify({ nonce: update.plan.nonce, version: update.version }));
  const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const worker = spawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(update.work, 'launch.ps1'), '-Worker', path.join(update.work, 'update.ps1'), '-Plan', path.join(update.work, 'plan.json')], { cwd: update.work, windowsHide: true, stdio: 'ignore' });
  let failure: Error | undefined, exited = false;
  worker.once('error', error => { failure = error; }); worker.once('exit', () => { exited = true; });
  const cancel = async () => {
    const pendingFile = path.join(update.plan.profile, '.app-update-pending.json');
    let pending; try { pending = JSON.parse(await readFile(pendingFile, 'utf8')); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (pending?.nonce === update.plan.nonce) await rm(pendingFile, { force: true });
    try { await writeFile(path.join(update.work, 'cancel.json'), JSON.stringify({nonce:update.plan.nonce}), {flush:true}); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    worker.kill();
  };
  try {
    for (let attempt = 0; attempt < 600; attempt++) {
      if (failure) throw failure;
      if (exited && worker.exitCode !== 0) throw new Error(`The update launcher failed (exit ${worker.exitCode ?? worker.signalCode}). Windows policy may prevent independent updates; the app has not been replaced.`);
      try { await access(path.join(update.work, 'canceled.json')); throw new Error('The update worker canceled before handoff. The app has not been replaced.'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      try { const result=JSON.parse(await readFile(path.join(update.plan.profile,'.app-update-result.json'),'utf8'));if(result.nonce===update.plan.nonce&&result.ok===false)throw new Error(result.message); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      try {
        const value = JSON.parse(await readFile(ready, 'utf8'));
        if (value.nonce !== update.plan.nonce) throw new Error('Invalid update worker acknowledgment.');
        worker.unref(); return { cancel };
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      await delay(200);
    }
    throw new Error('The update worker did not become ready. The app has not been replaced.');
  } catch (error) { await cancel(); throw error; }
}
export async function acknowledgeAppUpdate(profile: string, version: string): Promise<void> {
  try {
    const pending = JSON.parse(await readFile(path.join(profile, '.app-update-pending.json'), 'utf8'));
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(pending.nonce) || pending.version !== version) return;
    const work = path.join(os.tmpdir(), `pikins-update-${pending.nonce}`);
    await access(path.join(work, 'plan.json'));
    const marker = path.join(work, 'started.json'), temporary = marker + '.tmp';
    await writeFile(temporary, JSON.stringify({ nonce: pending.nonce, version, pid: process.pid }), { flush: true });
    await rename(temporary, marker);
  } catch {  }
}
export async function previousAppUpdateError(profile: string): Promise<string | undefined> {
  try {
    const file = path.join(profile, '.app-update-result.json'), value = JSON.parse(await readFile(file, 'utf8'));
    await rm(file, { force: true });
    if (value.ok === false && typeof value.message === 'string') return value.message.slice(0, 500);
  } catch {  }
}
