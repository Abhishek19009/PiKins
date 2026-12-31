import electron from 'electron';
import asar from '@electron/asar';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile, link, copyFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { acquireSmokeLock } from './smoke-lock.mjs';
import { Store } from '../dist/main/storage/store.js';
import { declareProfileCompatibility, PROFILE_COMPATIBILITY_FILE } from '../dist/main/storage/profile-compatibility.js';

if (process.platform !== 'win32') throw new Error('Packaged portable recovery smoke requires Windows.');
const releaseDesktop = acquireSmokeLock();
const root = await mkdtemp(path.join(tmpdir(), 'pikins-packaged-profile-smoke-'));
const storeModule = JSON.stringify(pathToFileURL(path.resolve('dist/main/storage/store.js')).href);
const compatibilityModule = JSON.stringify(pathToFileURL(path.resolve('dist/main/storage/profile-compatibility.js')).href);
const acknowledgmentModule = JSON.stringify(pathToFileURL(path.resolve('dist/main/app/updates/app-update-install.js')).href);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, label, milliseconds = 25000) {
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) { const value = await read(); if (value) return value; await pause(50); }
  throw new Error(`Timed out waiting for ${label}`);
}
async function json(file) { try { return JSON.parse(await readFile(file, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return undefined; throw error; } }
async function packageFixture(directory, version, entry) {
  const source = await mkdtemp(path.join(root, 'asar-source-')); await mkdir(path.join(directory, 'resources'), { recursive: true });
  await writeFile(path.join(source, 'package.json'), JSON.stringify({ name: 'pikins-recovery-fixture', version, main: 'main.cjs' }));
  await writeFile(path.join(source, 'main.cjs'), entry);
  await asar.createPackage(source, path.join(directory, 'resources', 'app.asar'));
  await rm(source, { recursive: true });
}
async function nativeRuntime(directory) {
  await mkdir(directory, { recursive: true });
  for (const entry of await readdir(path.dirname(electron), { withFileTypes: true })) if (entry.isFile()) {
    const destination = path.join(directory, entry.name === 'electron.exe' ? 'PiKins.exe' : entry.name), source = path.join(path.dirname(electron), entry.name);
    try { await link(source, destination); } catch { await copyFile(source, destination); }
  }
}
const running = [];
async function runCase(mode) {
  const directory = path.join(root, mode), profile = path.join(directory, 'profile'), application = path.join(directory, 'app');
  await mkdir(profile, { recursive: true }); await nativeRuntime(application);
  const owner = { id: randomUUID(), name: 'Retained owner', role: 'chief', color: '#123456', instructions: '', memory: ['retained'], workspace: null, modelKey: null, thinking: null, sessionFile: null, summary: 'saved work', updatedAt: 1, browserUrl: '' };
  await writeFile(path.join(profile, 'pikins.json'), JSON.stringify({ version: 1, bots: [owner], routines: [], approvals: [], handoffs: [], activeBotId: owner.id }));
  if (mode !== 'migrated-failure') { declareProfileCompatibility(profile); const store = new Store(profile); await store.close(); }
  if (mode === 'contract-upgrade-failure') await writeFile(path.join(profile,PROFILE_COMPATIBILITY_FILE),JSON.stringify({protocol:1,format:'sqlite-v1-transcript-v1'}));
  const common = `const {app}=require('electron'),fs=require('node:fs'),path=require('node:path');const root=${JSON.stringify(directory)},profile=${JSON.stringify(profile)};app.setPath('userData',profile);`;
  const oldRead = mode === 'migrated-failure' ? "const data=JSON.parse(fs.readFileSync(path.join(profile,'pikins.json'),'utf8'));" : `const {Store}=await import(${storeModule});const store=new Store(profile);const data=store.data;await store.close();`;
  await packageFixture(application, mode === 'migrated-failure' ? '0.1.1' : '0.1.2', `${common}app.whenReady().then(async()=>{${oldRead}const file=path.join(root,'old-launches.json');const launches=fs.existsSync(file)?JSON.parse(fs.readFileSync(file)):[];launches.push({pid:process.pid,name:data.bots[0].name,summary:data.bots[0].summary});fs.writeFileSync(file,JSON.stringify(launches));let arming=false;setInterval(()=>{if(fs.existsSync(path.join(root,'close-old'))){app.quit();return;}const request=path.join(root,'arm-request.json');if(!arming&&!fs.existsSync(path.join(root,'armed.json'))&&fs.existsSync(request)){arming=true;void(async()=>{const {armAppUpdate}=await import(${acknowledgmentModule});const prepared=JSON.parse(fs.readFileSync(request,'utf8'));prepared.plan.parent=process.pid;fs.writeFileSync(path.join(prepared.work,'plan.json'),JSON.stringify(prepared.plan));const armed=await armAppUpdate(prepared);if(prepared.cancel)await armed.cancel();fs.writeFileSync(path.join(root,'armed.json'),'true');app.quit();})().catch(e=>{console.error(e);fs.writeFileSync(path.join(root,'arm-error.json'),JSON.stringify({message:e.message}));app.exit(1);});}},25);}).catch(e=>{console.error(e);app.exit(1);});`);
  const nonce = randomUUID(), work = path.join(tmpdir(), `pikins-update-${nonce}`), stage = path.join(application, `.pikins-update-stage-${nonce}`);
  await mkdir(work); await mkdir(stage); await copyFile(path.join(application, 'PiKins.exe'), path.join(stage, 'PiKins.exe'));
  const success = mode === 'acknowledged-success';
  await packageFixture(stage, '0.1.3', `${common}app.whenReady().then(async()=>{const {declareProfileCompatibility}=await import(${compatibilityModule});declareProfileCompatibility(profile);const {Store}=await import(${storeModule});const store=new Store(profile);await store.updateBot(${JSON.stringify(owner.id)},b=>{b.summary='new work retained';});await store.close();fs.writeFileSync(path.join(root,'new-started.json'),JSON.stringify({pid:process.pid}));${success ? `const {acknowledgeAppUpdate}=await import(${acknowledgmentModule});await acknowledgeAppUpdate(profile,'0.1.3');setInterval(()=>{if(fs.existsSync(path.join(root,'close-new')))app.quit();},25);` : "app.exit(1);"}}).catch(e=>{console.error(e);app.exit(1);});`);
  const payload = path.join(work, 'PiKins-0.1.3-win-x64-portable.zip'); await writeFile(payload, 'offline verified fixture payload');
  const files = [];
  for (const filename of ['PiKins.exe', 'resources/app.asar']) files.push({ path: filename, size: (await stat(path.join(stage, filename))).size, sha256: createHash('sha256').update(await readFile(path.join(stage, filename))).digest('hex') });
  await copyFile('dist/main/app-update-worker.ps1', path.join(work, 'update.ps1'));
  await copyFile('dist/main/app-update-launcher.ps1', path.join(work, 'launch.ps1'));
  const old = spawn(path.join(application, 'PiKins.exe'), [], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); running.push(old);
  let logs = ''; for (const stream of [old.stdout, old.stderr]) stream.on('data', data => { logs = (logs + data.toString()).slice(-4000); });
  try {
    await until(() => json(path.join(directory, 'old-launches.json')), 'old packaged fixture readiness');
    const plan = { nonce, mode: 'portable', version: '0.1.3', parent: old.pid, directory: application, profile, stage, payload, sha256: createHash('sha256').update(await readFile(payload)).digest('hex'), files, elevate: false };
    await writeFile(path.join(work, 'plan.json'), JSON.stringify(plan));
    await writeFile(path.join(directory, 'arm-request.json'), JSON.stringify({work,plan,version:'0.1.3',cancel:mode==='canceled-handoff'}));
    await until(async()=>{const failure=await json(path.join(directory,'arm-error.json'));if(failure)throw new Error(failure.message);return json(path.join(directory,'armed.json'));},'old app handoff and exit');
    const result = mode==='canceled-handoff'?await until(()=>json(path.join(work,'canceled.json')),'durable worker cancellation'):await until(() => json(path.join(profile, '.app-update-result.json')), 'portable worker result');
    const packagedVersion = JSON.parse(asar.extractFile(path.join(application, 'resources', 'app.asar'), 'package.json')).version;
    if(mode==='canceled-handoff'){
      if(packagedVersion!=='0.1.2'||await json(path.join(directory,'new-started.json'))||(await json(path.join(directory,'old-launches.json'))).length!==1)throw new Error('Canceled handoff replaced or relaunched app files.');
    } else if (mode === 'migrated-failure' || mode === 'contract-upgrade-failure') {
      if (result.ok !== false || !result.message.includes('Profile compatibility changed') || packagedVersion !== '0.1.3') throw new Error('Incompatible rollback was not blocked.');
      const previous = path.join(application, `.pikins-update-backup-${nonce}`, 'resources', 'app.asar');
      if (JSON.parse(asar.extractFile(previous, 'package.json')).version !== (mode==='migrated-failure'?'0.1.1':'0.1.2')) throw new Error('Old packaged recovery copy was lost.');
      if ((await json(path.join(directory, 'old-launches.json'))).length !== 1) throw new Error('Incompatible old version was relaunched.');
      if (!(await json(path.join(profile, 'pikins.pre-sqlite.json'))).bots.some(bot => bot.id === owner.id)) throw new Error('Legacy recovery data was lost.');
    } else if (mode === 'compatible-failure') {
      if (result.ok !== false || packagedVersion !== '0.1.2') throw new Error('Compatible rollback did not restore the previous executable package.');
      const launches = await until(async () => { const values = await json(path.join(directory, 'old-launches.json')); return values?.length === 2 && values; }, 'compatible old package restart');
      if (launches[1].summary !== 'new work retained') throw new Error('Rollback replaced newer profile work.');
    } else if (result.ok !== true || packagedVersion !== '0.1.3') throw new Error('Successful startup acknowledgment was rejected.');
    const store = new Store(profile); try { if (store.data.bots[0].name !== owner.name || store.data.bots[0].summary !== (mode==='canceled-handoff'?'saved work':'new work retained')) throw new Error('Saved data is not accessible.'); } finally { await store.close(); }
    console.log('PIKINS_PACKAGED_PROFILE_RECOVERY_OK', mode);
  } catch (error) {
    const failure = await json(path.join(profile, '.app-update-result.json'));
    const ready=await json(path.join(work,'ready.json'));const probe=ready?.pid?spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',`Get-Process -Id ${ready.pid} -ErrorAction SilentlyContinue|Select-Object Id,Path|ConvertTo-Json`],{encoding:'utf8',timeout:5000}).stdout:'';
    throw new Error(`${mode}: ${error.message}\n${failure?.message ?? ''}\nworker=${probe};old exit=${old.exitCode}; new=${JSON.stringify(await json(path.join(directory,'new-started.json')))}; ready=${JSON.stringify(await json(path.join(work,'ready.json')))}\n${logs}`, { cause: error });
  }
  finally {
    await writeFile(path.join(directory, 'close-new'), ''); await writeFile(path.join(directory, 'close-old'), '');
    await pause(600);
    const ready=await json(path.join(work,'ready.json'));
    if(ready?.pid){const needle=work.replace(/'/g,"''");spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',`$p=Get-CimInstance Win32_Process -Filter 'ProcessId = ${Number(ready.pid)}';if($p -and $p.CommandLine.Contains('${needle}')){Stop-Process -Id $p.ProcessId -Force}`],{windowsHide:true,stdio:'ignore',timeout:10000});}
    if(process.env.PIKINS_KEEP_UPDATE_FIXTURES!=='1')await rm(work, { recursive: true, force: true });
  }
}
try { for (const mode of ['migrated-failure', 'contract-upgrade-failure', 'compatible-failure', 'acknowledged-success', 'canceled-handoff']) await runCase(mode); }
finally {
  for (const child of running) if (child.exitCode === null && child.signalCode === null) child.kill();
  await pause(500); if(process.env.PIKINS_KEEP_UPDATE_FIXTURES==='1')console.log('FIXTURE_ROOT',root);else await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); releaseDesktop();
}
