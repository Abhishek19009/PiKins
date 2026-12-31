import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { Store, createBot, closeStores, failWrites } from './profile-fixture.mjs';
import { SummaryMemory, memorySummaryId } from '../dist/main/chat/memory/summary-memory.js';
import { readProfileWithSummaries } from '../dist/main/storage/profile-database.js';
import { collectBackup, prepareBackupContent } from '../dist/main/backup/backup-content.js';
import { currentTimeContext } from '../dist/shared/chat/memory/summary-memory.js';

const sessionId=randomUUID(),at=text=>Date.parse(text);
const message=(id,time)=>({type:'message',id,parentId:null,timestamp:time,message:{role:'user',content:'Source conversation',timestamp:at(time)}});
const compaction=(id,kept,time,summary)=>({type:'compaction',id,parentId:kept,timestamp:time,summary,firstKeptEntryId:kept,tokensBefore:100});
const firstBranch=()=>[message('a','2026-11-03T12:00:00Z'),message('keep','2026-11-20T12:00:00Z'),compaction('c1','keep','2026-12-01T10:00:00Z','## Completed\n\nWe tackled the November orchard project. Favorite color: blue.\n\n## Next\n\nShip it.')];
async function fixture(work){const root=mkdtempSync(path.join(os.tmpdir(),'summary-memory-')),store=new Store(root),memory=new SummaryMemory(store),bot=store.data.bots[0];try{await work({root,store,memory,bot});}finally{await closeStores(root);rmSync(root,{recursive:true,force:true});}}
const query=(store,bot,params)=>store.queryMemorySummaries(bot.id,params);

test('compaction snapshots are immutable, deduplicated, Markdown-preserving and never hydrated into AppData',()=>fixture(async({store,memory,bot})=>{
  const branch=firstBranch();await memory.capture(bot.id,sessionId,branch);await memory.capture(bot.id,sessionId,branch);
  branch[2].summary='Changed recovery copy must not overwrite the original';await memory.capture(bot.id,sessionId,branch);
  const listed=await query(store,bot,{action:'list'});assert.equal(listed.summaries.length,1);assert.match(listed.notice,/lossy and cumulative/);
  const read=await query(store,bot,{action:'read',id:listed.summaries[0].id});assert.equal(read.markdown,firstBranch()[2].summary);assert.match(read.heading,/2026-12-01T10:00:00.000Z/);assert.equal(read.sections[1].heading,'Next');
  assert.equal(read.summary.coveredFrom,at('2026-11-03T12:00:00Z'));assert.equal(read.summary.coveredThrough,at('2026-11-03T12:00:00Z'));
  assert.ok(!JSON.stringify(store.data).includes('orchard'));assert.equal(readProfileWithSummaries(store.file).summaries.length,1);assert.throws(()=>readProfileWithSummaries(store.file,100),/backup size limit/);
  await store.close();const reopened=new Store(path.dirname(store.file));assert.equal((await query(reopened,bot,{action:'list'})).summaries.length,1);
}));

test('month navigation distinguishes snapshot creation from cumulative conversation coverage and handles local offsets',()=>fixture(async({store,memory,bot})=>{
  await memory.capture(bot.id,sessionId,firstBranch());
  assert.equal((await query(store,bot,{action:'list',from:'2026-11-01',to:'2026-12-01'})).summaries.length,0);
  assert.equal((await query(store,bot,{action:'list',from:'2026-11-01',to:'2026-12-01',dateBasis:'conversation'})).summaries.length,1);
  assert.equal((await query(store,bot,{action:'list',from:'2026-12-01T15:30:00+05:30',to:'2026-12-02'})).summaries.length,1);
  assert.equal((await query(store,bot,{action:'list',to:'2026-12-01T10:00:00Z'})).summaries.length,0);
  await assert.rejects(query(store,bot,{action:'list',from:'2026-02-30'}),/Invalid summary date/);
  await assert.rejects(query(store,bot,{action:'list',from:'November'}),/YYYY-MM-DD/);
}));

test('later compaction inherits known coverage, Unicode all-word search is bot-scoped, and read pagination/sections are bounded',()=>fixture(async({store,memory,bot})=>{
  const branch=firstBranch();await memory.capture(bot.id,sessionId,branch);
  branch.push(message('b','2026-12-10T12:00:00Z'),message('k2','2026-12-11T12:00:00Z'),compaction('c2','k2','2026-12-12T12:00:00Z','## New work\n\nCafé migration completed.\n'+'text '.repeat(4000)));
  await memory.capture(bot.id,sessionId,branch);const listed=await query(store,bot,{action:'list',limit:1});assert.equal(listed.nextOffset,1);assert.equal(listed.summaries[0].coveredFrom,'2026-11-03T12:00:00.000Z');
  const found=await query(store,bot,{action:'search',query:'CAFÉ migration'});assert.equal(found.summaries.length,1);assert.match(found.summaries[0].excerpt,/migration/);
  const read=await query(store,bot,{action:'read',id:found.summaries[0].id,limit:50});assert.equal(read.markdown.length,50);assert.equal(read.nextOffset,50);
  const next=await query(store,bot,{action:'read',id:read.summary.id,offset:50,limit:50});assert.equal(next.markdown,branch.at(-1).summary.slice(50,100));
  const other=createBot('Other');await store.transaction(()=>store.data.bots.push(other));assert.equal((await query(store,other,{action:'search',query:'migration'})).summaries.length,0);await assert.rejects(query(store,other,{action:'read',id:read.summary.id}),/not found/);
  await assert.rejects(query(store,bot,{action:'list',limit:21}),/pagination/);assert.equal((await query(store,bot,{action:'search',query:'" OR *'})).summaries.length,0);await assert.rejects(query(store,bot,{action:'search',query:'*"'}),/search words/);
  const result=await memory.tool(bot.id).execute('call',{action:'search',query:'orchard'},new AbortController().signal);assert.equal(JSON.parse(result.content[0].text).summaries.length,1);
}));

