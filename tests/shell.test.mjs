import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProjectTasks, quoteWindowsArgument } from '../dist/main/workspace/project-tasks.js';
import { workspaceTools, taskEnvironment } from '../dist/main/workspace/workspace.js';
import { Store, closeStores } from './profile-fixture.mjs';
import { Approvals } from '../dist/main/security/approvals.js';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate) { for (let i = 0; i < 300; i++) { if (predicate()) return; await delay(20); } throw new Error('Shell fixture did not start.'); }
async function fixture(work) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-shell-')), tasks = new ProjectTasks(), store = new Store(root), gate = new Approvals(store);
  const workspace = path.join(root, 'project'); mkdirSync(workspace);
  const bot = store.data.bots[0]; bot.workspace = workspace; await store.save();
  const tools = workspaceTools(bot, gate, undefined, tasks), shell = tools.find(tool => tool.name === 'run_shell');
  try { await work({ root, workspace, tasks, store, gate, bot, shell }); }
  finally { await gate.shutdown(); await tasks.shutdown(); await closeStores(root); rmSync(root, { recursive: true, force: true }); }
}
async function request(store) { await until(() => store.data.approvals.some(item => item.status === 'pending')); return store.data.approvals.find(item => item.status === 'pending'); }

test('Windows argv quoting preserves backslashes and embedded quotes', () => {
  assert.equal(quoteWindowsArgument('plain'), '"plain"');
  assert.equal(quoteWindowsArgument('a"b'), '"a\\"b"');
  assert.equal(quoteWindowsArgument('C:\\path\\'), '"C:\\path\\\\"');
});

test('shell supports quoted text, Unicode, multiline commands and real exit codes', { timeout: 20000 }, () => fixture(async ({ tasks, workspace }) => {
  const result = await tasks.runShell(`printf '%s\\n' 'Quoted "text" 😀 中文' 'C:\\path\\'\nprintf '%s' 'second line'\nexit 7`, { cwd: workspace, env: taskEnvironment(process.env) });
  assert.match(result, /Exit 7:/); assert.match(result, /Quoted "text" 😀 中文/); assert.ok(result.includes('C:\\path\\')); assert.match(result, /second line/);
  assert.equal(tasks.busy, false);
}));

test('shell popup shows the command and risk, supports action-type grants shared with work children', { timeout: 20000 }, () => fixture(async ({ shell, store, gate, bot, tasks }) => {
  const first = shell.execute('one', { command: 'printf first' }, new AbortController().signal), item = await request(store);
  assert.equal(item.tool, 'run_shell'); assert.equal(item.args, 'printf first'); assert.match(item.description, /outside the workspace/);
  await gate.respond(item.id, 'allow-similar'); assert.match((await first).content[0].text, /first/);
  const child = workspaceTools(bot, gate, undefined, tasks, { requester: 'work subagent' }).find(tool => tool.name === 'run_shell');
  assert.match((await child.execute('child', { command: 'printf child' }, new AbortController().signal)).content[0].text, /child/);
  assert.equal(store.data.approvals.at(-1).status, 'approved');
  gate.revoke(bot.id, 'run_shell');
  const next = shell.execute('next', { command: 'printf denied' }, new AbortController().signal), denied = await request(store);
  await gate.respond(denied.id, 'deny'); assert.match((await next).content[0].text, /Denied/);
}));

test('approval/abort races cannot launch shell commands', () => fixture(async ({ bot, tasks, workspace }) => {
  const controller = new AbortController(), shell = workspaceTools(bot, { request: async () => { controller.abort(); return true; } }, undefined, tasks).find(tool => tool.name === 'run_shell');
  const result = await shell.execute('race', { command: 'echo no > unwanted.txt' }, controller.signal);
  assert.match(result.content[0].text, /Abort/); assert.equal(existsSync(path.join(workspace, 'unwanted.txt')), false);
  const aborted = new AbortController(); aborted.abort();
  await assert.rejects(tasks.runShell('echo no > unwanted.txt', { cwd: workspace, env: taskEnvironment(process.env), signal: aborted.signal }), /stopped/);
}));

for (const mode of ['abort', 'timeout', 'shutdown']) test(`shell ${mode} terminates descendants after the launcher exits`, { timeout: 20000 }, () => fixture(async ({ tasks, workspace }) => {
  writeFileSync(path.join(workspace, 'parent.cjs'), `const {spawn}=require('node:child_process');const child=spawn(process.execPath,['child.cjs'],{stdio:'ignore',detached:process.platform==='win32'});child.unref();`);
  writeFileSync(path.join(workspace, 'child.cjs'), `const fs=require('node:fs');fs.writeFileSync('started',String(process.pid));setTimeout(()=>fs.writeFileSync('too-late','no'),3000);`);
  const controller = new AbortController(), running = tasks.runShell('node parent.cjs', { cwd: workspace, env: taskEnvironment(process.env), signal: controller.signal, timeoutMs: mode === 'timeout' ? 2000 : 10000 });
  const rejected = assert.rejects(running, mode === 'timeout' ? /timed out/ : /stopped/);
  await until(() => existsSync(path.join(workspace, 'started')));
  if (mode === 'abort') controller.abort();
  if (mode === 'shutdown') await tasks.shutdown();
  await rejected;
  if (process.platform === 'win32') assert.throws(() => process.kill(Number(readFileSync(path.join(workspace, 'started'), 'utf8')), 0), { code: 'ESRCH' });
  await delay(3200); assert.equal(existsSync(path.join(workspace, 'too-late')), false); assert.equal(tasks.busy, false);
}));
