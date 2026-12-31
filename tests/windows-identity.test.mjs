import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { WINDOWS_APP_ID, appUserModelId } from '../dist/shared/app/windows-identity.js';

const source = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

test('installed Windows identity continues to match the installer and existing shortcuts', () => {
  const manifest = JSON.parse(source('package.json'));
  assert.equal(WINDOWS_APP_ID, 'com.pikins.app');
  assert.equal(appUserModelId(true), manifest.build.appId);
  assert.equal(appUserModelId(true, false), 'com.pikins.app');
});

test('development Electron cannot register shortcuts under the installed app identity', () => {
  assert.equal(appUserModelId(false), 'com.pikins.app.dev');
  assert.notEqual(appUserModelId(false), appUserModelId(true));
});

test('both packaged and development smoke runs use a separate test identity', () => {
  assert.equal(appUserModelId(true, true), 'com.pikins.app.smoke');
  assert.equal(appUserModelId(false, true), 'com.pikins.app.smoke');
  assert.equal(new Set([appUserModelId(true), appUserModelId(false), appUserModelId(true, true)]).size, 3);
});

test('early startup and the full main entrypoint use the same identity policy', () => {
  for (const file of ['src/main/bootstrap.ts', 'src/main/main.ts']) {
    const code = source(file);
    assert.match(code, /import \{ appUserModelId \} from ['"]\.\.\/shared\/app\/windows-identity\.js['"]/);
    assert.match(code, /app\.setAppUserModelId\(appUserModelId\(app\.isPackaged,\s*smoke\)\)/);
    assert.doesNotMatch(code, /app\.setAppUserModelId\(['"]com\.pikins\.app['"]\)/);
  }
  const bootstrap = source('src/main/bootstrap.ts');
  assert.ok(bootstrap.indexOf('app.setAppUserModelId(') < bootstrap.indexOf('app.whenReady()'));
});
