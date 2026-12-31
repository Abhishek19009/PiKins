import { mkdirSync, readFileSync, writeFileSync, renameSync, rmSync, existsSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Type } from 'typebox';
import { defineTool, type ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { Store } from '../../storage/store.js';
import type { Skills } from '../../skills/skills.js';
import type { Approvals } from '../../security/approvals.js';
import type { Bot } from '../../../shared/contracts/ipc.js';
import { MARIMO_VERSION, NOTEBOOK_MAX_BYTES, validNotebookId, notebookLink, type NotebookInfo, type NotebookDocument, type NotebookWriteResult, type NotebookCheckResult, type NotebookValidation, type MarimoView } from '../../../shared/integrations/marimo/marimo.js';
import { PythonRuntime } from '../../runtime/python-runtime.js';
import { MarimoRuntime, NotebookValidationError, type MarimoServer } from './marimo-runtime.js';
import { marimoSkills } from './marimo-skills.js';
import { redactSecrets } from '../../security/redact.js';
import { canonicalDataRoot, dataDirectory, assertDataDirectory, type DataRoot } from '../../app/app-data-path.js';
const hash = (source: string) => createHash('sha256').update(source).digest('hex');
const reply = (value: unknown) => ({ content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }], details: {} });
export function notebookSource(source: string): string {
  if (typeof source !== 'string' || Buffer.byteLength(source) > NOTEBOOK_MAX_BYTES || source.includes('\0')) throw new Error('Notebooks must be UTF-8 text, at most 2 MB, without NUL bytes.');
  if (!/\bimport\s+marimo\b|\bfrom\s+marimo\s+import\b/.test(source)) throw new Error('This file is not a Marimo Python notebook.');
  return source;
}
export function packageSpecifications(values: string[]): string[] {
  const spec = /^[a-zA-Z0-9][a-zA-Z0-9._-]*(?:\[[a-zA-Z0-9_,.-]+\])?(?:(?:==|!=|>=|<=|~=|>|<)[a-zA-Z0-9.*+!-]+(?:,(?:==|!=|>=|<=|~=|>|<)[a-zA-Z0-9.*+!-]+)*)?$/;
  if (!Array.isArray(values) || !values.length || values.length > 20 || values.some(value => typeof value !== 'string' || value.length > 180 || !spec.test(value) || /^marimo(?:\[|[<>=!~]|$)/i.test(value))) throw new Error('Choose up to 20 named PyPI package specifications, not URLs, paths, flags or a Marimo version change.');
  return [...new Set(values)];
}
export const emptyNotebook = () => `import marimo\n\n__generated_with = "${MARIMO_VERSION}"\napp = marimo.App(width="medium")\n\n\n@app.cell\ndef _():\n    import marimo as mo\n    return (mo,)\n\n\n@app.cell\ndef _(mo):\n    mo.md("# New notebook")\n    return\n\n\nif __name__ == "__main__":\n    app.run()\n`;
interface ActiveNotebook { id: string; requestId: string; controller: AbortController; server?: MarimoServer; starting?: Promise<MarimoServer>; }
export class Marimo {
  readonly python: PythonRuntime;
  readonly runtime: MarimoRuntime;
  readonly root: string;
  private records: NotebookInfo[] = [];
  private libraryError?: string;
  private initializing?: Promise<void>;
  private readonly dataRoot: string;
  private active?: ActiveNotebook;
  private closingServers = new Set<MarimoServer>();
  private installController?: AbortController;
  private ready = false;
  private libraryRevision = 0;
  private phase = 'Not installed';
  private error?: string;
  private queues = new Map<string, Promise<unknown>>();
  private validations = new Map<string, { key: string; report: NotebookValidation }>();
  private disposed = false;
  onAvailabilityChanged: () => void = () => {};
  onClosed: () => void = () => {};
  constructor(private store: Store, private skills: Skills, private approvals: Approvals, dataRoot: DataRoot, private changed: () => void) {
    this.dataRoot = canonicalDataRoot(dataRoot); this.root = path.join(this.dataRoot, 'marimo');
    this.python = new PythonRuntime(dataRoot); this.runtime = new MarimoRuntime(this.python);
    this.loadLibrary();
  }
  private loadLibrary(): void {
    try {
      dataDirectory(this.dataRoot, 'marimo');
      const file = this.libraryFile(), records: unknown = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
      if (!Array.isArray(records) || records.length > 2000 || records.some(record => !record || !validNotebookId(record.id) || typeof record.name !== 'string' || record.name.length > 100 || !Number.isFinite(record.createdAt) || !Number.isFinite(record.updatedAt)) || new Set(records.map(record => record.id)).size !== records.length) throw new Error('Invalid notebook catalogue');
      this.records = records; this.libraryError = undefined;
    } catch {
      this.libraryError = 'Notebook library is unavailable. Repair marimo/catalogue.json or its unsafe storage path, then click Repair. Original notebooks and catalogue were not changed.';
      this.ready = false; this.phase = 'Library repair needed'; this.error = this.libraryError;
    }
  }
  private assertLibrary(): void { if (this.libraryError) throw new Error(this.libraryError); assertDataDirectory(this.dataRoot, this.root); }
  private libraryFile(): string { assertDataDirectory(this.dataRoot, this.root); const file = path.join(this.root, 'catalogue.json'); if (existsSync(file) && (!lstatSync(file).isFile() || lstatSync(file).isSymbolicLink() || lstatSync(file).size > 2 * 1024 * 1024)) throw new Error('Unsafe notebook catalogue.'); return file; }
  private save(): void { this.assertLibrary(); const file = this.libraryFile(), temporary = `${file}.${randomUUID()}.tmp`; writeFileSync(temporary, JSON.stringify(this.records, null, 2), { mode: 0o600, flag: 'wx' }); try { renameSync(temporary, file); } finally { rmSync(temporary, { force: true }); } this.libraryRevision++; this.changed(); }
  private file(id: string, create = false): string {
    this.assertLibrary();
    if (!validNotebookId(id)) throw new Error('Invalid notebook ID.');
    const folders = [path.join(this.root, 'notebooks'), path.join(this.root, 'notebooks', id)];
    assertDataDirectory(this.dataRoot, this.root);
    for (const folder of folders) { if (existsSync(folder) && lstatSync(folder).isSymbolicLink()) throw new Error('Notebook folders cannot be links.'); if (create) mkdirSync(folder, { recursive: true, mode: 0o700 }); }
    const file = path.join(folders[1]!, 'notebook.py');
    if (existsSync(file) && (!lstatSync(file).isFile() || lstatSync(file).isSymbolicLink() || lstatSync(file).size > NOTEBOOK_MAX_BYTES)) throw new Error('Notebook is missing, linked or exceeds 2 MB.'); return file;
  }
  private assertInstalled(): void { this.assertLibrary(); if (this.disposed || this.installController || !this.ready || !this.store.data.marimo?.installed) throw new Error('Install or Repair Marimo under Plugins before using notebook tools.'); }
  get installed(): boolean { return !this.disposed && !this.closingServers.size && !this.installController && this.ready && this.store.data.marimo?.installed === true; }
  get busy(): boolean { return !!this.initializing || !!this.installController || !!this.active || this.closingServers.size > 0 || this.queues.size > 0; }
  snapshot(): MarimoView { return { installed: this.installed, installing: !!this.installController, phase: this.phase, error: this.error, version: MARIMO_VERSION, pythonDirectory: this.python.directory, activeNotebookId: this.active?.id ?? null, activeNotebookName: this.active ? this.records.find(record => record.id === this.active!.id)?.name ?? 'Unavailable notebook' : null, activeRequestId: this.active?.requestId ?? null, executionBotIds: this.approvals.notebookExecutors(this.active?.id, this.active?.requestId), libraryRevision: this.libraryRevision }; }
  init(): Promise<void> {
    if (this.initializing) return this.initializing;
    const pending = this.initialize().catch(error => {
      this.ready = false; this.phase = 'Repair needed'; this.error = this.libraryError ?? redactSecrets(error instanceof Error ? error.message : String(error)); this.changed();
    }).finally(() => { if (this.initializing === pending) this.initializing = undefined; });
    this.initializing = pending; return pending;
  }
  private async initialize(): Promise<void> {
    if (this.libraryError) { await this.skills.disablePlugin('marimo'); this.changed(); return; }
    if (this.disposed) return;
    if (this.store.data.marimo?.installed) {
      const ready = await this.python.hasMarimo(); if (this.disposed) return; this.ready = ready;
      if (this.ready) { await this.skills.syncPlugin('marimo', marimoSkills(), true); this.phase = 'Installed · all bots'; }
      else { await this.skills.disablePlugin('marimo'); this.phase = 'Repair needed'; this.error = 'Shared Python environment or pinned Marimo package is unavailable. Click Repair/Install.'; }
    } else if (this.skills.list().some(skill => skill.plugin === 'marimo' && skill.installed)) await this.skills.disablePlugin('marimo');
    if (!this.disposed && this.ready) this.onAvailabilityChanged();
    this.changed();
  }
  async install(): Promise<void> {
    await this.initializing;
    this.loadLibrary(); this.assertLibrary();
    if (this.installController) throw new Error('Marimo installation is already running.');
    if(this.disposed)throw new Error('The app is closing.');
    this.validations.clear();
    const controller = new AbortController(); this.installController = controller; this.error = undefined;this.ready=false; this.changed();
    try {
      await this.close();controller.signal.throwIfAborted();
      await this.python.installMarimo(controller.signal, text => { this.phase = redactSecrets(text).replace(/\s+/g, ' ').trim().slice(-400); this.changed(); });
      controller.signal.throwIfAborted(); if (this.disposed) throw new Error('The app is closing.');
      await this.skills.syncPlugin('marimo', marimoSkills(), true); await this.store.transaction(() => {this.store.data.marimo = { installed: true };}); this.ready = true; this.phase = 'Installed · all bots'; this.onAvailabilityChanged();
    } catch (error) { this.error = redactSecrets(error instanceof Error ? error.message : String(error)); this.phase = controller.signal.aborted ? 'Installation cancelled · Retry available' : 'Installation failed · Retry available'; throw new Error(this.error); }
    finally { this.installController = undefined; this.changed(); }
  }
  cancelInstall(): void { this.installController?.abort(); }
  async uninstall(): Promise<void> { this.validations.clear(); this.cancelInstall(); await this.close(); this.ready = false; await this.store.transaction(() => {this.store.data.marimo = { installed: false };}); await this.skills.disablePlugin('marimo'); this.phase = 'Not installed · notebooks and Python environment retained'; this.error = undefined; this.onAvailabilityChanged(); this.changed(); }
  list(): NotebookInfo[] {
    this.assertLibrary();
    return this.records.map(record => { try { return { ...record, revision: hash(this.source(record.id)) }; } catch { return { ...record, revision: '' }; } });
  }
  private get(id: string): NotebookInfo { this.assertLibrary(); const record = this.records.find(item => item.id === id); if (!record) throw new Error('Notebook no longer exists in this library.'); return record; }
  private source(id: string): string { const file = this.file(id); if (!existsSync(file)) throw new Error('Notebook file is missing.'); const bytes = readFileSync(file); if (bytes.includes(0)) throw new Error('Notebook is not text.'); const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes); return notebookSource(source); }
  read(id: string): NotebookDocument { const record = this.get(id), content = this.source(id); return { ...record, content, revision: hash(content), link: notebookLink(id), live: this.active?.id === id }; }
  private serialize<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(key) ?? Promise.resolve(); const promise = previous.catch(() => {}).then(operation); this.queues.set(key, promise);
    void promise.finally(() => { if (this.queues.get(key) === promise) this.queues.delete(key); this.changed(); }).catch(() => {}); return promise;
  }
  private validationKey(revision: string): string {
    const config = path.join(this.python.configDirectory, '.marimo.toml');
    return revision + ':' + hash(existsSync(config) ? readFileSync(config, 'utf8') : '');
  }
  private rememberValidation(id: string, revision: string, report: NotebookValidation): void {
    this.validations.delete(id);
    this.validations.set(id, { key: this.validationKey(revision), report: structuredClone(report) });
    if (this.validations.size > 32) this.validations.delete(this.validations.keys().next().value!);
  }
  async write(input: { id?: string; name?: string; content?: string; revision?: string; creatorId?: string }, signal?: AbortSignal): Promise<NotebookWriteResult> {
    const id = input.id ?? randomUUID();
    return this.serialize(id, async () => {
      this.assertInstalled(); signal?.throwIfAborted(); if (this.active?.id === id) throw new Error('Notebook is live. Use marimo-pair code-mode; do not replace its file.');
      const previous = input.id ? this.read(id) : undefined;
      if (previous && (!input.revision || input.revision !== previous.revision)) throw new Error('Notebook changed. Read its latest revision before editing.');
      const name = (input.name ?? previous?.name ?? 'New notebook').trim().replace(/\.py$/i, ''); if (!name || name.length > 100 || /[\x00-\x1f]/.test(name)) throw new Error('Notebook name must be 1–100 characters.');
      const source = notebookSource(input.content ?? emptyNotebook()), file = this.file(id, true), temporary = path.join(path.dirname(file), `pending-${randomUUID()}.py`);
      writeFileSync(temporary, source, { mode: 0o600, flag: 'wx' });
      try {
        const validation = await this.runtime.check(temporary, signal);
        if (!validation.passed) throw new NotebookValidationError(validation);
        this.assertInstalled(); signal?.throwIfAborted();
        if (this.active?.id === id || previous && this.read(id).revision !== previous.revision) throw new Error('Notebook opened or changed during validation; read it again.');
        const before = this.records;
        const record: NotebookInfo = { id, name, createdAt: previous?.createdAt ?? Date.now(), updatedAt: Date.now(), creatorId: previous?.creatorId ?? input.creatorId, revision: hash(source) };
        renameSync(temporary, file); this.records = previous ? this.records.map(item => item.id === id ? record : item) : [...this.records, record];
        try { this.save(); } catch (error) { this.records = before; if (previous) writeFileSync(file, previous.content, { mode: 0o600 }); else rmSync(path.dirname(file), { recursive: true, force: true }); throw error; }
        const saved = this.read(id); this.rememberValidation(id, saved.revision, validation);
        return { ...saved, validation };
      } finally { rmSync(temporary, { force: true }); if (!previous && !this.records.some(item => item.id === id)) rmSync(path.dirname(file), { recursive: true, force: true }); }
    });
  }
  async remove(id: string): Promise<void> { await this.serialize(id, async () => { this.get(id); if (this.active?.id === id) throw new Error('Close the notebook before deleting it.'); const file = this.file(id), tomb = file + '.deleted', before = this.records; if (existsSync(file)) renameSync(file, tomb); this.records = this.records.filter(record => record.id !== id); try { this.save(); } catch (error) { this.records = before; if (existsSync(tomb)) renameSync(tomb, file); throw error; } rmSync(path.dirname(file), { recursive: true, force: true }); }); }
  async check(id: string, signal?: AbortSignal): Promise<NotebookCheckResult> {
    return this.serialize(id, async () => {
      this.assertInstalled(); signal?.throwIfAborted();
      const document = this.read(id), cached = this.validations.get(id);
      if (cached?.key === this.validationKey(document.revision)) return { ...structuredClone(cached.report), id, revision: document.revision, cached: true };
      const validation = await this.runtime.check(this.file(id), signal);
      this.assertInstalled(); signal?.throwIfAborted();
      if (this.read(id).revision !== document.revision) throw new Error('Notebook changed during validation. Read its latest revision before checking again.');
      this.rememberValidation(id, document.revision, validation);
      return { ...validation, id, revision: document.revision, cached: false };
    });
  }
  async open(id: string, requestId: string): Promise<MarimoServer> {
    if (this.closingServers.size) throw new Error('Previous notebook termination could not be verified. Retry closing it before opening another.');
    this.assertInstalled(); this.read(id);
    if (this.active) {
      if (this.active.id !== id) throw new Error('Terminate the running notebook before opening another.');
      return this.active.server ?? this.active.starting!;
    }
    const active: ActiveNotebook = { id, requestId, controller: new AbortController() }; this.active = active; this.error = undefined;
    active.starting = (async () => {
      try {
        const server = await this.runtime.start(this.file(id), path.dirname(this.file(id)), error => { if (this.active === active) { this.error = error; void this.close(id, requestId); this.changed(); } }, active.controller.signal);
        if (this.active !== active || active.controller.signal.aborted) { await server.stop(); throw new Error('Notebook opening cancelled.'); }
        active.server = server; this.approvals.openNotebookSession(id, requestId); this.changed(); return server;
      } catch (error) { if (this.active === active) { this.error = error instanceof Error ? error.message : String(error); await this.close(id, requestId); } throw error; }
    })();
    this.changed(); return active.starting;
  }
  revokeExecution(id: string, requestId: string, botId: string): void {
    if (this.active?.id !== id || this.active.requestId !== requestId) throw new Error('Notebook session changed. Refresh its controls.');
    this.store.bot(botId); this.approvals.revoke(botId, 'marimo_execute'); this.changed();
  }
  async close(id?: string, requestId?: string): Promise<void> {
    const active = this.active; if (active && (id && active.id !== id || requestId && active.requestId !== requestId)) return;
    if (active) {
      this.active = undefined; this.approvals.closeNotebookSession(active.id, active.requestId); active.controller.abort(); this.approvals.cancelWhere(approval => approval.notebookId === active.id && ['marimo_execute', 'marimo_install_packages'].includes(approval.tool));
      if (active.server) this.closingServers.add(active.server); this.onClosed();
    }
    for (const server of [...this.closingServers]) { await server.stop(); this.closingServers.delete(server); }
    this.changed();
  }
  tools(bot: Bot): ToolDefinition[] {
    if (!this.installed) return [];
    const guarded = (execute: (...args: any[]) => Promise<ReturnType<typeof reply>>) => async (...args: any[]) => { try { this.assertInstalled(); this.store.bot(bot.id); return await execute(...args); } catch (error) { return { ...reply(error instanceof NotebookValidationError ? { saved: false, validation: error.validation } : redactSecrets(error instanceof Error ? error.message : String(error))), isError: true }; } };
    return [
      defineTool({ name: 'marimo_list', label: 'Shared Marimo notebooks', description: 'List shared app-owned Marimo notebook IDs, names and durable links. Available without a coding workspace. Share the same ID/link with ask_bot; no permission transfer.', parameters: Type.Object({}), execute: guarded(async () => reply(this.list().map(record => ({ ...record, link: notebookLink(record.id), live: this.active?.id === record.id })))) }),
      defineTool({ name: 'marimo_read', label: 'Read Marimo notebook', description: 'Read saved Python source and current revision of a shared notebook. For live cell state load marimo-pair and use approved execution; disk can lag autosave.', parameters: Type.Object({ id: Type.String() }), execute: guarded(async (_id, p) => reply(this.read(p.id))) }),
      defineTool({ name: 'marimo_write', label: 'Write Marimo notebook', description: 'Create a notebook with name/content, or replace a CLOSED notebook with id/content and latest read revision. Uses file-write consent; returns saved:true, revision/link and structured static validation (not source). Formatting warnings are non-blocking: do not rewrite solely to silence them. Already linted; do not call marimo_check again for the unchanged revision. Cells are NOT run. No workspace needed; live replacement is forbidden.', parameters: Type.Object({ id: Type.Optional(Type.String()), name: Type.Optional(Type.String()), content: Type.String({ maxLength: NOTEBOOK_MAX_BYTES }), revision: Type.Optional(Type.String()) }), execute: guarded(async (_id, p, signal) => {
        if (p.id) { this.read(p.id); if (this.active?.id === p.id) throw new Error('Use marimo-pair to edit the live notebook.'); }
        notebookSource(p.content); const allowed = await this.approvals.request(bot.id, 'write_file', `Write shared Marimo notebook ${p.name ?? (p.id ? this.get(p.id).name : 'New notebook')} (${Buffer.byteLength(p.content)} bytes).`, signal, p.id);
        if (!allowed) throw new Error('Notebook write declined or cancelled.'); this.assertInstalled();
        const { content: _source, ...saved } = await this.write({ ...p, creatorId: bot.id }, signal);
        return reply({ saved: true, ...saved });
      }) }),
      defineTool({ name: 'marimo_check', label: 'Lint Marimo notebook', description: 'Structured static AST/lint results, not execution. marimo_write already validates; unchanged revisions reuse validation. Formatting warnings are non-blocking, not a reason for repeated rewrites. Use after external/live edits or on request. No cells run or dependencies installed.', parameters: Type.Object({ id: Type.String() }), execute: guarded(async (_id, p, signal) => { const validation = await this.check(p.id, signal); return { ...reply(validation), ...(!validation.passed ? { isError: true } : {}) }; }) }),
      defineTool({ name: 'marimo_execute', label: 'Pair with live notebook', description: 'Execute Python in the exact open notebook kernel; arbitrary filesystem/network access, NOT sandboxed. Requires approval unless the human explicitly allows this bot for this running notebook; the grant ends on termination/restart, never transfers, and does not include packages. First run import marimo._code_mode as cm; help(cm), then load marimo-pair guidance for pinned API caveats: use cell.errors/output/console_outputs, NOT graph_errors/outputs. Rich outputs are frozen at call start; inspect them in a NEW approved call after mutations. Never auto-retry uncertain execution or hide package installs. User must open the popup first.', parameters: Type.Object({ id: Type.String(), code: Type.String({ maxLength: 100000 }) }), execute: guarded(async (_id, p, signal) => {
        const active = this.active; if (!active?.server || active.id !== p.id) throw new Error('Ask the user to open this notebook link and wait for its popup to load.');
        const combined = signal ? AbortSignal.any([signal, active.controller.signal]) : active.controller.signal;
        const allowed = await this.approvals.request(bot.id, 'marimo_execute', `Run Python in ${this.get(p.id).name}. Code has your account’s filesystem/network access, not a sandbox.\n${p.code.slice(0,700)}`, combined, p.id, active.requestId);
        if (!allowed) throw new Error('Notebook execution declined or cancelled.'); this.assertInstalled(); if (this.active !== active) throw new Error('Notebook session changed; execution cancelled.');
        try { return reply(await this.serialize(p.id, () => active.server!.execute(p.code, combined))); }
        catch (error) { if (combined.aborted) await this.close(p.id, active.requestId); throw error; }
      }) }),
      defineTool({ name: 'marimo_install_packages', label: 'Install notebook packages', description: 'Install explicit named PyPI package specs into the universal venv; individual approval always required. Affects all notebooks; no URLs, paths, flags, auto-dependency installs or Marimo upgrades.', parameters: Type.Object({ id: Type.String(), packages: Type.Array(Type.String(), { minItems: 1, maxItems: 20 }) }), execute: guarded(async (_id, p, signal) => {
        this.read(p.id); const packages = packageSpecifications(p.packages), active = this.active?.id === p.id ? this.active : undefined;
        const combined = active ? AbortSignal.any([active.controller.signal, ...(signal ? [signal] : [])]) : signal;
        const allowed = await this.approvals.request(bot.id, 'marimo_install_packages', `Install ${packages.join(', ')} for ${this.get(p.id).name} in the shared PiKins Python environment. This can affect other notebooks.`, combined, p.id);
        if (!allowed) throw new Error('Package installation declined or cancelled.');
        return reply(await this.serialize('packages', async () => { this.assertInstalled(); let output=''; await this.python.installPackages(packages,combined??new AbortController().signal,text=>{output=(output+text).slice(-12000);}); return output + '\nPackages installed in the shared venv. Restart the kernel if import caches require it.'; }));
      }) }),
    ];
  }
  async shutdown(): Promise<void> { this.disposed = true; this.cancelInstall(); await this.close(); await this.python.dispose(); await this.initializing; }
}
