import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProjectTasks } from '../dist/main/workspace/project-tasks.js';
import { workspaceTools, taskEnvironment } from '../dist/main/workspace/workspace.js';
import { createBot } from '../dist/main/storage/store.js';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate) { for (let i = 0; i < 300; i++) { if (predicate()) return; await delay(50); } throw new Error('Project fixture did not start.'); }
async function fixture(work) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-project-stop-')), tasks = new ProjectTasks(), bot = createBot('Project');
  bot.workspace = root;
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { normal: 'node normal.cjs', tree: 'node parent.cjs' } }));
  writeFileSync(path.join(root, 'normal.cjs'), 'process.stdout.write("Project output 😀 中文\\n");');
  writeFileSync(path.join(root, 'parent.cjs'), `const {spawn}=require('node:child_process');const child=spawn(process.execPath,['child.cjs'],{stdio:'ignore',detached:process.platform==='win32'});child.unref();`);
  writeFileSync(path.join(root, 'child.cjs'), `const {spawn}=require('node:child_process');const child=spawn(process.execPath,['grandchild.cjs'],{stdio:'ignore',detached:process.platform==='win32'});child.unref();`);
  writeFileSync(path.join(root, 'grandchild.cjs'), `const fs=require('node:fs');fs.writeFileSync('started',String(process.pid));setTimeout(()=>fs.writeFileSync('too-late','must not happen'),4000);`);
  try { await work({ root, tasks, bot }); }
  finally { await tasks.shutdown(); rmSync(root, { recursive: true, force: true }); }
}
const manager = process.platform === 'win32' ? 'npm.cmd' : 'npm';
function assertTerminated(root) {
  if (process.platform === 'win32') assert.throws(() => process.kill(Number(readFileSync(path.join(root, 'started'), 'utf8')), 0), { code: 'ESRCH' });
}

test('project commands complete with their real output and exit code', { timeout: 20000 }, () => fixture(async ({ root, tasks }) => {
  const result = await tasks.run(manager, ['run', 'normal'], { cwd: root, env: taskEnvironment(process.env) });
  assert.match(result, /Exit 0:/); assert.match(result, /Project output 😀 中文/); assert.equal(tasks.busy, false);
}));

test('Stop after approval cancels children/grandchildren even after launchers exit and pipes close', { timeout: 25000 }, () => fixture(async ({ root, tasks, bot }) => {
  const controller = new AbortController(), tool = workspaceTools(bot, { request: async () => true }, undefined, tasks).find(tool => tool.name === 'run_project_task');
  const pending = tool.execute('run', { manager: 'npm', script: 'tree' }, controller.signal);
  await until(() => existsSync(path.join(root, 'started'))); await delay(150); controller.abort();
  const result = await pending; assert.match(result.content[0].text, /stopped/i); assert.equal(tasks.busy, false); assertTerminated(root);
  await delay(4200); assert.equal(existsSync(path.join(root, 'too-late')), false);
}));

test('timeout terminates the whole owned project tree before settling', { timeout: 25000 }, () => fixture(async ({ root, tasks }) => {
  const pending = tasks.run(manager, ['run', 'tree'], { cwd: root, env: taskEnvironment(process.env), timeoutMs: 3000 });
  const rejection = assert.rejects(pending, /timed out/);
  await until(() => existsSync(path.join(root, 'started'))); await rejection; assertTerminated(root);
  await delay(4200); assert.equal(existsSync(path.join(root, 'too-late')), false); assert.equal(tasks.busy, false);
}));

test('shutdown waits for project descendants to terminate and rejects new commands', { timeout: 25000 }, () => fixture(async ({ root, tasks }) => {
  const pending = tasks.run(manager, ['run', 'tree'], { cwd: root, env: taskEnvironment(process.env) });
  const rejection = assert.rejects(pending, /stopped/i);
  await until(() => existsSync(path.join(root, 'started'))); await tasks.shutdown(); await rejection; assertTerminated(root);
  await delay(4200); assert.equal(existsSync(path.join(root, 'too-late')), false);
  await assert.rejects(tasks.run(manager, ['run', 'normal'], { cwd: root, env: taskEnvironment(process.env) }), /closing/);
}));

test('aborted requests, including approval races, never spawn a command or mutate files', () => fixture(async ({ root, tasks, bot }) => {
  const controller = new AbortController(); controller.abort();
  await assert.rejects(tasks.run(manager, ['run', 'tree'], { cwd: root, env: taskEnvironment(process.env), signal: controller.signal }), /stopped/);
  const raced = new AbortController(), tools = workspaceTools(bot, { request: async () => { raced.abort(); return true; } }, undefined, tasks);
  await tools.find(tool => tool.name === 'run_project_task').execute('run', { manager: 'npm', script: 'tree' }, raced.signal);
  await tools.find(tool => tool.name === 'write_file').execute('write', { path: 'denied.txt', content: 'no' }, raced.signal);
  assert.equal(existsSync(path.join(root, 'started')), false); assert.equal(existsSync(path.join(root, 'denied.txt')), false);
}));
