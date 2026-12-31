import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createWriteStream } from 'node:fs';
import { spawnSync } from 'node:child_process';
import yazl from 'yazl';
import { APP_RELEASE_REPO, APP_RELEASE_API, selectAppRelease, newerAppVersion, appChecksum, latestAppRelease, downloadAppRelease, unpackAppRelease, safeAppArchivePath } from '../dist/main/app/updates/app-release.js';
import { AppUpdater } from '../dist/main/app/updates/app-updater.js';
import { updateCardControls } from '../dist/shared/app/app-update.js';
import { acknowledgeAppUpdate, armAppUpdate } from '../dist/main/app/updates/app-update-install.js';

const bytes = Buffer.from('verified release fixture'), hash = createHash('sha256').update(bytes).digest('hex');
const fixture = (version = '0.1.1') => {
  const asset = name => ({ name, size: bytes.length, digest: `sha256:${hash}`, browser_download_url: `https://github.com/${APP_RELEASE_REPO}/releases/download/v${version}/${name}` });
  return { tag_name: `v${version}`, draft: false, prerelease: false, assets: [asset(`PiKins-${version}-win-x64-setup.exe`), asset(`PiKins-${version}-win-x64-portable.zip`), asset('SHA256SUMS.txt')] };
};
async function temporary(fn) { const directory = await mkdtemp(path.join(tmpdir(), 'pikins-update-test-')); try { await fn(directory); } finally { await rm(directory, { recursive: true, force: true }); } }
const response = value => new Response(value);
const fetchRelease = release => async url => response(url.endsWith('SHA256SUMS.txt') ? `${hash}  ${release.asset.name}\n` : bytes);

test('updater targets only public PiKins releases, installed EXE or portable ZIP and SHA256SUMS', () => {
  assert.equal(APP_RELEASE_API, 'https://api.github.com/repos/Abhishek19009/PiKins/releases/latest');
  assert.equal(selectAppRelease(fixture(), 'installed').asset.name, 'PiKins-0.1.1-win-x64-setup.exe');
  assert.equal(selectAppRelease(fixture(), 'portable').asset.name, 'PiKins-0.1.1-win-x64-portable.zip');
  for (const change of [{ draft: true }, { prerelease: true }, { tag_name: 'v0.1.2-beta' }, { tag_name: '../../evil' }, { assets: [] }]) assert.throws(() => selectAppRelease({ ...fixture(), ...change }, 'installed'));
  const bad = fixture(); bad.assets[0].browser_download_url = bad.assets[0].browser_download_url.replace('/PiKins/', '/PiKins-source/');
  assert.throws(() => selectAppRelease(bad, 'installed'), /Unexpected/);
  const duplicate = fixture(); duplicate.assets.push(duplicate.assets[0]); assert.throws(() => selectAppRelease(duplicate, 'installed'), /unique/);
  assert.throws(() => selectAppRelease(fixture(), 'unsupported'), /release build/);
});
test('lowercase setup/portable assets are preferred while exact historical release names remain compatible',()=>{
  const modern=fixture(),legacy={...modern,assets:modern.assets.map(asset=>({...asset,name:asset.name.replace('-setup.exe','-Setup.exe').replace('-portable.zip','.zip'),browser_download_url:asset.browser_download_url.replace('-setup.exe','-Setup.exe').replace('-portable.zip','.zip')}))};
  assert.equal(selectAppRelease(legacy,'installed').asset.name,'PiKins-0.1.1-win-x64-Setup.exe');
  assert.equal(selectAppRelease(legacy,'portable').asset.name,'PiKins-0.1.1-win-x64.zip');
  const both={...modern,assets:[...modern.assets,...legacy.assets.filter(asset=>asset.name!=='SHA256SUMS.txt')]};
  assert.equal(selectAppRelease(both,'installed').asset.name,'PiKins-0.1.1-win-x64-setup.exe');
  assert.equal(selectAppRelease(both,'portable').asset.name,'PiKins-0.1.1-win-x64-portable.zip');
  assert.throws(()=>selectAppRelease({...legacy,assets:[...legacy.assets,legacy.assets[1]]},'portable'),/unique/);
  legacy.assets[1].browser_download_url=legacy.assets[1].browser_download_url.replace('/PiKins/','/PiKins-source/');
  assert.throws(()=>selectAppRelease(legacy,'portable'),/Unexpected/);
});
test('only PiKins-named assets and the PiKins executable are accepted',()=>{
  const release=fixture();assert.equal(selectAppRelease(release,'portable').asset.name,'PiKins-0.1.1-win-x64-portable.zip');
  const unrelated={...release,assets:release.assets.map(asset=>({...asset,name:asset.name.replace(/^PiKins-/,'OtherApp-'),browser_download_url:asset.browser_download_url.replace(/PiKins-/,'OtherApp-')}))};
  assert.throws(()=>selectAppRelease(unrelated,'installed'),/missing/);
  assert.equal(safeAppArchivePath('PiKins.exe'),'PiKins.exe');assert.throws(()=>safeAppArchivePath('OtherApp.exe'),/Unexpected/);
});

