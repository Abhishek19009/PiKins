import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { acquireSmokeLock } from '../scripts/smoke-lock.mjs';
import { smokeTimeout } from '../scripts/smoke-timeout.mjs';

test('only the aggregate packaged UI suite receives the measured three-minute watchdog', () => {
  assert.equal(smokeTimeout({ packaged: true, ui: true }), 180000);
  assert.equal(smokeTimeout({ ui: true }), 180000);
  assert.equal(smokeTimeout({ history: true }), 120000);
  assert.equal(smokeTimeout({ packaged: true, features: true }), 120000);
  assert.equal(smokeTimeout({ marimoLive: true }), 300000);
  assert.equal(smokeTimeout({ marimo: true }), 120000);
  assert.equal(smokeTimeout({ live: true }), 120000);
  assert.equal(smokeTimeout({ composio: true }), 90000);
  assert.equal(smokeTimeout({ docfoo: true }), 90000);
  assert.equal(smokeTimeout({ packaged: true }), 60000);
});

function fixture(work) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-smoke-lock-test-'));
  try { work(path.join(root, 'desktop.lock')); }
  finally { rmSync(root, { recursive: true, force: true }); }
}

test('desktop smoke lock refuses overlap without changing the active owner', () => fixture(directory => {
  const release = acquireSmokeLock(directory), owner = readFileSync(path.join(directory, 'owner.json'), 'utf8');
  assert.equal(JSON.parse(owner).pid, process.pid);
  assert.throws(() => acquireSmokeLock(directory), /Run smoke checks serially/);
  assert.equal(readFileSync(path.join(directory, 'owner.json'), 'utf8'), owner);
  release(); assert.equal(existsSync(directory), false);
}));

test('desktop lock release is idempotent and cannot remove a later runner', () => fixture(directory => {
  const first = acquireSmokeLock(directory); first(); first();
  const second = acquireSmokeLock(directory); first(); assert.equal(existsSync(directory), true);
  second(); assert.equal(existsSync(directory), false);
}));

test('crashed or initializing owners are never silently evicted', () => fixture(directory => {
  mkdirSync(directory); assert.throws(() => acquireSmokeLock(directory), /PID unknown/);
  writeFileSync(path.join(directory, 'owner.json'), JSON.stringify({ pid: 99999999 }));
  assert.throws(() => acquireSmokeLock(directory), /confirming its Node\/Electron processes have stopped/);
  assert.equal(JSON.parse(readFileSync(path.join(directory, 'owner.json'), 'utf8')).pid, 99999999);
}));

test('an obsolete exit handler leaves an independently replaced lock untouched', () => fixture(directory => {
  const release = acquireSmokeLock(directory);
  const owner = JSON.stringify({ pid: process.pid, id: 'replacement' });
  writeFileSync(path.join(directory, 'owner.json'), owner);
  release(); assert.equal(readFileSync(path.join(directory, 'owner.json'), 'utf8'), owner);
}));
