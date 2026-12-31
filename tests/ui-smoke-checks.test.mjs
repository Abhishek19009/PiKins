import test from 'node:test';
import assert from 'node:assert/strict';
import { uiSmokeChecksPassed } from '../dist/main/smoke/ui-smoke-checks.js';

test('UI checks report a physical-keyboard skip separately from a successful diagnostic', () => {
  assert.equal(uiSmokeChecksPassed({ speechInput: true, speechPhysicalRelease: true }), true);
  assert.equal(uiSmokeChecksPassed({ speechInput: true, speechPhysicalRelease: 'skipped' }), true);
  assert.equal(uiSmokeChecksPassed({ speechInput: true, speechPhysicalRelease: false }), false);
});

test('optional keyboard status cannot hide failed, skipped or malformed required UI checks', () => {
  for (const checks of [
    {},
    { speechInput: false, speechPhysicalRelease: 'skipped' },
    { speechInput: 'skipped', speechPhysicalRelease: 'skipped' },
    { speechInput: 'true', speechPhysicalRelease: true },
    { speechInput: true, speechPhysicalRelease: 'not-run' },
  ]) assert.equal(uiSmokeChecksPassed(checks), false, JSON.stringify(checks));
});
