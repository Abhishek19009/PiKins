import { createServer } from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mainRuntimeUrl } from '../../runtime-paths.js';
import { PythonRuntime, pythonAssetPath, type PythonTask, type PythonResult } from '../../runtime/python-runtime.js';
import { MARIMO_VERSION, type NotebookDiagnostic, type NotebookValidation } from '../../../shared/integrations/marimo/marimo.js';
import { redactSecrets } from '../../security/redact.js';
const helper = pythonAssetPath(fileURLToPath(new URL('./python/marimo-launch.py', mainRuntimeUrl)));
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
export function notebookValidation(diagnostics: NotebookDiagnostic[] = []): NotebookValidation {
  const errorCount = diagnostics.filter(item => item.severity === 'error').length, warningCount = diagnostics.length - errorCount;
  const formattingOnly = warningCount > 0 && diagnostics.every(item => item.category === 'formatting');
  const summary = errorCount ? 'Static validation failed.' : warningCount
    ? `Static validation passed with ${warningCount} non-blocking ${formattingOnly ? 'formatting ' : ''}warning(s). ${formattingOnly ? 'Do not rewrite for cosmetic warnings unless the user requests formatting.' : 'Review runtime/compatibility warnings.'}`
    : 'Static validation passed.';
  return { passed: errorCount === 0, executed: false, errorCount, warningCount, diagnostics, summary: summary + ' Cells were not executed; runtime is unverified.' };
}
export function parseLintResult(result: PythonResult): NotebookValidation {
  const failure = (message: string) => notebookValidation([{ severity: 'error', category: 'validation', message: redactSecrets(message).slice(-12000) }]);
  let data: { issues?: unknown; summary?: { errored?: unknown; total_files?: unknown } };
  try { data = JSON.parse(result.output); } catch { return failure(result.code !== 0 ? result.output || 'Marimo static lint failed.' : 'Marimo returned unreadable static lint results; validation is unconfirmed.'); }
  if (!data || !Array.isArray(data.issues) || typeof data.summary?.errored !== 'boolean' || data.summary.total_files !== 1) return failure('Marimo returned unexpected static lint results; validation is unconfirmed.');
  const diagnostics: NotebookDiagnostic[] = [];
  for (const raw of data.issues) {
    if (!raw || typeof raw !== 'object') return failure('Marimo returned an invalid lint diagnostic.');
    const issue = raw as Record<string, unknown>;
    if (issue.type === 'error' && typeof issue.error === 'string') { diagnostics.push({ severity: 'error', category: 'validation', message: redactSecrets(issue.error) }); continue; }
    if (issue.type !== 'diagnostic' || typeof issue.message !== 'string' || typeof issue.severity !== 'string' || !['breaking', 'formatting', 'runtime', 'wasm'].includes(issue.severity)) return failure('Marimo returned an invalid lint diagnostic.');
    const diagnostic: NotebookDiagnostic = { severity: issue.severity === 'breaking' ? 'error' : 'warning', category: issue.severity as NotebookDiagnostic['category'], message: redactSecrets(issue.message) };
    if (typeof issue.code === 'string') diagnostic.code = issue.code;
    if (typeof issue.name === 'string') diagnostic.rule = issue.name;
    if (Number.isInteger(issue.line)) diagnostic.line = issue.line as number;
    if (Number.isInteger(issue.column)) diagnostic.column = issue.column as number;
    diagnostics.push(diagnostic);
  }
  if ((result.code !== 0 || data.summary.errored) && !diagnostics.some(item => item.severity === 'error')) diagnostics.push({ severity: 'error', category: 'validation', message: 'Marimo static lint failed; inspect its diagnostics before saving.' });
  return notebookValidation(diagnostics);
}
export class NotebookValidationError extends Error {
  constructor(readonly validation: NotebookValidation) { super(validation.summary + '\n' + validation.diagnostics.map(item => `${item.code ?? item.category}: ${item.message}`).join('\n')); }
}
export interface MarimoServer { origin: string; editorUrl: string; execute(code: string, signal?: AbortSignal): Promise<string>; stop(): Promise<void>; }
export function parseExecutionEvents(source: string): string {
  let result = '', done = false;
  for (const block of source.replace(/\r\n/g, '\n').split('\n\n')) {
    const lines = block.split('\n'), event = lines.find(line => line.startsWith('event:'))?.slice(6).trim();
    const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n'); if (!data) continue;
    const payload = JSON.parse(data) as { data?: string; success?: boolean; output?: { data?: string } };
    if (event === 'stdout' || event === 'stderr') result += payload.data ?? '';
    if (event === 'done') { done = true; result += payload.output?.data ?? ''; if (!payload.success) throw new Error(result.slice(-40000) || 'Notebook execution failed.'); }
  }
  if (!done) throw new Error('Notebook execution outcome is unknown: response ended before completion. Inspect the notebook; do not automatically retry.');
  return result.slice(-40000) || 'Execution completed.';
}
export async function boundedResponse(response: Response, max = 2 * 1024 * 1024): Promise<string> {
  if (!response.body) throw new Error('Empty Marimo response.');
  const reader = response.body.getReader(), decoder = new TextDecoder(); let bytes = 0, text = '';
  try { for (;;) { const next = await reader.read(); if (next.done) break; bytes += next.value.length; if (bytes > max) throw new Error('Marimo response exceeded the limit; execution outcome may be unknown.'); text += decoder.decode(next.value, { stream: true }); } return text + decoder.decode(); }
  finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
export class MarimoRuntime {
  constructor(private python: PythonRuntime) {}
  async validate(file: string, signal?: AbortSignal): Promise<void> {
    const result = await this.python.run(['-I', helper, 'validate', file], { signal, timeoutMs: 30000 });
    if (result.code !== 0) throw new Error(result.output.slice(-4000));
  }
  async check(file: string, signal?: AbortSignal): Promise<NotebookValidation> {
    try { await this.validate(file, signal); } catch (error) {
      signal?.throwIfAborted();
      return notebookValidation([{ severity: 'error', category: 'validation', message: redactSecrets(error instanceof Error ? error.message : String(error)).slice(-12000) }]);
    }
    const result = await this.python.run(['-I', helper, 'check', this.python.configDirectory, '--format', 'json', file], { signal, timeoutMs: 30000 });
    return parseLintResult(result);
  }
  async start(file: string, cwd: string, onExit: (error?: string) => void, signal?: AbortSignal): Promise<MarimoServer> {
    await this.validate(file, signal); signal?.throwIfAborted();
    const port = await new Promise<number>((resolve, reject) => {
      const probe = createServer(); probe.once('error', reject); probe.listen(0, '127.0.0.1', () => { const address = probe.address(); probe.close(error => error ? reject(error) : resolve(typeof address === 'object' && address ? address.port : 0)); });
    });
    const origin = `http://127.0.0.1:${port}`, token = randomBytes(32).toString('base64url');
    const controller = new AbortController(), tokenDirectory = path.join(path.dirname(this.python.directory), 'launch'); mkdirSync(tokenDirectory, { recursive: true, mode: 0o700 });
    const tokenFile = path.join(tokenDirectory, `${randomUUID()}.token`); writeFileSync(tokenFile, token, { mode: 0o600, flag: 'wx' });
    let task: PythonTask | undefined, stopping = false, exited = false, startupError = '', stopPromise: Promise<void> | undefined;
    const scrub = (value: string) => value.split(token).join('[private token]');
    const stop = (): Promise<void> => {
      if (stopPromise) return stopPromise;
      const pending = (async () => { stopping = true; controller.abort(); signal?.removeEventListener('abort', cancel); await task?.stop(); rmSync(tokenFile, { force: true }); })();
      stopPromise = pending; void pending.catch(() => { if (stopPromise === pending) stopPromise = undefined; }); return pending;
    };
    const cancel = () => { void stop().catch(() => {}); }; signal?.addEventListener('abort', cancel, { once: true });
    try {
      task = this.python.start(['-I', helper, 'edit', this.python.configDirectory, file, '--headless', '--host', '127.0.0.1', '--port', String(port), '--token', '--token-password-file', tokenFile, '--no-sandbox', '--skip-update-check'], { cwd });
      void task.done.then(result => { exited = true; startupError = scrub(result.output); if (!stopping) { controller.abort(); onExit(startupError.slice(-4000) || 'The notebook server stopped. Reopen the notebook.'); } }).catch(error => { exited = true; startupError = scrub(String(error)); if (!stopping) { controller.abort(); onExit(startupError); } });
      const headers = { Authorization: `Bearer ${token}` }, deadline = Date.now() + 60000;
      let ready = false;
      while (Date.now() < deadline) {
        signal?.throwIfAborted(); if (controller.signal.aborted || exited) throw new Error(startupError || 'Notebook launch cancelled.');
        try {
          const response = await fetch(origin + '/api/status', { headers, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(1500)]), redirect: 'error' });
          if (response.ok) { const data = JSON.parse(await boundedResponse(response, 32000)) as { version?: string; mode?: string }; if (data.version === MARIMO_VERSION && data.mode === 'edit') { ready = true; break; } }
        } catch {  }
        await wait(180);
      }
      if (!ready) throw new Error('Marimo did not become ready within 60 seconds. Use Repair or retry opening.');
      rmSync(tokenFile, { force: true });
      const server: MarimoServer = {
        origin, editorUrl: origin + '/?access_token=' + encodeURIComponent(token), stop,
        execute: async (code, executionSignal) => {
          const requestSignal = AbortSignal.any([controller.signal, ...(executionSignal ? [executionSignal] : []), AbortSignal.timeout(120000)]);
          const sessionsResponse = await fetch(origin + '/api/sessions', { headers, signal: requestSignal, redirect: 'error' });
          if (!sessionsResponse.ok) throw new Error('Could not resolve the live notebook session. Reopen its popup.');
          const sessions = JSON.parse(await boundedResponse(sessionsResponse, 64000)) as Record<string, { path?: string; filename?: string }>;
          const candidates = Object.entries(sessions).filter(([, entry]) => [entry.path, entry.filename].some(value => typeof value === 'string' && path.resolve(value) === path.resolve(file)));
          if (candidates.length !== 1) throw new Error('The notebook must have exactly one active editor session. Wait for its popup to load; do not target another session.');
          const response = await fetch(origin + '/api/kernel/execute', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'Marimo-Session-Id': candidates[0]![0] }, body: JSON.stringify({ code }), signal: requestSignal, redirect: 'error' });
          if (!response.ok) throw new Error(`Marimo rejected execution (HTTP ${response.status}). Inspect the notebook before retrying.`);
          return scrub(parseExecutionEvents(await boundedResponse(response)));
        },
      }; return server;
    } catch (error) { await stop(); throw new Error(scrub(error instanceof Error ? error.message : String(error))); }
  }
}
