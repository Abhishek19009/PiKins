import { realpathSync, statSync, lstatSync, writeFileSync, unlinkSync, existsSync, mkdirSync, type Stats } from 'node:fs';
import path from 'node:path';
import { ProjectTasks } from './project-tasks.js';
import { Type } from 'typebox';
import { defineTool, type ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { Bot } from '../../shared/contracts/ipc.js';
import type { Approvals } from '../security/approvals.js';
import type { PythonRuntime } from '../runtime/python-runtime.js';
import { WorkspaceAccess, pathInside } from './workspace-access.js';
import { readEditText, readTextPage } from './workspace-read.js';
import { listFiles, searchFiles, findFiles } from './workspace-search.js';
import { workspaceImageMime, workspaceImageReader } from './workspace-image.js';
const text = (value: string, details: { failed?: boolean; exitCode?: number | null } = {}) => ({ content: [{ type: 'text' as const, text: value }], details });
const failure = (error: unknown) => text(String(error), { failed: true });
const commandResult = (value: string) => { const match = /^Exit (-?\d+|null):/.exec(value), exitCode = match && match[1] !== 'null' ? Number(match[1]) : null; return text(value, { failed: exitCode !== 0, exitCode }); };
export function agentWorkingDirectory(bot: Bot, dataRoot: string): string {
  return bot.workspace ? realpathSync(bot.workspace) : path.join(dataRoot, 'agents', bot.id);
}
export async function openBotWorkspace(bot: Bot, openPath: (folder: string) => Promise<string>): Promise<boolean> {
  const folder = bot.workspace;
  if (!folder) return false;
  try {
    if (!path.isAbsolute(folder) || !statSync(folder).isDirectory()) throw new Error('Invalid directory');
  } catch { throw new Error('Workspace folder is unavailable. Choose another folder in Customize.'); }
  const failure = await openPath(folder);
  if (failure) throw new Error(`Could not open workspace: ${failure}`);
  return true;
}
export function scopedPath(workspace: string, requested: string, forWrite = false): string {
  const root = realpathSync(workspace);
  if (!requested || path.isAbsolute(requested) || requested.includes('\0') || requested.split(/[\\/]/).includes('..')) throw new Error('Only paths inside the selected workspace are allowed.');
  const target = path.resolve(root, requested);
  if (!pathInside(root, target)) throw new Error('Path escapes workspace.');
  if (target === root) { if (forWrite) throw new Error('Choose a file path.'); return root; }
  const parent = realpathSync(path.dirname(target));
  if (!pathInside(root, parent)) throw new Error('Parent resolves outside workspace.');
  if (existsSync(target)) {
    if (lstatSync(target).isSymbolicLink()) throw new Error('Symlink targets are not permitted.');
    if (!pathInside(root, realpathSync(target))) throw new Error('Target resolves outside workspace.');
  } else if (!forWrite) throw new Error('File does not exist.');
  return target;
}
export function taskEnvironment(source: NodeJS.ProcessEnv, python?: PythonRuntime): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...source, GIT_CONFIG_NOSYSTEM: '1' };
  for (const key of Object.keys(env)) if (/(?:API_KEY|ACCESS_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|_AUTH|PI_CODING_AGENT_DIR)/i.test(key)) delete env[key];
  if (python && existsSync(python.executable)) {
    const shared = python.environment(); env.PATH = shared.PATH; delete env.Path;
    for (const key of ['VIRTUAL_ENV', 'PYTHONNOUSERSITE', 'PYTHONUTF8', 'PIP_REQUIRE_VIRTUALENV', 'PIP_CONFIG_FILE', 'PIP_CONSTRAINT']) env[key] = shared[key];
  }
  return env;
}
async function runCommand(workspace: string, manager: 'npm' | 'pnpm' | 'yarn' | 'git', script: string, tasks: ProjectTasks, signal?: AbortSignal, python?: PythonRuntime): Promise<string> {
  signal?.throwIfAborted();
  if (manager === 'git' && !['status', 'diff'].includes(script)) throw new Error('Only git status and diff are available.');
  if (manager !== 'git') {
    const pkg = JSON.parse(await readEditText(scopedPath(workspace, 'package.json'), {signal})) as { scripts?: Record<string, string> };
    if (!Object.hasOwn(pkg.scripts ?? {}, script) || !/^[\w:-]{1,70}$/.test(script)) throw new Error('Choose an existing package script.');
  }
  const command = manager === 'git' ? 'git' : process.platform === 'win32' ? `${manager}.cmd` : manager;
  const args = manager === 'git' ? [script, ...(script === 'diff' ? ['--no-ext-diff'] : [])] : ['run', script];
  return tasks.run(command, args, { cwd: realpathSync(workspace), env: taskEnvironment(process.env, python), signal });
}
function sameFile(before: Stats, after: Stats): boolean {
  return after.isFile() && before.dev === after.dev && before.ino === after.ino && before.size === after.size && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs;
}
export interface WorkspaceToolOptions { readOnly?: boolean; requester?: string; }
export function workspaceTools(bot: Bot, approval: Approvals, python?: PythonRuntime, tasks = new ProjectTasks(), options: WorkspaceToolOptions = {}): ToolDefinition[] {
  if (!bot.workspace) return [];
  const access = new WorkspaceAccess(bot, approval, options.requester), root = access.root;
  const readTools: ToolDefinition[] = [
    defineTool({ name: 'workspace_info', label: 'Selected workspace', description: 'Get the selected user workspace folder. App/session storage is NOT the user workspace.', parameters: Type.Object({}), execute: async () => {
      try { access.assertAuthorized(); return text(`Selected coding workspace: ${bot.workspace}`); } catch (e) { return failure(e); }
    } }),
    defineTool({ name: 'list_files', label: 'List files', description: 'List entries sorted alphabetically, including dotfiles and / suffixes for directories. Defaults to 500 entries / 50KB. Outside-workspace listings ask permission.', parameters: Type.Object({ path: Type.Optional(Type.String()), limit: Type.Optional(Type.Integer({minimum:1,maximum:10000})) }), execute: async (_id,p,signal) => {
      try{return await listFiles(access,p,signal);}catch(e){return failure(e);}
    } }),
    defineTool({ name: 'read_file', label: 'Read file', description: 'Read UTF-8 text or images (PNG/JPEG/GIF/WebP/BMP). Text output is limited to 2000 lines or 50KB, whichever comes first. Use one-based offset/limit and the continuation offset for large files. Exact total/remaining line counts use a cancellable bounded streaming scan, never a full-file allocation. Images use Pi resizing and a 10MB/40-megapixel safety limit. Outside-workspace reads ask permission.', parameters: Type.Object({ path: Type.String(), offset: Type.Optional(Type.Integer({minimum:1})), limit: Type.Optional(Type.Integer({minimum:1})) }), execute: async (id,p,signal,onUpdate,ctx) => {
      try{
        const file=await access.authorize('read',p.path,signal),validate=()=>access.revalidate(p.path,file),mime=await workspaceImageMime(file,{signal,validate});
        const result=mime?await workspaceImageReader(root,file,mime,validate,signal).execute(id,{path:file},signal,onUpdate,ctx):await readTextPage(file,p,{signal,validate});
        signal?.throwIfAborted();validate();return result;
      }catch(e){return failure(e);}
    } }),
    defineTool({ name:'search_files', label:'Search files', description:'Pi-style content search with regex pattern, glob, ignoreCase, literal, context and limit. Legacy query remains literal unless literal=false. Respects local .gitignore/.ignore rules, does not follow symlinks, and includes large text files. Defaults to 100 matching lines / 50KB; long lines are truncated to 500 chars with notices. Uses bundled supervised ripgrep, no runtime downloads. Outside-workspace search asks permission.', parameters:Type.Object({query:Type.Optional(Type.String({minLength:1,maxLength:20000})),pattern:Type.Optional(Type.String({minLength:1,maxLength:20000})),path:Type.Optional(Type.String()),glob:Type.Optional(Type.String({maxLength:2000})),ignoreCase:Type.Optional(Type.Boolean()),literal:Type.Optional(Type.Boolean()),context:Type.Optional(Type.Integer({minimum:0,maximum:100})),limit:Type.Optional(Type.Integer({minimum:1,maximum:10000}))}), execute:async(_id,p,signal)=>{
      try{return await searchFiles(access,tasks,taskEnvironment(process.env),p,signal);}catch(e){return failure(e);}
    }}),
    defineTool({name:'find_files',label:'Find files',description:'Find regular file paths by glob (for example **/*.ts), relative to a directory. Respects local .gitignore/.ignore; does not follow links. Defaults to 1000 paths / 50KB, with an actionable limit notice. Outside-workspace search asks permission.',parameters:Type.Object({pattern:Type.String({minLength:1,maxLength:2000}),path:Type.Optional(Type.String()),limit:Type.Optional(Type.Integer({minimum:1,maximum:10000}))}),execute:async(_id,p,signal)=>{
      try{return await findFiles(access,tasks,taskEnvironment(process.env),p,signal);}catch(e){return failure(e);}
    }}),
  ];
  if (options.readOnly) return readTools;
  return [...readTools,
    defineTool({ name: 'write_file', label: 'Write file', description: 'Write UTF-8 content, creating parent directories. Uses file-write consent; external writes require their own action grant.', parameters: Type.Object({ path: Type.String(), content: Type.String() }), execute: async (_id, p, signal) => {
      try {
        if (p.content.length > 200_000) throw new Error('File too large.');
        const file = await access.authorize('write', p.path, signal, p.content);
        mkdirSync(path.dirname(file), { recursive: true }); access.revalidate(p.path, file, true);
        writeFileSync(file, p.content, { flag: 'w' }); return text(`Wrote ${p.path}`);
      } catch (e) { return failure(e); }
    } }),
    defineTool({ name: 'edit_file', label: 'Edit file', description: 'Replace exactly one occurrence of oldText with newText in a UTF-8 file. Uses the same file-write consent as write_file, including separate external-write consent.', parameters: Type.Object({ path: Type.String(), oldText: Type.String({ minLength: 1 }), newText: Type.String() }), execute: async (_id, p, signal) => {
      try {
        const initial = access.resolve(p.path, true), before = lstatSync(initial);
        if (!before.isFile()) throw new Error('Choose a regular file.');
        const readable = await access.authorize('read', p.path, signal), content = await readEditText(readable,{signal,validate:()=>access.revalidate(p.path,readable)});
        if (readable !== initial) throw new Error('File destination changed.');
        if (!p.oldText || !content.includes(p.oldText) || content.indexOf(p.oldText) !== content.lastIndexOf(p.oldText)) throw new Error('oldText must match exactly one occurrence.');
        const replacement = content.replace(p.oldText, () => p.newText);
        if (Buffer.byteLength(replacement) > 200_000) throw new Error('File too large.');
        const file = await access.authorize('write', p.path, signal, JSON.stringify({ oldText: p.oldText, newText: p.newText }));
        if (file !== initial || !sameFile(before, lstatSync(file))) throw new Error('File changed during approval; read it again.');
        writeFileSync(file, replacement, { flag: 'w' }); return text(`Edited ${p.path}`);
      } catch (e) { return failure(e); }
    } }),
    defineTool({ name: 'delete_file', label: 'Delete file', description: 'Permanently delete ONE existing regular file. Always needs individual approval, including outside the workspace. Never deletes folders or symlinks.', parameters: Type.Object({ path: Type.String() }), execute: async (_id, p, signal) => {
      try {
        const initial = access.resolve(p.path, true), before = lstatSync(initial);
        if (!before.isFile()) throw new Error('Only regular files can be deleted, not folders or links.');
        const file = await access.authorize('delete', p.path, signal);
        if (file !== initial || !sameFile(before, lstatSync(file))) throw new Error('File changed during approval; request approval again.');
        unlinkSync(file); return text(`Deleted ${p.path} from ${root}`);
      } catch (e) { return failure(e); }
    } }),
    defineTool({ name: 'run_project_task', label: 'Run project task', description: 'Run an existing npm/pnpm/yarn script or git status/diff. Supports session-only action/all grants. Commands are NOT sandboxed and can access the wider computer.', parameters: Type.Object({ manager: Type.Union([Type.Literal('npm'), Type.Literal('pnpm'), Type.Literal('yarn'), Type.Literal('git')]), script: Type.String() }), execute: async (_id, p, signal) => {
      try {
        access.assertAuthorized(); signal?.throwIfAborted();
        if (p.manager !== 'git') { if (!/^[\w:-]{1,70}$/.test(p.script)) throw new Error('Invalid script'); scopedPath(root, 'package.json'); }
        else if (!['status', 'diff'].includes(p.script)) throw new Error('Invalid git action');
        if (!await approval.request(bot.id, 'run_project_task', `${options.requester ? options.requester + ': ' : ''}Run ${p.manager} ${p.manager === 'git' ? '' : 'run '}${p.script} in ${root}. Commands are NOT sandboxed and can access outside the workspace.`, signal)) throw new Error('Denied or expired');
        signal?.throwIfAborted(); access.assertAuthorized();
        return commandResult(await runCommand(root, p.manager, p.script, tasks, signal, python));
      } catch (e) { return failure(e); }
    } }),
    defineTool({ name: 'run_shell', label: 'Run shell command', description: 'Run a Bash command in the selected workspace (Git Bash on Windows). Supports Allow once/action type/all. NOT sandboxed: commands can access outside the workspace and network. Output is bounded; default timeout 120 seconds.', parameters: Type.Object({ command: Type.String({ minLength: 1, maxLength: 20000 }), timeout_seconds: Type.Optional(Type.Integer({ minimum: 1, maximum: 600 })) }), execute: async (_id, p, signal) => {
      try {
        access.assertAuthorized(); signal?.throwIfAborted();
        if (!p.command.trim() || p.command.length > 20000 || p.command.includes('\0')) throw new Error('Choose a valid shell command.');
        if (p.timeout_seconds !== undefined && (!Number.isInteger(p.timeout_seconds) || p.timeout_seconds < 1 || p.timeout_seconds > 600)) throw new Error('Timeout must be 1–600 seconds.');
        if (!await approval.request(bot.id, 'run_shell', `${options.requester ? options.requester + ': ' : ''}Run shell command in ${root}. NOT sandboxed: this can access files outside the workspace and the network.`, signal, undefined, undefined, p.command)) throw new Error('Denied or expired');
        signal?.throwIfAborted(); access.assertAuthorized();
        return commandResult(await tasks.runShell(p.command, { cwd: root, env: taskEnvironment(process.env, python), signal, timeoutMs: (p.timeout_seconds ?? 120) * 1000 }));
      } catch (e) { return failure(e); }
    } }),
  ];
}
