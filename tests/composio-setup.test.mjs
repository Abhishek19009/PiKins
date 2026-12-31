import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,existsSync} from 'node:fs';
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {tmpdir} from 'node:os';
import path from 'node:path';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {ComposioService} from '../dist/main/integrations/composio/composio.js';
import {ComposioSecret} from '../dist/main/integrations/composio/composio-secret.js';
import { Store, createBot, closeStores, profileText, writeProfile, settleProfiles, blockWrites, unblockWrites } from './profile-fixture.mjs';
import {Approvals} from '../dist/main/security/approvals.js';

const encryption={
  available:()=>true,
  encrypt(value){const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',Buffer.alloc(32,1),iv);return Buffer.concat([iv,cipher.update(value,'utf8'),cipher.final(),cipher.getAuthTag()]);},
  decrypt(value){const decipher=createDecipheriv('aes-256-gcm',Buffer.alloc(32,1),value.subarray(0,12));decipher.setAuthTag(value.subarray(-16));return Buffer.concat([decipher.update(value.subarray(12,-16)),decipher.final()]).toString();},
};
const fixture=async fn=>{
  const root=mkdtempSync(path.join(tmpdir(),'pikins-composio-setup-')),store=new Store(root),controllers=[],services=[];
  const make=(options={},profile=store)=>{const approvals=new Approvals(profile);controllers.push(approvals);const service=new ComposioService(profile,approvals,{openExternal:async()=>{},environmentKey:()=>undefined,keyStore:new ComposioSecret(root,encryption),...options});services.push(service);return service;};
  try{await fn({root,store,make});}finally{for(const service of services)service.dispose();for(const approvals of controllers)await approvals.shutdown();await closeStores(root);rmSync(root,{recursive:true,force:true});}
};
const fakeClient=list=>({getClient:()=>({toolkits:{list}}),sessions:{delete:async()=>{}}});
const page={items:[{slug:'gmail',name:'Gmail',meta:{categories:[{name:'Productivity'}]},no_auth:false}],next_cursor:'next-page'};

test('a fresh install explicitly needs setup; a securely saved key loads its catalog without restart',()=>fixture(async({root,store,make})=>{
  const calls=[],keys=[],clientFactory=key=>{keys.push(key);return fakeClient(async options=>{calls.push(options);return page;});};
  const service=make({clientFactory});assert.equal(service.status().configured,false);
  await assert.rejects(service.searchCatalog(''),/Connect Composio in Settings/);
  await service.configureKey('fixture-project-key');assert.equal(service.status().configured,true);assert.equal(service.status().source,'saved');
  const results=await service.searchCatalog('',undefined,'Productivity');assert.equal(results.items[0].slug,'gmail');assert.equal(results.nextCursor,'next-page');
  assert.deepEqual(calls[0],{limit:1});assert.equal(calls[1].limit,48);assert.equal(calls[1].category,'Productivity');
  await service.searchCatalog('mail','next-page');assert.equal(calls[2].cursor,'next-page');assert.equal(calls[2].search,'mail');
  assert.ok(!readFileSync(path.join(root,'composio-key.dpapi'),'utf8').includes('fixture-project-key'));
  assert.ok(!JSON.stringify(service.status()).includes('fixture-project-key'));assert.ok(!JSON.stringify(store.data).includes('fixture-project-key'));
  const reopened=make({clientFactory,environmentKey:()=> 'different-environment-key'});assert.equal(reopened.status().source,'saved');assert.equal((await reopened.searchCatalog('')).items.length,1);assert.equal(keys.at(-1),'fixture-project-key');
}));

test('invalid keys, network errors and unavailable OS encryption do not replace a working connection',()=>fixture(async({root,make})=>{
  const clientFactory=key=>fakeClient(async()=>{if(key==='bad-key')throw new Error('PRIVATE-key-detail');return page;});
  const service=make({clientFactory});await service.configureKey('good-key');
  await assert.rejects(service.configureKey('bad-key'),error=>/Could not verify/.test(error.message)&&!error.message.includes('PRIVATE'));
  await assert.rejects(service.configureKey('contains spaces'),/valid Composio/);
  assert.equal(new ComposioSecret(root,encryption).read(),'good-key');assert.equal(service.status().configured,true);
  const unavailable=make({clientFactory,keyStore:new ComposioSecret(root,{...encryption,available:()=>false})});
  assert.equal(unavailable.status().configured,false);assert.match(unavailable.status().error,/could not be unlocked/);
  await assert.rejects(unavailable.configureKey('another-key'),/OS secure storage/);assert.equal(new ComposioSecret(root,encryption).read(),'good-key');
  assert.equal(existsSync(path.join(root,'composio-key.dpapi.tmp')),false);
}));

test('environment setup still works, and authentication failures surface actionable safe errors',()=>fixture(async({make})=>{
  const service=make({environmentKey:()=> 'environment-key',clientFactory:()=>fakeClient(async()=>{throw Object.assign(new Error('SECRET SERVER MESSAGE'),{status:401});})});
  assert.equal(service.status().source,'environment');assert.equal(service.status().configured,true);
  await assert.rejects(service.searchCatalog(''),/Reconnect Composio/);assert.ok(!service.status().error.includes('SECRET'));
}));

test('replacing the project key revokes old grants and user identity, but resaving the same key preserves them',()=>fixture(async({store,make})=>{
  const deleted=[],service=make({clientFactory:()=>({...fakeClient(async()=>page),sessions:{delete:async id=>{deleted.push(id);}}})});
  await service.configureKey('first-key');const userId=store.data.composio.userId;
  store.data.composio.grants.push({id:'old',botId:store.data.activeBotId,toolkit:'gmail',accountId:'old-account',accountLabel:'work',tools:['GMAIL_LIST_MESSAGES'],sessionId:'old-session',updatedAt:1});
  await service.configureKey('first-key');assert.equal(store.data.composio.grants.length,1);assert.equal(store.data.composio.userId,userId);
  await service.configureKey('new-project');assert.equal(store.data.composio.grants.length,0);assert.notEqual(store.data.composio.userId,userId);assert.deepEqual(deleted,['old-session']);
}));

for(const candidate of ['first-key','new-key'])test(`failed profile commit of ${candidate} preserves the old connection and recovers the old encrypted key on restart`,()=>fixture(async({root,store,make})=>{
  const deleted=[],keys=[],clientFactory=key=>{keys.push(key);return {...fakeClient(async()=>page),sessions:{delete:async id=>deleted.push(id)}};};
  const service=make({clientFactory});await service.configureKey('first-key');
  await store.transaction(()=>store.data.composio.grants.push({id:'old',botId:store.data.activeBotId,toolkit:'gmail',accountId:'account',accountLabel:'work',tools:['GMAIL_LIST_MESSAGES'],sessionId:'session',updatedAt:1}));
  const before=JSON.stringify(store.data.composio),secret=readFileSync(path.join(root,'composio-key.dpapi')),commit=store.writer.commit;
  store.writer.commit=()=>{throw new Error('disk full');};
  try{await assert.rejects(service.configureKey(candidate),/not acknowledged/);}finally{store.writer.commit=commit;}
  assert.equal(JSON.stringify(store.data.composio),before);assert.equal(service.status().configured,true);assert.deepEqual(deleted,[]);assert.deepEqual(readFileSync(path.join(root,'composio-key.dpapi')),secret);
  assert.equal(new ComposioSecret(root,encryption).read(),'first-key');assert.ok(existsSync(path.join(root,'composio-key.dpapi.pending')));
  assert.ok(!readFileSync(path.join(root,'composio-key.dpapi.pending'),'utf8').includes(candidate));assert.ok(!JSON.stringify(store.data).includes(candidate));
  await store.close();const reopened=new Store(root),recovered=make({clientFactory},reopened);
  assert.equal(recovered.status().configured,true);assert.equal(keys.at(-1),'first-key');assert.deepEqual(reopened.data.composio,JSON.parse(before));assert.equal(existsSync(path.join(root,'composio-key.dpapi.pending')),false);
}));

for(const afterWrite of [false,true])test(`secret staging failure ${afterWrite?'after':'before'} encrypted write never commits new project metadata`,()=>fixture(async({root,store,make})=>{
  const clientFactory=()=>fakeClient(async()=>page),service=make({clientFactory});await service.configureKey('first-key');const before=JSON.stringify(store.data.composio),secret=readFileSync(path.join(root,'composio-key.dpapi'));
  const inner=new ComposioSecret(root,encryption),keyStore={read:()=>inner.read(),recover:revision=>inner.recover(revision),stage(key){if(afterWrite)inner.stage(key);throw new Error('Secret write failed');}};
  const failed=make({clientFactory,keyStore});await assert.rejects(failed.configureKey('new-key'),/Secret write failed/);
  assert.equal(JSON.stringify(store.data.composio),before);assert.deepEqual(readFileSync(path.join(root,'composio-key.dpapi')),secret);
  await store.close();const reopened=new Store(root);make({clientFactory},reopened);assert.equal(new ComposioSecret(root,encryption).read(),'first-key');assert.equal(existsSync(path.join(root,'composio-key.dpapi.pending')),false);
}));

test('a committed profile with failed key activation is blocked until restart promotes the matching encrypted candidate',()=>fixture(async({root,store,make})=>{
  const keys=[],clientFactory=key=>{keys.push(key);return fakeClient(async()=>page);},service=make({clientFactory});await service.configureKey('first-key');const userId=store.data.composio.userId;
  const inner=new ComposioSecret(root,encryption),keyStore={read:()=>inner.read(),recover:revision=>inner.recover(revision),stage(key){const staged=inner.stage(key);return {...staged,commit(){throw new Error('File locked');}};}};
  const failed=make({clientFactory,keyStore});let availability=0;failed.onAvailabilityChanged=()=>availability++;
  await assert.rejects(failed.configureKey('new-key'),/activation did not finish/);assert.equal(failed.status().configured,false);assert.equal(availability,1);assert.notEqual(store.data.composio.userId,userId);
  assert.equal(inner.read(),'first-key');assert.ok(existsSync(path.join(root,'composio-key.dpapi.pending')));assert.ok(!JSON.stringify(failed.status()).includes('new-key'));
  await failed.initializeEnvironment();assert.equal(failed.status().configured,false);
  await store.close();const reopened=new Store(root),recovered=make({clientFactory},reopened);assert.equal(recovered.status().configured,true);assert.equal(keys.at(-1),'new-key');assert.equal(inner.read(),'new-key');assert.equal(existsSync(path.join(root,'composio-key.dpapi.pending')),false);
}));

test('lost SQLite acknowledgment after a durable commit keeps the candidate and restart selects the new consistent project',()=>fixture(async({root,store,make})=>{
  const keys=[],clientFactory=key=>{keys.push(key);return fakeClient(async()=>page);},service=make({clientFactory});await service.configureKey('first-key');const userId=store.data.composio.userId,oldRevision=store.data.composio.keyRevision,commit=store.writer.commit;
  store.writer.commit=async function(...args){await commit.apply(this,args);throw new Error('Worker acknowledgment lost');};
  try{await assert.rejects(service.configureKey('new-key'),/not acknowledged/);}finally{store.writer.commit=commit;}
  assert.equal(store.data.composio.keyRevision,oldRevision);assert.ok(existsSync(path.join(root,'composio-key.dpapi.pending')));assert.equal(new ComposioSecret(root,encryption).read(),'first-key');
  await store.close();const reopened=new Store(root),recovered=make({clientFactory},reopened);assert.equal(recovered.status().configured,true);assert.equal(keys.at(-1),'new-key');assert.notEqual(reopened.data.composio.keyRevision,oldRevision);assert.notEqual(reopened.data.composio.userId,userId);assert.deepEqual(reopened.data.composio.grants,[]);
}));

test('recovery with a missing/mismatched committed key fails closed instead of falling back to an unrelated environment project',()=>fixture(async({root,store,make})=>{
  const clientFactory=()=>fakeClient(async()=>page),service=make({clientFactory});await service.configureKey('first-key');rmSync(path.join(root,'composio-key.dpapi'));
  const blocked=make({clientFactory,environmentKey:()=> 'unrelated-environment-key'});assert.equal(blocked.status().configured,false);assert.match(blocked.status().error,/could not be unlocked/);await blocked.initializeEnvironment();assert.equal(blocked.status().configured,false);
}));

test('an old catalog request cannot erase the recovery block after failed key promotion',()=>fixture(async({root,make})=>{
  const seeded=make({clientFactory:()=>fakeClient(async()=>page)});await seeded.configureKey('first-key');let release,began;
  const gate=new Promise(resolve=>{release=resolve;}),ready=new Promise(resolve=>{began=resolve;}),inner=new ComposioSecret(root,encryption);
  const keyStore={read:()=>inner.read(),recover:revision=>inner.recover(revision),stage(key){const staged=inner.stage(key);return {...staged,commit(){throw new Error('File locked');}};}};
  const service=make({keyStore,clientFactory:key=>fakeClient(async options=>{if(key==='first-key'&&options.limit===48){began();await gate;}return page;})});
  const catalog=service.searchCatalog('');await ready;
  try{await assert.rejects(service.configureKey('new-key'),/activation did not finish/);}finally{release();}
  await catalog;assert.equal(service.status().configured,false);assert.match(service.status().error,/activation did not finish/);
}));

test('late Windows environment discovery cannot bypass failed encrypted-key activation',{skip:process.platform!=='win32'},()=>fixture(async({root,make})=>{
  const exec=childProcess.execFile,environment=process.env.COMPOSIO_API_KEY,keys=[];let respond;
  delete process.env.COMPOSIO_API_KEY;
  childProcess.execFile=(...args)=>{respond=args.at(-1);return {};};syncBuiltinESMExports();
  try{
    const inner=new ComposioSecret(root,encryption),keyStore={read:()=>inner.read(),recover:revision=>inner.recover(revision),stage(key){const staged=inner.stage(key);return {...staged,commit(){throw new Error('File locked');}};}};
    const service=make({deferEnvironment:true,keyStore,clientFactory:key=>{keys.push(key);return fakeClient(async()=>page);}}),discovery=service.initializeEnvironment();assert.equal(typeof respond,'function');
    await assert.rejects(service.configureKey('candidate-key'),/activation did not finish/);respond(null,'unrelated-environment-key');await discovery;
    assert.equal(service.status().configured,false);assert.deepEqual(keys,['candidate-key']);assert.match(service.status().error,/activation did not finish/);
  }finally{childProcess.execFile=exec;syncBuiltinESMExports();if(environment===undefined)delete process.env.COMPOSIO_API_KEY;else process.env.COMPOSIO_API_KEY=environment;}
}));

test('overlapping key changes are rejected before staging any second candidate',()=>fixture(async({root,make})=>{
  let release,began;const gate=new Promise(resolve=>{release=resolve;}),ready=new Promise(resolve=>{began=resolve;});const service=make({clientFactory:()=>fakeClient(async()=>{began();await gate;return page;})});
  const changing=service.configureKey('first-key');await ready;await assert.rejects(service.configureKey('second-key'),/Wait for Composio/);assert.equal(existsSync(path.join(root,'composio-key.dpapi.pending')),false);release();await changing;assert.equal(new ComposioSecret(root,encryption).read(),'first-key');
}));
