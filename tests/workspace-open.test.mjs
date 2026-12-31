import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createBot } from '../dist/main/storage/store.js';
import { openBotWorkspace } from '../dist/main/workspace/workspace.js';

async function withTempDir(run) {
  const root = mkdtempSync(path.join(tmpdir(), 'pikins-workspace-open-'));
  try { return await run(root); } finally { rmSync(root, { recursive: true, force: true }); }
}

test('a bot without a workspace returns false without invoking the opener', async () => {
  const bot = createBot('Unassigned');
  let calls = 0;
  assert.equal(await openBotWorkspace(bot, async () => { calls++; return ''; }), false);
  assert.equal(calls, 0);
});

test('opens exactly the selected per-bot project folder, not another bot or internal storage', async () => withTempDir(async root => {
  const firstFolder = path.join(root, 'first-project');
  const otherFolder = path.join(root, 'other-project');
  const internalFolder = path.join(root, 'app-data', 'agents');
  mkdirSync(firstFolder);
  mkdirSync(otherFolder);
  mkdirSync(internalFolder, { recursive: true });

  const first = createBot('First');
  const other = createBot('Other');
  first.workspace = firstFolder;
  other.workspace = otherFolder;
  const opened = [];
  assert.equal(await openBotWorkspace(first, async folder => { opened.push(folder); return ''; }), true);
  assert.deepEqual(opened, [firstFolder]);
  assert.notEqual(opened[0], other.workspace);
  assert.notEqual(opened[0], internalFolder);
}));

test('stale, file, and relative workspace paths are rejected before the opener runs', async () => withTempDir(async root => {
  const validDirectory = path.join(root, 'valid-project');
  const file = path.join(root, 'not-a-folder.txt');
  mkdirSync(validDirectory);
  writeFileSync(file, 'not a directory');
  const relativeDirectory = path.relative(process.cwd(), validDirectory);
  assert.ok(relativeDirectory && !path.isAbsolute(relativeDirectory), 'fixture path should be representable relatively');

  const paths = [path.join(root, 'removed-project'), file, relativeDirectory];
  let calls = 0;
  for (const workspace of paths) {
    const bot = createBot('Invalid workspace');
    bot.workspace = workspace;
    await assert.rejects(openBotWorkspace(bot, async () => { calls++; return ''; }), /Workspace folder is unavailable/);
  }
  assert.equal(calls, 0);
}));

test('opener failures are reported and rejected opener errors propagate unchanged', async () => withTempDir(async root => {
  const folder = path.join(root, 'project');
  mkdirSync(folder);
  const bot = createBot('Project');
  bot.workspace = folder;

  await assert.rejects(
    openBotWorkspace(bot, async () => 'OS refused the request'),
    /Could not open workspace: OS refused the request/,
  );
  const openerError = new Error('opener crashed');
  await assert.rejects(openBotWorkspace(bot, async () => { throw openerError; }), error => error === openerError);
}));
