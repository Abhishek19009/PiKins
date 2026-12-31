import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import electron from 'electron';

test('native Electron close hides, drafts/background timers survive, tray reopen restores and Quit shuts down', () => {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(electron, ['dist/main/smoke/app-tray-smoke.js'], { env, encoding: 'utf8', timeout: 30_000, windowsHide: true });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /PIKINS_TRAY_OK/);
});
