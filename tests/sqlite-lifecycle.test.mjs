import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ProfileDatabase, profileRows } from '../dist/main/storage/profile-database.js';
import { Approvals } from '../dist/main/security/approvals.js';
import { Skills } from '../dist/main/skills/skills.js';
import { Store, closeStores, legacyProfile, profileText, failWrites, PROFILE_DATABASE } from './profile-fixture.mjs';

async function fixture(work){const root=mkdtempSync(path.join(os.tmpdir(),'pikins-sqlite-lifecycle-'));try{await work(root);}finally{await closeStores(root);rmSync(root,{recursive:true,force:true});}}
const selection={modelKey:'fixture/model',thinking:'off'};
const markdown=(name,body='Instructions.')=>`---\nname: ${name}\ndescription: Test workflow.\n---\n${body}\n`;

function holdCommit(store){
  let release,entered;const gate=new Promise(resolve=>{release=resolve;}),started=new Promise(resolve=>{entered=resolve;}),commit=store.writer.commit.bind(store.writer);
  store.writer.commit=async(...args)=>{entered();await gate;return commit(...args);};
  return {started,release,restore:()=>{store.writer.commit=commit;}};
}

test('an import failure rolls back all rows and leaves the original JSON untouched for retry',()=>fixture(async root=>{
  const original=new Store(root),data=structuredClone(original.data);await legacyProfile(root,data);
  const file=path.join(root,PROFILE_DATABASE),legacy=path.join(root,'pikins.json'),bytes=readFileSync(legacy);
  const schema=new ProfileDatabase(file);schema.close();
  const db=new DatabaseSync(file);db.exec("CREATE TRIGGER fail_import BEFORE INSERT ON profile_state BEGIN SELECT RAISE(ABORT,'import failed'); END;");db.close();
  assert.throws(()=>new Store(root),/import failed/);assert.deepEqual(readFileSync(legacy),bytes);
  const reader=new ProfileDatabase(file);assert.equal(reader.load(),undefined);reader.close();
  const repair=new DatabaseSync(file);repair.exec('DROP TRIGGER fail_import');repair.close();
  const migrated=new Store(root);assert.equal(migrated.data.activeBotId,data.activeBotId);assert.deepEqual(readFileSync(path.join(root,'pikins.pre-sqlite.json')),bytes);
}));

test('startup finishes archival after a crash between import commit and renaming the JSON',()=>fixture(async root=>{
  const initial=new Store(root),data=structuredClone(initial.data);await legacyProfile(root,data);
  const legacy=path.join(root,'pikins.json'),bytes=readFileSync(legacy),db=new ProfileDatabase(path.join(root,PROFILE_DATABASE));
  db.commit({put:profileRows(data),remove:[]},0,true);db.close();
  new Store(root);assert.deepEqual(readFileSync(path.join(root,'pikins.pre-sqlite.json')),bytes);
  const reopened=new ProfileDatabase(path.join(root,PROFILE_DATABASE));assert.equal(reopened.legacyPending,false);reopened.close();
}));

test('mismatched row IDs are refused rather than silently rewriting a corrupt database',()=>fixture(async root=>{
  const store=new Store(root),id=store.data.activeBotId;await store.close();const db=new DatabaseSync(store.file);
  db.prepare("UPDATE bots SET value=json_set(value,'$.id','wrong-id') WHERE id=?").run(id);db.close();
  assert.throws(()=>new Store(root),/Invalid bots database record/);
  const check=new DatabaseSync(store.file);assert.equal(JSON.parse(check.prepare('SELECT value FROM bots WHERE id=?').get(id).value).id,'wrong-id');check.close();
}));

test('queued creation and sidebar actions use the latest committed state without losing collections',()=>fixture(async root=>{
  const store=new Store(root);const setting=store.transaction(()=>{store.data.futureBotAppendPrompt='Queued preference';});
  const bots=await Promise.all(Array.from({length:20},(_,i)=>store.addBot(`Bot ${i}`,'#123456','',selection)));await setting;
  assert.equal(new Set(bots.map(bot=>bot.avatarVariant)).size,20);assert.ok(bots.every(bot=>bot.appendPrompt==='Queued preference'));
  const groups=await Promise.all(bots.map(bot=>store.createBotCollection(bot.id)));assert.equal(store.data.sidebar.collections.length,20);
  await Promise.all([store.placeSidebarBot(bots[0].id,'pinned'),store.placeSidebarBot(bots[1].id,'pinned')]);
  assert.deepEqual(store.data.sidebar.pinned,[bots[0].id,bots[1].id]);assert.ok(groups.every(id=>store.data.sidebar.collections.some(group=>group.id===id)));
}));

