import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mainRuntimeUrl } from '../runtime-paths.js';
import { createRequire } from 'node:module';
import { getShellConfig } from '@earendil-works/pi-coding-agent';
import { quoteWindowsArgument, waitOwnedGroup } from '../runtime/owned-process.js';
export { quoteWindowsArgument } from '../runtime/owned-process.js';

interface CommandOptions { cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal; timeoutMs?: number; onStdout?:(chunk:string)=>void; }
const stopped = () => new Error('Project task stopped. Completed external actions are not undone. Do not automatically retry.');
const systemDirectory = () => path.join(process.env.SystemRoot ?? process.env.SYSTEMROOT ?? 'C:\\Windows', 'System32');

export class ProjectTasks {
  private tasks = new Map<AbortController, Promise<string>>();
  private closed = false;
  private terminationFailure?: Error;
  private failedChildren = new Set<ChildProcess>();
  onError: (error: Error) => void = error => console.error('Project tasks:', error);
  get busy(): boolean { return this.tasks.size > 0 || !!this.terminationFailure; }
  run(command: string, args: string[], options: CommandOptions): Promise<string> {
    return this.start(command, args, options);
  }
  runSearch(args:string[],options:CommandOptions):Promise<string> {
    try {
      const binary=process.platform==='win32'?'rg.exe':'rg';
      const command=createRequire(import.meta.url).resolve(`@vscode/ripgrep-${process.platform}-${process.arch}/bin/${binary}`).replace(/([\\/])app\.asar([\\/])/,'$1app.asar.unpacked$2');
      return this.start(command,args,options,false,true);
    }catch{return Promise.reject(new Error('The bundled search engine is unavailable. Repair or reinstall PiKins; no binary was downloaded.'));}
  }
  runShell(command: string, options: CommandOptions): Promise<string> {
    if (options.signal?.aborted) return Promise.reject(stopped());
    if (!command.trim() || command.includes('\0') || command.length > 20000) return Promise.reject(new Error('Invalid shell command.'));
    const config = getShellConfig();
    if (config.commandTransport === 'stdin' || (process.platform === 'win32' && /[\\/]Windows[\\/](?:System32|Sysnative)[\\/]bash\.exe$/i.test(config.shell))) {
      return Promise.reject(new Error('Install Git Bash for supervised shell commands; the legacy WSL launcher is not supported.'));
    }
    return this.start(config.shell, [...config.args, command], options, true);
  }
  private start(command: string, args: string[], options: CommandOptions, shellCommand = false, binaryCommand = false): Promise<string> {
    if (this.closed) return Promise.reject(new Error('The app is closing.'));
    if (this.terminationFailure) return Promise.reject(this.terminationFailure);
    const controller = new AbortController(), abort = () => controller.abort();
    if (options.signal?.aborted) abort(); else options.signal?.addEventListener('abort', abort, { once: true });
    const pending = this.execute(command, args, { ...options, signal: controller.signal }, shellCommand, binaryCommand).finally(() => {
      options.signal?.removeEventListener('abort', abort); this.tasks.delete(controller);
    });
    this.tasks.set(controller, pending); return pending;
  }
  async shutdown(): Promise<void> {
    const retry = [...this.failedChildren]; this.closed = true;
    for (const controller of this.tasks.keys()) controller.abort();
    await Promise.allSettled([...this.tasks.values()]);
    for (const child of retry) {
      let watchdog: ReturnType<typeof setTimeout> | undefined, expired = false;
      try {
        await this.terminate(child);
        const closed = child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise<void>(resolve => child.once('close', () => resolve()));
        await Promise.race([(async () => { await closed; await waitOwnedGroup(child, () => expired); })(), new Promise<never>((_resolve, reject) => { watchdog = setTimeout(() => { expired = true; reject(new Error('Project process still has not closed.')); }, 10000); })]);
        this.failedChildren.delete(child);
      } finally { expired = true; clearTimeout(watchdog); }
    }
    if (!this.failedChildren.size) this.terminationFailure = undefined;
    if (this.terminationFailure) throw this.terminationFailure;
  }
  private async execute(command: string, args: string[], options: CommandOptions, shellCommand: boolean, binaryCommand: boolean): Promise<string> {
    if (options.signal?.aborted) throw stopped();
    let executable = command, parameters = args;
    if (process.platform === 'win32') {
      let line: string;
      if (shellCommand || binaryCommand) line = [command, ...args].map(quoteWindowsArgument).join(' ');
      else {
        if (!/^(?:npm|pnpm|yarn)\.cmd$|^git$/.test(command) || args.some(arg => !/^[\w:-]+$/.test(arg))) throw new Error('Invalid project command.');
        const shell = path.join(systemDirectory(), 'cmd.exe');
        line = `"${shell}" /d /s /c "${[command, ...args].join(' ')}"`;
      }
      const worker = fileURLToPath(new URL('./project-task.ps1', mainRuntimeUrl)).replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
      executable = path.join(systemDirectory(), 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      parameters = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', worker, '-CommandLine', line, '-WorkingDirectory', options.cwd];
    }
    const child = spawn(executable, parameters, { cwd: options.cwd, env: options.env, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '', failure: Error | undefined, termination: Promise<void> | undefined;
    const closed = new Promise<number | null>(resolve => {
      child.once('error', error => { failure ??= error; });
      child.once('close', resolve);
    });
    let failTermination!: (error: Error) => void;
    const terminationFailed = new Promise<never>((_resolve, reject) => { failTermination = reject; });
    void terminationFailed.catch(() => {});
    const terminate = () => {
      termination ??= this.terminate(child).then(async () => {
        let watchdog: ReturnType<typeof setTimeout> | undefined;
        try { await Promise.race([closed, new Promise<never>((_resolve, reject) => { watchdog = setTimeout(() => reject(new Error('Project process did not close after termination.')), 10_000); })]); }
        finally { clearTimeout(watchdog); }
      }).catch(error => {
        this.failedChildren.add(child);
        this.terminationFailure = failure = new Error(`Project process termination could not be verified; further project commands are blocked. ${error instanceof Error ? error.message : String(error)}`);
        failTermination(this.terminationFailure);
        try { this.onError(this.terminationFailure); } catch {  }
      });
    };
    const abort = () => { failure ??= stopped(); terminate(); };
    const timer = setTimeout(() => { failure ??= new Error('Command timed out. Completed external actions are not undone.'); terminate(); }, options.timeoutMs ?? 120_000);
    for (const stream of [child.stdout, child.stderr]) {
      stream?.setEncoding('utf8'); stream?.on('data', (chunk: string) => {
        if(stream===child.stdout&&options.onStdout){if(!failure)try{options.onStdout(chunk);}catch(error){failure=error instanceof Error?error:new Error(String(error));terminate();}}
        else output = (output + chunk).slice(-40000);
      });
    }
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted) abort();
    try {
      const code = await Promise.race([closed, terminationFailed]);
      if (process.platform !== 'win32' && child.pid) while (!termination) {
        try { process.kill(-child.pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') break; throw error; }
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      if (termination) await termination;
      if (failure) throw failure;
      return `Exit ${code}:\n${output}`;
    } finally { clearTimeout(timer); options.signal?.removeEventListener('abort', abort); }
  }
  private async terminate(child: ChildProcess): Promise<void> {
    if (!child.pid) return;
    if (process.platform === 'win32') {
      if (child.exitCode !== null || child.signalCode !== null) return;
      if (!child.kill('SIGKILL')) throw new Error('Windows supervisor could not be terminated.');
    } else {
      try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
    }
  }
}
