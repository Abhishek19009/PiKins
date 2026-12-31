import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { Store, createBot, closeStores, profileText, writeProfile, settleProfiles, blockWrites, unblockWrites } from './profile-fixture.mjs';
import { Docfoo } from '../dist/main/docfoo/docfoo.js';
import { DocfooReplays } from '../dist/main/docfoo/docfoo-replays.js';
import { collectBackup, prepareBackupContent } from '../dist/main/backup/backup-content.js';
import { installRestore, recoverRestore, finishRestore } from '../dist/main/backup/backup-restore.js';
import { replayFixture } from './fixtures/docfoo-replay.mjs';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
async function fixture(fn) { const root = mkdtempSync(path.join(os.tmpdir(),'pikins-replay-backup-')); try { await fn(root); } finally { await closeStores(root);rmSync(root,{recursive:true,force:true}); } }
async function seed(root) {
  const store = new Store(root), id = randomUUID(), files = new DocfooReplays(root);
  const query = {id,query:'Question',library:'',scope:'paper',createdAt:1,status:'done',result:{answer:'Original answer.',model:'fixture',citations:[],figures:[]},replay:files.write(id,'paper',replayFixture())};
  store.data.docfoo.queries.push(query); await store.save(); return {store,query,files,rel:`docfoo-replays/${id}.json`};
}
function editStaged(stage, rel, transform) {
  const file = path.join(stage,rel), value = JSON.parse(readFileSync(file)); transform(value); const bytes = Buffer.from(JSON.stringify(value)); writeFileSync(file,bytes);
  const manifest = JSON.parse(readFileSync(path.join(stage,'manifest.json'))), entry = manifest.files.find(f=>f.path===rel); entry.bytes = bytes.length; entry.sha256 = hash(bytes); writeFileSync(path.join(stage,'manifest.json'),JSON.stringify(manifest)); return bytes;
}

test('original replay artifacts round-trip backups and work without a reconnected library',()=>fixture(async root=>{
  const {query,rel} = await seed(root), stage = path.join(root,'stage'), target = path.join(root,'other-machine');
  const manifest = collectBackup(root,stage); assert.ok(manifest.files.some(f=>f.path===rel));
  assert.ok(!readFileSync(path.join(stage,'pikins.json'),'utf8').includes('fixture-original-build'));
  prepareBackupContent(stage,target); assert.ok(existsSync(path.join(stage,'docfoo-replays')));
  const docfoo = new Docfoo(new Store(stage),()=>{}); try { assert.deepEqual(docfoo.replay(query.id),replayFixture()); } finally { await docfoo.shutdown(); }
}));

test('backup excludes cleared/unreferenced replays and gracefully drops missing optional artifacts',()=>fixture(async root=>{
  const {store,query,files,rel} = await seed(root), hidden = randomUUID();
  store.data.docfoo.queries.push({...query,id:hidden,hidden:true,replay:files.write(hidden,'paper',replayFixture())}); files.write(randomUUID(),'paper',replayFixture()); await store.save();
  const a = collectBackup(root,path.join(root,'a')); assert.deepEqual(a.files.filter(f=>f.path.startsWith('docfoo-replays/')).map(f=>f.path),[rel]);
  rmSync(path.join(root,rel)); const b = path.join(root,'b'); collectBackup(root,b); prepareBackupContent(b,root);
  const restored = JSON.parse(readFileSync(path.join(b,'pikins.json'))).docfoo.queries[0]; assert.equal(restored.replay,undefined); assert.match(restored.replayError,/missing or corrupt/); assert.equal(restored.result.answer,'Original answer.');
}));

test('restore rejects replay tampering, invalid graph references and orphan files before swapping live data',()=>fixture(async root=>{
  const {store,query,rel} = await seed(root), before = profileText(store.file);
  const corrupt = path.join(root,'corrupt'); collectBackup(root,corrupt); writeFileSync(path.join(corrupt,rel),'{}'); assert.throws(()=>prepareBackupContent(corrupt,root),/checksum/);
  const bad = path.join(root,'bad'); collectBackup(root,bad);
  const bytes = editStaged(bad,rel,artifact=>{artifact.replay.edges[0].source='not-in-graph';});
  editStaged(bad,'pikins.json',data=>{const q = data.docfoo.queries.find(q=>q.id===query.id); q.replay.bytes=bytes.length; q.replay.sha256=hash(bytes);});
  assert.throws(()=>prepareBackupContent(bad,root),/Invalid.*replay/);
  const orphan = path.join(root,'orphan'); collectBackup(root,orphan);
  const name = `docfoo-replays/${randomUUID()}.json`, extra = Buffer.from('{}'); writeFileSync(path.join(orphan,name),extra);
  const manifest = JSON.parse(readFileSync(path.join(orphan,'manifest.json'))); manifest.files.push({path:name,bytes:extra.length,sha256:hash(extra)}); writeFileSync(path.join(orphan,'manifest.json'),JSON.stringify(manifest));
  assert.throws(()=>prepareBackupContent(orphan,root),/orphaned/); assert.equal(profileText(store.file),before);
}));

test('replay directory participates in rollback and successful transactional restore',()=>fixture(async root=>{
  const live = path.join(root,'live'), incomingRoot = path.join(root,'incoming-profile'); const old = await seed(live), incoming = await seed(incomingRoot);
  const prepare = (source,name) => { const dir = path.join(root,name); collectBackup(source,dir); prepareBackupContent(dir,live); return dir; };
  const before = profileText(old.store.file);await old.store.close();
  assert.throws(()=>installRestore(live,prepare(incomingRoot,'failed-next'),prepare(live,'failed-recovery'),[],rel=>{if(rel==='docfoo-replays')throw new Error('simulated replay swap failure');}),/simulated/);
  assert.equal(profileText(old.store.file),before); assert.ok(existsSync(path.join(live,old.rel))); assert.ok(!existsSync(path.join(live,incoming.rel))); assert.equal(recoverRestore(live),false);
  installRestore(live,prepare(incomingRoot,'next'),prepare(live,'recovery'),[]); assert.equal(recoverRestore(live),true); await finishRestore(live,async()=>{});
  assert.ok(existsSync(path.join(live,incoming.rel))); assert.ok(!existsSync(path.join(live,old.rel))); assert.ok(existsSync(path.join(live,'koofr-recovery',old.rel)));
  const docfoo = new Docfoo(new Store(live),()=>{}); try { assert.deepEqual(docfoo.replay(incoming.query.id),replayFixture()); } finally { await docfoo.shutdown(); }
}));
