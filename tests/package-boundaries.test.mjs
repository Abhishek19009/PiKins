import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertSafePackagePaths } from '../scripts/verify-package.mjs';

test('builder and public release allowlist use matching lowercase setup/portable artifact names',()=>{
  const pkg=JSON.parse(readFileSync(new URL('../package.json',import.meta.url))),release=JSON.parse(readFileSync(new URL('../distribution/release.json',import.meta.url)));
  assert.equal(pkg.build.artifactName,'${productName}-${version}-win-${arch}-portable.${ext}');
  assert.equal(pkg.build.nsis.artifactName,'${productName}-${version}-win-${arch}-setup.${ext}');
  assert.deepEqual(release.artifacts,['PiKins-{version}-win-x64-setup.exe','PiKins-{version}-win-x64-portable.zip','SHA256SUMS.txt']);
});

test('packaged runtime workers, dependencies and notices are allowed',()=>{
  assert.doesNotThrow(()=>assertSafePackagePaths(['/dist/main/storage/profile-worker.js','/dist/main/main.js','/node_modules/@esbuild/win32-x64/esbuild.exe','/node_modules/quickjs-wasi/LICENSE','/LICENSE','/THIRD_PARTY_NOTICES.txt','resources/app.asar','PiKins.exe']));
});
test('ignored cached native dependencies cannot enter the release through positive globs',()=>{
  for(const name of ['/.deployment-cache/release-0.1.1/portable/node_modules/@esbuild/win32-x64/esbuild.exe','/release/sqlite-validation/node_modules/runtime/addon.node'])assert.throws(()=>assertSafePackagePaths([name]),/forbidden entries/);
});
test('user profiles, credentials, private source and source maps are refused',()=>{
  for(const name of ['/pikins.sqlite','/pikins.sqlite-wal','/pikins.sqlite-shm','/pikins.json','/pikins.pre-sqlite.old.json','/pi/credentials.dpapi','/composio-key.dpapi','/koofr-password.dpapi','/telegram/connection.dpapi','/.git/config','/.pi/session.json','/src/main/storage/store.ts','/tests/fixture.mjs','/dist/main/main.js.map'])assert.throws(()=>assertSafePackagePaths([name]),/forbidden entries/);
});
test('Windows separators and path traversal cannot evade release boundaries',()=>{
  assert.throws(()=>assertSafePackagePaths(['.deployment-cache'+String.fromCharCode(92)+'private'+String.fromCharCode(92)+'addon.node']),/forbidden entries/);
  assert.throws(()=>assertSafePackagePaths(['../private.json']),/forbidden entries/);assert.throws(()=>assertSafePackagePaths(['C:/private.json']),/forbidden entries/);
});
