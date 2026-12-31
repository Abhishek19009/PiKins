import test from 'node:test';
import assert from 'node:assert/strict';
import { StartupReadiness } from '../dist/main/app/startup-readiness.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
test('initial snapshot waiters do not render before delayed core/update readiness', async () => {
  const readiness = new StartupReadiness(), snapshots = [];
  const first = readiness.wait().then(() => snapshots.push('first'));
  const second = readiness.wait().then(() => snapshots.push('second'));
  await tick(); assert.deepEqual(snapshots, []);
  readiness.complete(); await Promise.all([first, second]);
  assert.deepEqual(snapshots, ['first', 'second']);
});
test('views requested after readiness resolve immediately and completion is idempotent', async () => {
  const readiness = new StartupReadiness(); readiness.complete(); readiness.complete();
  await readiness.wait(); readiness.fail(new Error('Late failure cannot revoke completed startup'));
  await readiness.wait();
});
test('failed initialization releases pending and future view requests with the original failure', async () => {
  const readiness = new StartupReadiness(), failure = new Error('Mandatory initialization failed');
  const first = assert.rejects(readiness.wait(), error => error === failure);
  readiness.fail(failure); await first;
  readiness.complete(); await assert.rejects(readiness.wait(), error => error === failure);
});
test('a startup failure without renderer waiters does not leave an unhandled rejection', async () => {
  const readiness = new StartupReadiness(); readiness.fail(new Error('Early failure')); await tick();
});