test('fast bot updates compose with general transactions and preserve references after failures',()=>fixture(async root=>{
  const store=new Store(root),bot=store.data.bots[0],memory=bot.memory;
  await Promise.all(Array.from({length:100},(_,i)=>store.updateBot(bot.id,bot=>{bot.memory.push(`Fact ${i}`);})));assert.equal(bot.memory,memory);assert.equal(memory.length,100);
  await store.transaction(()=>{store.data.futureBotAppendPrompt='Another setting';});assert.equal(JSON.parse(profileText(store.file)).bots[0].memory.length,100);
  const before=profileText(store.file),recover=failWrites(store);
  await assert.rejects(store.updateBot(bot.id,bot=>{bot.memory.push('Failed');}));assert.equal(profileText(store.file),before);assert.equal(bot.memory,memory);recover();
  await assert.rejects(store.updateBot(bot.id,bot=>{bot.name='Wrong fast path';}),/identity changes/);assert.equal(bot.name,'Chief');
}));

test('async callbacks are rejected before invocation, and close drains already accepted work',()=>fixture(async root=>{
  const store=new Store(root);let invoked=false;
  await assert.rejects(store.transaction(async()=>{invoked=true;}),/synchronous/);
  await assert.rejects(store.updateBot(store.data.activeBotId,async()=>{invoked=true;}),/synchronous/);assert.equal(invoked,false);
  const pending=store.transaction(()=>{store.data.bots[0].instructions='Accepted before close';}),closing=store.close();
  await pending;await closing;assert.equal(JSON.parse(profileText(store.file)).bots[0].instructions,'Accepted before close');
}));

test('approval shutdown during admission cannot create an orphan waiter or authorize a tool',()=>fixture(async root=>{
  const store=new Store(root),gate=new Approvals(store),barrier=holdCommit(store),request=gate.request(store.data.activeBotId,'write_file','Pending');
  await barrier.started;const closing=gate.shutdown();barrier.release();assert.equal(await request,false);await closing;barrier.restore();
  assert.equal(gate.waiters.size,0);assert.equal(store.data.approvals[0].status,'interrupted');
}));

test('human Deny stops live work before a delayed audit commit and cannot be decided twice',()=>fixture(async root=>{
  const store=new Store(root),gate=new Approvals(store),id=store.data.activeBotId,request=gate.request(id,'write_file','Reject');await store.flush();
  let stopped=false;gate.onDeny=()=>{stopped=true;};const barrier=holdCommit(store),approval=store.data.approvals[0],decision=gate.respond(approval.id,'deny');
  try {await barrier.started;assert.equal(stopped,true);assert.equal(await request,false);assert.equal(await gate.respond(approval.id,'allow'),false);}
  finally {barrier.release();}
  assert.equal(await decision,true);barrier.restore();assert.equal(approval.status,'denied');await gate.shutdown();
}));

test('revoking automatic consent while its audit commits fails closed',()=>fixture(async root=>{
  const store=new Store(root),gate=new Approvals(store),id=store.data.activeBotId,first=gate.request(id,'click','Initial');await store.flush();
  await gate.respond(store.data.approvals[0].id,'allow-similar');assert.equal(await first,true);
  const barrier=holdCommit(store),automatic=gate.request(id,'click','Automatic');await barrier.started;gate.revoke(id,'click');barrier.release();
  assert.equal(await automatic,false);barrier.restore();await gate.shutdown();
}));

test('skill edits serialize revisions and plugin installation commits once or restores every asset',()=>fixture(async root=>{
  const store=new Store(root),skills=new Skills(store,root),created=await Promise.allSettled([skills.save(markdown('unique')),skills.save(markdown('unique'))]);
  assert.equal(created.filter(result=>result.status==='fulfilled').length,1);const record=skills.list()[0];
  const edits=await Promise.allSettled([skills.save(markdown('unique','First edit'),record.id,record.revision),skills.save(markdown('unique','Stale edit'),record.id,record.revision)]);
  assert.equal(edits.filter(result=>result.status==='fulfilled').length,1);assert.match(skills.document(record.id).body,/First edit/);
  await skills.syncPlugin('marimo',[{markdown:markdown('managed','Original')}],true);const managed=skills.list().find(skill=>skill.plugin==='marimo'),before=profileText(store.file),folders=readdirSync(skills.root),recover=failWrites(store);
  await assert.rejects(skills.syncPlugin('marimo',[{markdown:markdown('managed','Uncommitted')},{markdown:markdown('new-managed')}],true));recover();
  assert.equal(profileText(store.file),before);assert.match(skills.document(managed.id).body,/Original/);assert.deepEqual(readdirSync(skills.root),folders);
}));
