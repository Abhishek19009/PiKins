import type { ChildProcess } from 'node:child_process';
import { spawnOwnedProcess, terminateOwnedProcess, waitOwnedGroup } from './owned-process.js';
import { canonicalDataRoot, assertDataDirectory, type DataRoot } from '../app/app-data-path.js';
import { existsSync, mkdirSync, lstatSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { MARIMO_VERSION } from '../../shared/integrations/marimo/marimo.js';
import { DOCUMENT_PACKAGES } from '../../shared/documents/documents.js';

export function pythonAssetPath(file:string):string {return file.replace(/([\\/])app\.asar([\\/])/,'$1app.asar.unpacked$2');}
export interface PythonResult { code: number; output: string; }
export interface PythonOptions { cwd?: string; signal?: AbortSignal; timeoutMs?: number; onOutput?: (text: string) => void; }
export interface PythonTask { child: ChildProcess; done: Promise<PythonResult>; readonly terminationError?: Error; stop(): Promise<void>; }
const essentials = /^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|LANG|LC_ALL)$/i;
export function pythonEnvironment(source: NodeJS.ProcessEnv, directory: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) if (essentials.test(key)) env[key] = value;
  const bin = path.join(directory, process.platform === 'win32' ? 'Scripts' : 'bin');
  env.PATH = bin + path.delimiter + (env.PATH ?? env.Path ?? ''); delete env.Path;
  return { ...env, VIRTUAL_ENV: directory, PYTHONNOUSERSITE: '1', PYTHONUTF8: '1', PYTHONUNBUFFERED: '1', PIP_REQUIRE_VIRTUALENV: 'true', PIP_CONFIG_FILE: process.platform === 'win32' ? 'NUL' : '/dev/null', MARIMO_SKIP_UPDATE_CHECK: '1' };
}
export async function stopPythonTree(child: ChildProcess): Promise<void> { await terminateOwnedProcess(child); }
export function startPythonProcess(command: string, args: string[], env: NodeJS.ProcessEnv, options: PythonOptions = {}): PythonTask {
  options.signal?.throwIfAborted();
  const child = spawnOwnedProcess(command, args, env, options.cwd);
  let output = '', failure: Error | undefined, terminationError: Error | undefined, stopping: Promise<void> | undefined, stopRequested = false;
  const closed = new Promise<number | null>(resolve => {
    child.once('error', error => { failure ??= error; }); child.once('close', resolve);
  });
  let failTermination!: (error: Error) => void;
  const terminationFailed = new Promise<never>((_resolve, reject) => { failTermination = reject; });
  void terminationFailed.catch(() => {});
  const stop = (): Promise<void> => {
    stopRequested = true; failure ??= new Error('Python operation cancelled.');
    if (stopping) return stopping;
    const pending = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined, expired = false;
      try {
        await stopPythonTree(child);
        await Promise.race([(async () => { await closed; await waitOwnedGroup(child, () => expired); })(), new Promise<never>((_resolve, reject) => { timer = setTimeout(() => { expired = true; reject(new Error('Process tree did not close after termination.')); }, 10000); })]);
        terminationError = undefined;
      } catch (error) {
        terminationError = new Error(`Python process termination could not be verified. Quit is blocked; retry shutdown. ${error instanceof Error ? error.message : String(error)}`);
        failTermination(terminationError); throw terminationError;
      } finally { expired = true; clearTimeout(timer); }
    })();
    stopping = pending; void pending.catch(() => { if (stopping === pending) stopping = undefined; }); return pending;
  };
  const cancel = () => { void stop().catch(() => {}); };
  const timer = options.timeoutMs ? setTimeout(() => { failure ??= new Error('Python operation timed out.'); cancel(); }, options.timeoutMs) : undefined;
  for (const stream of [child.stdout, child.stderr]) {
    stream?.setEncoding('utf8'); stream?.on('data', (text: string) => {
      output = (output + text).slice(-50000);
      try { options.onOutput?.(text); } catch (error) { failure ??= error instanceof Error ? error : new Error(String(error)); cancel(); }
    });
  }
  options.signal?.addEventListener('abort', cancel, { once: true }); if (options.signal?.aborted) cancel();
  const done = (async (): Promise<PythonResult> => {
    try {
      const code = await Promise.race([closed, terminationFailed]);
      await Promise.race([waitOwnedGroup(child, () => stopRequested), terminationFailed]);
      if (stopping) await stopping;
      if (failure) throw failure;
      return { code: code ?? -1, output };
    } finally { clearTimeout(timer); options.signal?.removeEventListener('abort', cancel); }
  })();
  return { child, done, get terminationError() { return terminationError; }, stop };
}
export class PythonRuntime {
  readonly directory: string;
  readonly executable: string;
  readonly configDirectory: string;
  private tasks = new Set<PythonTask>();
  private installing = false;
  private closed = false;
  private readonly dataRoot: string;
  constructor(dataRoot: DataRoot) {
    const root = canonicalDataRoot(dataRoot); this.dataRoot = root;
    this.directory = path.join(root, 'python', 'venv');
    this.configDirectory = path.join(root, 'python', 'marimo-config');
    this.executable = path.join(this.directory, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  }
  environment(): NodeJS.ProcessEnv { return { ...pythonEnvironment(process.env, this.directory), PIP_CONSTRAINT: path.join(path.dirname(this.directory), 'constraints.txt') }; }
  start(args: string[], options: PythonOptions = {}): PythonTask {
    assertDataDirectory(this.dataRoot, path.dirname(this.executable));
    if (!existsSync(this.executable)) throw new Error('Shared Python environment is not ready. Set up a document skill or Install/Repair Marimo in Apps & Skills.');
    return this.launch(this.executable, ['-B', '-X', 'utf8', ...args], options);
  }
  private launch(command: string, args: string[], options: PythonOptions): PythonTask {
    if (this.closed) throw new Error('The Python runtime is closing.');
    const blocked = [...this.tasks].find(task => task.terminationError); if (blocked) throw blocked.terminationError;
    const task = startPythonProcess(command, args, this.environment(), options); this.tasks.add(task);
    void task.done.finally(() => { if (!task.terminationError) this.tasks.delete(task); }).catch(() => {}); return task;
  }
  run(args: string[], options: PythonOptions = {}): Promise<PythonResult> { return this.start(args, { timeoutMs: 120000, ...options }).done; }
  async hasMarimo(): Promise<boolean> {
    if (!existsSync(this.executable)) return false;
    try { const result = await this.run(['-I', '-c', 'from importlib.metadata import version; print(version("marimo"))'], { timeoutMs: 15000 }); return result.code === 0 && result.output.trim() === MARIMO_VERSION; } catch { return false; }
  }
  get busy(): boolean { return this.installing || this.tasks.size > 0; }
  private async ensureEnvironment(signal: AbortSignal, progress: (text: string) => void): Promise<void> {
      const parent = path.dirname(this.directory); assertDataDirectory(this.dataRoot, this.directory); mkdirSync(parent, { recursive: true, mode: 0o700 });
      for (const file of [parent, this.directory]) if (existsSync(file) && lstatSync(file).isSymbolicLink()) throw new Error('Python environment cannot be a symbolic link.');
      if (!existsSync(this.executable)) {
        progress('Finding compatible installed Python…');
        const candidates: Array<[string, string[]]> = process.platform === 'win32' ? [['py', ['-3.13']], ['py', ['-3']], ['python', []], ['python3', []]] : [['python3.13', []], ['python3', []], ['python', []]];
        let interpreter: string | undefined;
        for (const [command, args] of candidates) {
          signal.throwIfAborted();
          try {
            const probe = await this.launch(command, [...args, '-X', 'utf8', '-I', '-c', 'import sys; assert sys.version_info >= (3,10); print(sys.executable)'], { signal, timeoutMs: 10000 }).done;
            if (probe.code === 0 && existsSync(probe.output.trim())) { interpreter = realpathSync(probe.output.trim()); break; }
          } catch { signal.throwIfAborted(); }
        }
        if (!interpreter) throw new Error('Python 3.10+ is required. Install Python from python.org, then retry setup.');
        progress('Creating the shared PiKins Python environment…');
        const result = await this.launch(interpreter, ['-X', 'utf8', '-I', '-m', 'venv', this.directory], { signal, timeoutMs: 120000, onOutput: progress }).done;
        if (result.code !== 0) throw new Error(`Could not create Python environment: ${result.output}`);
      }
      mkdirSync(this.configDirectory, { recursive: true, mode: 0o700 });
      writeFileSync(path.join(parent, 'constraints.txt'), `marimo==${MARIMO_VERSION}\n`, { mode: 0o600 });
  }
  private async setup(packages: readonly string[], signal: AbortSignal, progress: (text: string) => void): Promise<void> {
    signal.throwIfAborted(); if (this.installing) throw new Error('Shared Python package setup is already running. Wait for it to finish.'); this.installing = true;
    try {
      await this.ensureEnvironment(signal,progress);
      progress(`Installing ${packages.join(', ')} into the shared environment…`);
      const result = await this.run(['-I','-m','pip','--isolated','install','--no-compile','--disable-pip-version-check','--constraint',path.join(path.dirname(this.directory),'constraints.txt'),...packages],{signal,timeoutMs:15*60000,onOutput:progress});
      if (result.code !== 0) throw new Error(`Python package installation failed: ${result.output}`);
    } finally { this.installing = false; }
  }
  async installMarimo(signal: AbortSignal, progress: (text: string) => void): Promise<void> {
    await this.setup([`marimo[recommended]==${MARIMO_VERSION}`],signal,progress);
    if (!await this.hasMarimo()) throw new Error('Marimo version verification failed. Click Repair to retry.');
  }
  async hasDocuments(signal?: AbortSignal): Promise<boolean> {
    if (!existsSync(this.executable)) return false;
    try { const result = await this.run(['-I','-c','from importlib.metadata import version; from pip._vendor.packaging.requirements import Requirement; specs = '+JSON.stringify(DOCUMENT_PACKAGES)+'; assert all(Requirement(s).specifier.contains(version(Requirement(s).name)) for s in specs); import pypdf, pypdfium2, docx, pptx, openpyxl, reportlab, defusedxml'],{timeoutMs:30000,signal}); return result.code === 0; } catch { signal?.throwIfAborted(); return false; }
  }
  async installDocuments(signal: AbortSignal, progress: (text: string) => void): Promise<void> {
    await this.setup(DOCUMENT_PACKAGES,signal,progress);
    if (!await this.hasDocuments(signal)) throw new Error('Document package verification failed. Retry document setup.');
  }
  async installPackages(packages: readonly string[], signal: AbortSignal, progress: (text: string) => void = () => {}): Promise<void> { await this.setup(packages,signal,progress); }
  async dispose(): Promise<void> {
    this.closed = true;
    const tasks = [...this.tasks], results = await Promise.allSettled(tasks.map(async task => { await task.stop(); this.tasks.delete(task); }));
    const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failures.length) throw new AggregateError(failures.map(result => result.reason), 'Python process termination could not be verified. Retry Quit.');
    await Promise.allSettled(tasks.map(task => task.done));
  }
}
