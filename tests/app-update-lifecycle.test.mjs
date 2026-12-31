import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import electron from 'electron';

test('update teardown saves sessions, preserves plugins and notebooks, and does not shut down if saving fails', () => {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(electron, ['dist/main/smoke/app-update-lifecycle-smoke.js'], { env, encoding: 'utf8', timeout: 60_000, windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /PIKINS_UPDATE_LIFECYCLE_OK/);
});