test('pruned legacy coverage stays uncertain; original timestamp is retained without model reconstruction',()=>fixture(async({store,memory,bot})=>{
  const branch=[{type:'custom',id:'boundary',timestamp:'2026-12-01T10:00:00Z',customType:'pikins.transcript-boundary',data:{}},message('keep','2026-11-20T12:00:00Z'),compaction('old','keep','2026-12-01T10:00:00Z','Legacy summary with unknown original dates')];
  await memory.capture(bot.id,sessionId,branch);const row=(await query(store,bot,{action:'list',dateBasis:'conversation',from:'2026-01-01',to:'2026-02-01'})).summaries[0];assert.equal(row.coveredFrom,null);assert.equal(row.createdAt,'2026-12-01T10:00:00.000Z');
}));

test('surviving older compactions with pruned boundary IDs import as date-uncertain snapshots',()=>fixture(async({store,memory,bot})=>{
  const branch=[compaction('inert-old','removed-source','2026-11-15T12:00:00Z','Older snapshot retained in a later tail'),message('k','2026-12-02T12:00:00Z'),compaction('new','k','2026-12-03T12:00:00Z','Current cumulative snapshot')];
  await memory.capture(bot.id,sessionId,branch);const rows=(await query(store,bot,{action:'list',order:'oldest'})).summaries;assert.equal(rows.length,2);assert.equal(rows[0].coveredFrom,null);assert.equal(rows[0].coveredThrough,null);
}));

test('summary writes participate in revision/rollback, concurrent producers, and atomic bot deletion including FTS',()=>fixture(async({store,memory,bot})=>{
  const recover=failWrites(store);await assert.rejects(memory.capture(bot.id,sessionId,firstBranch()),/profile write denied/);assert.equal((await query(store,bot,{action:'list'})).summaries.length,0);recover();
  await Promise.all([memory.capture(bot.id,sessionId,firstBranch()),store.updateBot(bot.id,b=>{b.summary='A concurrent update';})]);assert.equal(store.bot(bot.id).summary,'A concurrent update');assert.equal((await query(store,bot,{action:'list'})).summaries.length,1);
  const other=createBot('Other');await store.transaction(()=>{store.data.bots.push(other);store.data.bots=store.data.bots.filter(b=>b.id!==bot.id);store.data.activeBotId=other.id;});
  const db=new DatabaseSync(store.file,{readOnly:true});try{assert.equal(db.prepare('SELECT count(*) AS n FROM memory_summaries').get().n,0);assert.equal(db.prepare("SELECT count(*) AS n FROM memory_summaries_fts WHERE memory_summaries_fts MATCH 'orchard'").get().n,0);}finally{db.close();}
  await assert.rejects(memory.capture(bot.id,sessionId,firstBranch()),/Unknown bot/);
}));

test('SQLite v1 migrates without rewriting bot/profile records; FTS and summary storage are added',()=>fixture(async({store,root})=>{
  const name=store.data.bots[0].name;await store.close();const db=new DatabaseSync(store.file);db.exec('DROP TRIGGER memory_summaries_insert; DROP TRIGGER memory_summaries_delete; DROP TABLE memory_summaries_fts; DROP TABLE memory_summaries; PRAGMA user_version=1');db.close();
  const reopened=new Store(root);assert.equal(reopened.data.bots[0].name,name);const check=new DatabaseSync(reopened.file,{readOnly:true});try{assert.equal(check.prepare('PRAGMA user_version').get().user_version,2);}finally{check.close();}
  assert.equal((await query(reopened,reopened.data.bots[0],{action:'list'})).summaries.length,0);
}));

test('portable backup restores independent snapshots and validates tampered owners/IDs before importing',()=>fixture(async({store,memory,bot,root})=>{
  await memory.capture(bot.id,sessionId,firstBranch());const stage=path.join(root,'backup'),target=path.join(root,'destination');collectBackup(root,stage);prepareBackupContent(stage,target);
  assert.equal(readProfileWithSummaries(path.join(stage,'pikins.sqlite')).summaries[0].markdown,firstBranch()[2].summary);
  const second=path.join(root,'tampered');collectBackup(root,second);const file=path.join(second,'summary-memory.json'),raw=JSON.parse(readFileSync(file,'utf8'));raw.summaries[0].botId=randomUUID();raw.summaries[0].id=memorySummaryId(raw.summaries[0].botId,sessionId,'c1');const bytes=Buffer.from(JSON.stringify(raw));writeFileSync(file,bytes);
  const manifestFile=path.join(second,'manifest.json'),manifest=JSON.parse(readFileSync(manifestFile,'utf8')),entry=manifest.files.find(f=>f.path==='summary-memory.json');manifest.bytes+=bytes.length-entry.bytes;entry.bytes=bytes.length;entry.sha256=createHash('sha256').update(bytes).digest('hex');writeFileSync(manifestFile,JSON.stringify(manifest));
  assert.throws(()=>prepareBackupContent(second,target),/orphaned summary memory/);
}));

test('current clock includes exact UTC time and device timezone',()=>{
  assert.match(currentTimeContext(new Date('2026-11-01T12:34:56Z')),/2026-11-01T12:34:56.000Z \(UTC\).*Device timezone:/);
});
