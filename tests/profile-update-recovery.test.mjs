import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { declareProfileCompatibility, PROFILE_COMPATIBILITY_FILE, PROFILE_COMPATIBILITY } from '../dist/main/storage/profile-compatibility.js';
import { Store } from '../dist/main/storage/store.js';
async function temporary(work) { const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-profile-rollback-')); try { await work(root); } finally { rmSync(root, { recursive: true, force: true }); } }
const quote = value => value.replace(/'/g, "''");
function powershell(root, source) {
  const script = path.join(root, 'fixture.ps1'); writeFileSync(script, `$ErrorActionPreference='Stop'\n. '${quote(path.resolve('dist/main/app-update-worker.ps1'))}' -LibraryOnly\n${source}\n`);
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { encoding: 'utf8', timeout: 30000 });
  assert.equal(result.status, 0, result.stderr + result.stdout); return result.stdout;
}
function setup(root, declared = false) {
  const directory = path.join(root, 'app'), profile = path.join(root, 'profile'), stage = path.join(directory, '.pikins-update-stage-fixture');
  mkdirSync(stage, { recursive: true }); mkdirSync(profile);
  writeFileSync(path.join(directory, 'PiKins.exe'), 'OLD VERSION'); writeFileSync(path.join(stage, 'PiKins.exe'), 'NEW VERSION');
  writeFileSync(path.join(directory, 'notes.txt'), 'unowned work');
  const legacy = { version: 1, bots: [{ id: '12345678-1234-1234-1234-123456789abc', name: 'Saved conversation owner', role: 'chief', color: '#123456', instructions: '', memory: ['retained'], workspace: null, modelKey: null, thinking: null, sessionFile: null, summary: 'previous work', updatedAt: 1, browserUrl: '' }], routines: [], approvals: [], handoffs: [], activeBotId: '12345678-1234-1234-1234-123456789abc' };
  writeFileSync(path.join(profile, 'pikins.json'), JSON.stringify(legacy)); if (declared) declareProfileCompatibility(profile);
  const job = { directory, profile, stage, nonce: '00000000-0000-0000-0000-000000000123', version: '0.1.3', payload: path.join(root, 'payload.zip'), files: [{ path: 'PiKins.exe' }] };
  writeFileSync(path.join(root, 'plan.json'), JSON.stringify(job)); return { directory, profile, job };
}

test('compatibility declaration is write-ahead, stable, and refuses future/corrupt formats without modifying recovery data', () => temporary(async root => {
  const profile = path.join(root, 'profile'); mkdirSync(profile); writeFileSync(path.join(profile, 'pikins.json'), 'original');
  declareProfileCompatibility(profile); const file = path.join(profile, PROFILE_COMPATIBILITY_FILE), original = readFileSync(file);
  assert.equal(JSON.parse(original).format, PROFILE_COMPATIBILITY); declareProfileCompatibility(profile); assert.deepEqual(readFileSync(file), original);
  for (const value of ['not JSON', JSON.stringify({ protocol: 1, format: 'future-incompatible' })]) {
    writeFileSync(file, value); assert.throws(() => declareProfileCompatibility(profile)); assert.equal(readFileSync(file, 'utf8'), value); assert.equal(readFileSync(path.join(profile, 'pikins.json'), 'utf8'), 'original');
  }
}));

for(const format of ['sqlite-v1-transcript-v1','sqlite-v1-transcript-v2-composio-key-v1'])test(`prior ${format} contract upgrades before summary migration without rewriting other saved data`,()=>temporary(async root=>{
  const profile=path.join(root,'profile');mkdirSync(profile);const file=path.join(profile,PROFILE_COMPATIBILITY_FILE);
  writeFileSync(file,JSON.stringify({protocol:1,format}));writeFileSync(path.join(profile,'saved.txt'),'KEEP');
  declareProfileCompatibility(profile);assert.equal(JSON.parse(readFileSync(file,'utf8')).format,PROFILE_COMPATIBILITY);assert.equal(readFileSync(path.join(profile,'saved.txt'),'utf8'),'KEEP');
}));

test('portable rollback refuses old binaries after actual legacy-to-SQLite migration and retains both recovery copies', { skip: process.platform !== 'win32' }, () => temporary(async root => {
  const { directory, profile, job } = setup(root);
  powershell(root, `$job=Get-Content '${quote(path.join(root, 'plan.json'))}' -Raw|ConvertFrom-Json\nInstall-PortableFiles $job|Out-Null`);
  declareProfileCompatibility(profile); const store = new Store(profile); await store.close();
  assert.ok(existsSync(path.join(profile, 'pikins.sqlite'))); assert.ok(existsSync(path.join(profile, 'pikins.pre-sqlite.json')));
  const output = powershell(root, `$job=Get-Content '${quote(path.join(root, 'plan.json'))}' -Raw|ConvertFrom-Json\n$j=Get-Content (Join-Path $job.directory ('.pikins-update-backup-'+$job.nonce+'/journal.json')) -Raw|ConvertFrom-Json\ntry{Restore-PortableFiles $job $j;throw 'Expected blocked rollback'}catch{if($_.Exception.Message -notlike 'Profile compatibility changed*'){throw};Write-Output 'INCOMPATIBLE_ROLLBACK_BLOCKED'}`);
  assert.match(output, /INCOMPATIBLE_ROLLBACK_BLOCKED/); assert.equal(readFileSync(path.join(directory, 'PiKins.exe'), 'utf8'), 'NEW VERSION');
  assert.equal(readFileSync(path.join(directory, '.pikins-update-backup-' + job.nonce, 'PiKins.exe'), 'utf8'), 'OLD VERSION');
  const reopened = new Store(profile); assert.equal(reopened.data.bots[0].name, 'Saved conversation owner'); assert.deepEqual(reopened.data.bots[0].memory, ['retained']); await reopened.close();
  assert.equal(readFileSync(path.join(directory, 'notes.txt'), 'utf8'), 'unowned work');
}));

test('failed startup with unchanged compatibility rolls binaries back idempotently and does not restore stale profile data', { skip: process.platform !== 'win32' }, () => temporary(async root => {
  const { directory, profile } = setup(root, true);
  powershell(root, `$job=Get-Content '${quote(path.join(root, 'plan.json'))}' -Raw|ConvertFrom-Json\n$j=Install-PortableFiles $job\n[IO.File]::WriteAllText((Join-Path $job.profile 'new-work.txt'),'retained newer data')\nRestore-PortableFiles $job $j\nRestore-PortableFiles $job $j`);
  assert.equal(readFileSync(path.join(directory, 'PiKins.exe'), 'utf8'), 'OLD VERSION');
  assert.equal(readFileSync(path.join(profile, 'new-work.txt'), 'utf8'), 'retained newer data'); assert.equal(readFileSync(path.join(directory, 'notes.txt'), 'utf8'), 'unowned work');
}));

test('manual recovery refuses a previously acknowledged update and preserves newer user work', { skip: process.platform !== 'win32' }, () => temporary(async root => {
  const { directory, job } = setup(root, true);
  powershell(root, `$job=Get-Content '${quote(path.join(root, 'plan.json'))}' -Raw|ConvertFrom-Json\nInstall-PortableFiles $job|Out-Null`);
  writeFileSync(path.join(root, 'started.json'), JSON.stringify({ nonce: job.nonce, version: job.version }));
  powershell(root, `$job=Get-Content '${quote(path.join(root, 'plan.json'))}' -Raw|ConvertFrom-Json\n$j=Get-Content (Join-Path $job.directory ('.pikins-update-backup-'+$job.nonce+'/journal.json')) -Raw|ConvertFrom-Json\ntry{Restore-PortableFiles $job $j;throw 'Expected blocked recovery'}catch{if($_.Exception.Message -notlike 'Startup was already acknowledged*'){throw}}`);
  assert.equal(readFileSync(path.join(directory, 'PiKins.exe'), 'utf8'), 'NEW VERSION');
}));