test('numeric stable-version comparison never downgrades or installs an equal version', () => {
  assert.equal(newerAppVersion('0.1.10', '0.1.9'), true);
  assert.equal(newerAppVersion('1.0.0', '0.99.99'), true);
  assert.equal(newerAppVersion('0.1.0', '0.1.0'), false);
  assert.equal(newerAppVersion('0.1.0', '0.2.0'), false);
  for (const value of ['0.01.0', '0.1.0-beta', '1.2', '9007199254740992.0.0']) assert.throws(() => newerAppVersion(value, '0.1.0'));
});
test('actual lookup URL, HTTPS redirect allowlist and GitHub failures are enforced without credentials', async () => {
  const release = await latestAppRelease('portable', new AbortController().signal, async (url, options) => {
    assert.equal(url, APP_RELEASE_API); assert.equal(options.redirect, 'manual');
    assert.equal(options.headers.Authorization, undefined); return response(JSON.stringify(fixture()));
  }); assert.equal(release.version, '0.1.1');
  for (const target of ['http://github.com/evil', 'https://evil.example/payload', 'https://user:pass@github.com/asset', 'https://github.com:123/asset']) {
    await assert.rejects(latestAppRelease('portable', new AbortController().signal, async () => new Response(null, { status: 302, headers: { location: target } })), /location/);
  }
  await assert.rejects(latestAppRelease('installed', new AbortController().signal, async () => new Response(null, { status: 403 })), /limiting/);
  await assert.rejects(latestAppRelease('installed', new AbortController().signal, async () => new Response(null, { status: 404 })), /published/);
});
test('SHA-256 manifest requires exactly one checksum for the selected binary', () => {
  assert.equal(appChecksum(`${hash}  app.exe\n`, 'app.exe'), hash);
  for (const text of ['', `${hash}  other.exe`, `${hash}  app.exe\n${hash}  app.exe`, `${hash}  ../app.exe`, 'garbage']) assert.throws(() => appChecksum(text, 'app.exe'));
});
test('download streams verified bytes and removes corrupt, truncated or oversized staging files', () => temporary(async directory => {
  const release = selectAppRelease(fixture(), 'installed'), target = path.join(directory, 'download.exe'), progress = [];
  assert.equal(await downloadAppRelease(release, target, new AbortController().signal, value => progress.push(value), fetchRelease(release)), hash);
  assert.deepEqual(await readFile(target), bytes); assert.equal(progress.at(-1), 100); await rm(target);
  for (const body of [Buffer.from('corrupt'), Buffer.alloc(bytes.length, 0), Buffer.alloc(bytes.length + 1, 0)]) {
    await assert.rejects(downloadAppRelease(release, target, new AbortController().signal, () => {}, async url => response(url.endsWith('SHA256SUMS.txt') ? `${hash}  ${release.asset.name}` : body)), /size|verification/);
    await assert.rejects(readFile(target), /ENOENT/);
  }
  await assert.rejects(downloadAppRelease({ ...release, asset: { ...release.asset, digest: `sha256:${'b'.repeat(64)}` } }, target, new AbortController().signal, () => {}, fetchRelease(release)), /disagree/);
}));
async function zip(directory, entries) { const archive = new yazl.ZipFile(); for (const [name, content] of entries) archive.addBuffer(Buffer.from(content), name); archive.end(); const filename = path.join(directory, 'app.zip'); await pipeline(archive.outputStream, createWriteStream(filename)); return filename; }
test('portable archive accepts actual Electron layout and preserves unowned paths by rejection', () => temporary(async directory => {
  const stage = path.join(directory, 'stage'); await mkdir(stage);
  const entries = [['PiKins.exe', 'exe'], ['resources/app.asar', 'asar'], ['resources/app.asar.unpacked/module.node', 'native'], ['LICENSE.electron.txt', 'license'], ['chrome_100_percent.pak', 'chrome'], ['resources.pak', 'resources'], ['locales/en-US.pak', 'locale']];
  const files = await unpackAppRelease(await zip(directory, entries), stage, new AbortController().signal);
  assert.equal(files.length, entries.length); assert.equal(files.find(file => file.path === 'PiKins.exe').sha256, createHash('sha256').update('exe').digest('hex'));
  for (const name of ['../PiKins.exe', '/PiKins.exe', 'resources/../data', 'resources/C:stream', 'resources/con.txt', 'resources/foo. ', 'workspace/report.md', 'locales\\evil', 'resources/x\u0000y']) assert.throws(() => safeAppArchivePath(name));
}));
test('portable archive cannot promote missing app resources or case-colliding entries', () => temporary(async directory => {
  await assert.rejects(unpackAppRelease(await zip(directory, [['PiKins.exe', 'only exe']]), path.join(directory, 'a'), new AbortController().signal), /ENOENT|missing/);
  await assert.rejects(unpackAppRelease(await zip(directory, [['PiKins.exe', 'exe'], ['resources/app.asar', 'a'], ['resources/APP.asar', 'b']]), path.join(directory, 'b'), new AbortController().signal), /Duplicate/);
}));
function updater(overrides = {}) {
  const states = [], calls = { release: 0, prepare: 0, restart: 0, cleanup: 0 };
  const hooks = { version: '0.1.0', mode: 'portable', release: async () => { calls.release++; return selectAppRelease(fixture(), 'portable'); }, prepare: async (_release, _signal, progress) => { calls.prepare++; progress('downloading', 50); progress('verifying'); return { version: '0.1.1', cleanup: async () => { calls.cleanup++; } }; }, restart: async () => { calls.restart++; return true; }, changed: state => states.push(state), ...overrides };
  return { controller: new AppUpdater(hooks), calls, states };
}
test('one click verifies and restarts only newer versions, and viewing state never checks remotely', async () => {
  const { controller, calls, states } = updater(); assert.equal(calls.release, 0); controller.snapshot(); assert.equal(calls.release, 0);
  assert.equal((await controller.check()).phase, 'restarting'); assert.deepEqual(calls, { release: 1, prepare: 1, restart: 1, cleanup: 0 });
  assert.deepEqual(states.filter(state => state.percent !== undefined).map(state => state.percent), [0, 50]);
  for (const version of ['0.1.0', '0.0.9']) { const item = updater({ release: async () => selectAppRelease(fixture(version), 'portable') }); assert.equal((await item.controller.check()).phase, 'current'); assert.equal(item.calls.prepare, 0); assert.equal(item.calls.restart, 0); }
  const unsupported = updater({ mode: 'unsupported' }); await unsupported.controller.check(); assert.equal(unsupported.calls.release, 0);
});
test('busy apps retain verified staging; Restart & Install does not download again', async () => {
  let idle = false; const item = updater({ restart: async () => idle });
  assert.equal((await item.controller.check()).phase, 'ready'); assert.equal(item.controller.snapshot().staged, true);
  assert.equal(updateCardControls(item.controller.snapshot()).label, 'Restart & Install');
  idle = true; assert.equal((await item.controller.check()).phase, 'restarting'); assert.equal(item.calls.release, 1); assert.equal(item.calls.prepare, 1);
});
test('duplicate clicks share a single operation; failures are retryable and never restart', async () => {
  let release; const gate = new Promise(resolve => { release = resolve; });
  const item = updater({ prepare: async () => { await gate; throw new Error('SHA-256 verification failed'); } });
  const first = item.controller.check(), second = item.controller.check(); assert.equal(first, second); release();
  assert.equal((await first).phase, 'error'); assert.equal(item.calls.restart, 0); assert.equal(item.calls.release, 1);
  await item.controller.check(); assert.equal(item.calls.release, 2);
});
test('closing aborts a download and cleans unused staging; installation errors preserve verified staging for retry', async () => {
  const item = updater({ restart: async () => false }); await item.controller.check(); item.controller.dispose(); await new Promise(resolve => setImmediate(resolve)); assert.equal(item.calls.cleanup, 1);
  let signal; const downloading = updater({ release: async input => { signal = input; await new Promise(resolve => input.addEventListener('abort', resolve)); input.throwIfAborted(); } });
  const pending = downloading.controller.check(); downloading.controller.dispose(); await pending; assert.equal(signal.aborted, true); assert.equal(downloading.calls.restart, 0);
  const failed = updater({ restart: async () => { throw new Error('Worker could not start'); } }); const state = await failed.controller.check(); assert.equal(state.phase, 'error'); assert.equal(state.staged, true); assert.equal(updateCardControls(state).label, 'Restart & Install');
});
test('all update phases have accessible, duplicate-safe button states', () => {
  for (const phase of ['checking', 'downloading', 'verifying', 'restarting']) assert.equal(updateCardControls({ phase, mode: 'installed', staged: true }).disabled, true);
  assert.equal(updateCardControls({ phase: 'idle', mode: 'unsupported', staged: false }).disabled, true);
  assert.deepEqual(updateCardControls({ phase: 'current', mode: 'portable', staged: false }), { label: 'Check for Updates', disabled: false, busy: false });
});
test('successful-start acknowledgment requires the pending target version and an existing update plan', () => temporary(async directory => {
  const nonce = '00000000-0000-0000-0000-000000000001', work = path.join(tmpdir(), `pikins-update-${nonce}`);
  try { await mkdir(work); await writeFile(path.join(work, 'plan.json'), '{}'); await writeFile(path.join(directory, '.app-update-pending.json'), JSON.stringify({ nonce, version: '0.1.1' }));
    await acknowledgeAppUpdate(directory, '0.1.0'); await assert.rejects(readFile(path.join(work, 'started.json')), /ENOENT/);
    await acknowledgeAppUpdate(directory, '0.1.1'); assert.equal(JSON.parse(await readFile(path.join(work, 'started.json'))).version, '0.1.1');
  } finally { await rm(work, { recursive: true, force: true }); }
}));
test('worker refuses an unrelated process before any handoff, cleans pending metadata and leaves the app intact', { skip: process.platform !== 'win32' }, () => temporary(async directory => {
  const nonce = randomUUID(), work = path.join(tmpdir(), `pikins-update-${nonce}`), payload = path.join(work, 'PiKins-0.1.1-win-x64-setup.exe');
  await mkdir(work);
  try {
    await writeFile(payload, bytes); await writeFile(path.join(directory, 'PiKins.exe'), 'untouched fixture');
    await writeFile(path.join(work, 'update.ps1'), await readFile('dist/main/app-update-worker.ps1'));
    await writeFile(path.join(work, 'launch.ps1'), await readFile('dist/main/app-update-launcher.ps1'));
    const plan = { nonce, version: '0.1.1', mode: 'installed', parent: process.pid, directory, profile: directory, payload, sha256: hash, files: [], elevate: false };
    await writeFile(path.join(work, 'plan.json'), JSON.stringify(plan));
    await assert.rejects(armAppUpdate({ version: '0.1.1', work, plan, cleanup: async () => {} }), /Invalid app process|validate|ready/);
    assert.equal(await readFile(path.join(directory, 'PiKins.exe'), 'utf8'), 'untouched fixture');
    await assert.rejects(readFile(path.join(directory, '.app-update-pending.json')), /ENOENT/);
    await assert.rejects(readFile(path.join(work, 'ready.json')), /ENOENT/);
  } finally { await rm(work, { recursive: true, force: true }); }
}));
test('Windows worker parses and portable promotion/rollback preserve sibling documents', { skip: process.platform !== 'win32' }, () => temporary(async directory => {
  const worker = path.resolve('dist/main/app-update-worker.ps1'), stage = path.join(directory, 'stage'); await mkdir(stage);
  await writeFile(path.join(directory, 'PiKins.exe'), 'old'); await writeFile(path.join(directory, 'personal.txt'), 'keep'); await writeFile(path.join(stage, 'PiKins.exe'), 'new');
  const script = path.join(directory, 'check.ps1');
  await writeFile(script, `$ErrorActionPreference='Stop'\n$tokens=$null;$errors=$null;[Management.Automation.Language.Parser]::ParseFile('${worker.replace(/'/g, "''")}',[ref]$tokens,[ref]$errors)|Out-Null;if($errors.Count){throw $errors[0]}\n. '${worker.replace(/'/g, "''")}' -LibraryOnly\n$job=@{directory=$PSScriptRoot;stage=(Join-Path $PSScriptRoot 'stage');nonce='fixture';files=@(@{path='PiKins.exe'})}\n$j=Install-PortableFiles $job\nif((Get-Content -LiteralPath (Join-Path $PSScriptRoot 'PiKins.exe') -Raw)-ne 'new'){throw 'not promoted'}\nRestore-PortableFiles $job $j\nRestore-PortableFiles $job $j\nif((Get-Content -LiteralPath (Join-Path $PSScriptRoot 'PiKins.exe') -Raw)-ne 'old'){throw 'not restored'}\nif((Get-Content -LiteralPath (Join-Path $PSScriptRoot 'personal.txt') -Raw)-ne 'keep'){throw 'sibling changed'}\nRemove-Item -LiteralPath $j.backup -Recurse -Force\nSet-Content -LiteralPath (Join-Path $job.stage 'PiKins.exe') -Value 'new' -NoNewline\nNew-Item -ItemType Directory -Path (Join-Path $PSScriptRoot 'resources')|Out-Null\nSet-Content -LiteralPath (Join-Path $PSScriptRoot 'resources/app.asar') -Value 'old-asar' -NoNewline\nNew-Item -ItemType Directory -Path (Join-Path $job.stage 'resources')|Out-Null\nSet-Content -LiteralPath (Join-Path $job.stage 'resources/app.asar') -Value 'new-asar' -NoNewline\n$job.files+=@{path='resources/app.asar'}\nfunction Move-UpdatePath($Source,$Destination){if($Source -eq (Join-Path $job.stage 'resources')){throw 'simulated promotion failure'};Move-Item -LiteralPath $Source -Destination $Destination}\ntry{Install-PortableFiles $job|Out-Null;throw 'Expected promotion failure'}catch{if($_.Exception.Message -ne 'simulated promotion failure'){throw}}\nif((Get-Content -LiteralPath (Join-Path $PSScriptRoot 'PiKins.exe') -Raw)-ne 'old'){throw 'failed-update exe not restored'}\nif((Get-Content -LiteralPath (Join-Path $PSScriptRoot 'resources/app.asar') -Raw)-ne 'old-asar'){throw 'failed-update resources not restored'}\nif((Get-Content -LiteralPath (Join-Path $PSScriptRoot 'personal.txt') -Raw)-ne 'keep'){throw 'failed-update sibling changed'}\nWrite-Output 'PROMOTION_AND_ROLLBACK_OK'\n`);
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { encoding: 'utf8', timeout: 30_000 }); assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /PROMOTION_AND_ROLLBACK_OK/);
  assert.equal(await readFile(path.join(directory, 'PiKins.exe'), 'utf8'), 'old');
  assert.equal(await readFile(path.join(directory, 'resources/app.asar'), 'utf8'), 'old-asar');
  assert.equal(await readFile(path.join(directory, 'personal.txt'), 'utf8'), 'keep');
}));
