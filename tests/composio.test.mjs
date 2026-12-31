import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, createBot, closeStores, profileText, writeProfile, settleProfiles, blockWrites, unblockWrites } from './profile-fixture.mjs';
import { Approvals } from '../dist/main/security/approvals.js';
import { ComposioService } from '../dist/main/integrations/composio/composio.js';
import { classifyTool, safePreview, validateGrantTools, approvedMcpDestination } from '../dist/main/integrations/composio/composio-policy.js';
const catalog=[
  {slug:'GMAIL_LIST_MESSAGES',name:'List emails',description:'Read email',tags:['readOnlyHint'],toolkit:{slug:'gmail'},is_deprecated:false},
  {slug:'GMAIL_SEND_EMAIL',name:'Send email',description:'Send email',tags:['createHint'],toolkit:{slug:'gmail'},is_deprecated:false},
  {slug:'GMAIL_UNKNOWN',name:'Unknown',description:'Unknown effect',tags:[],toolkit:{slug:'gmail'},is_deprecated:false},
];
function setup(){
  const root=mkdtempSync(path.join(os.tmpdir(),'pikins-composio-unit-'));const store=new Store(root),approvals=new Approvals(store);
  const account={id:'ca_work',toolkit:{slug:'gmail'},alias:'work',status:'ACTIVE',state:{val:{displayName:'work@example.test',access_token:'LEAK_TEST_SECRET'}}};
  const accounts=[account];let calls=[],opens=[],deletes=[],deletedAccounts=[],counter=0;const sessions=new Map();
  const api={
    getClient:()=>({toolkits:{list:async()=>({items:[{slug:'gmail',name:'Gmail',meta:{description:'Email',categories:[]},no_auth:false}],next_cursor:null})},tools:{list:async()=>({items:catalog,next_cursor:null})}}),
    toolkits:{get:async slug=>({slug})},
    connectedAccounts:{list:async()=>({items:accounts.filter(a=>!deletedAccounts.includes(a.id)),nextCursor:null}),delete:async id=>{deletedAccounts.push(id);}},
    sessions:{
      create:async(userId,config)=>{const id=`session_${++counter}`;const entry={sessionId:id,mcp:{url:'https://backend.composio.dev/mock',headers:{'x-api-key':'TEST_ONLY_NEVER_PERSIST'}},sandbox:{enable:false},
        config:{toolkits:{enabled:config.toolkits?.enable??[]},tools:Object.fromEntries(Object.entries(config.tools??{}).map(([k,v])=>[k,{enabled:v.enable}])),connectedAccounts:config.connectedAccounts},
        authorize:async()=>({redirectUrl:'https://connect.composio.dev/link/test',waitForConnection:async()=>({id:account.id})}),delete:async()=>{sessions.delete(id);}};sessions.set(id,entry);return entry;},
      use:async id=>sessions.get(id)??Promise.reject(new Error('Not found')),
      delete:async id=>{deletes.push(id);sessions.delete(id);},
    },
  };
  const service=new ComposioService(store,approvals,{api,openExternal:async url=>{opens.push(url);},bridgeFactory:async()=>({usedAt:Date.now(),tools:async()=>catalog.map(t=>({name:t.slug,inputSchema:{type:'object',properties:{}}})),call:async(name,args,signal)=>{if(signal?.aborted)throw new Error('Aborted');calls.push({name,args});return 'result';},close:async()=>{}})});
  return {root,store,service,approvals,api,account,accounts,sessions,calls,opens,deletes,deletedAccounts,async cleanup(){service.dispose();await approvals.shutdown();await closeStores(root);rmSync(root,{recursive:true,force:true});}};
}
const tick=settleProfiles;
test('safe classification, redaction, and Composio HTTPS origin restrictions',()=>{
  assert.equal(classifyTool(['readOnlyHint']),'read');assert.equal(classifyTool(['readOnlyHint','createHint']),'write');assert.equal(classifyTool([]),'write');
  assert.doesNotMatch(safePreview({apiKey:'LEAK_TEST_SECRET',nested:{password:'LEAK_TEST_SECRET'},to:'person@example.test'}),/LEAK_TEST_SECRET/);
  const synthetic='ak_'+'x'.repeat(32);assert.doesNotMatch(safePreview({note:synthetic}),new RegExp(synthetic));
  assert.throws(()=>approvedMcpDestination('https://backend.composio.dev.evil.example/mcp'));
  assert.throws(()=>approvedMcpDestination('http://backend.composio.dev/mcp'));
  assert.throws(()=>approvedMcpDestination('https://user:pass@backend.composio.dev/mcp'));
  assert.equal(approvedMcpDestination('https://backend.composio.dev/mcp').hostname,'backend.composio.dev');
  assert.throws(()=>validateGrantTools('gmail',['OTHER_TOOL'],[{slug:'GMAIL_LIST_MESSAGES'}]));
});
test('per-bot account grant, read-only call and account-status projection',async()=>{
  const x=setup();try{
    const other=createBot('Other');x.store.data.bots.push(other);await x.store.save();
    const accounts=await x.service.accounts();assert.equal(accounts.length,1);assert.doesNotMatch(JSON.stringify(accounts),/LEAK_TEST_SECRET/);
    const g=await x.service.grant(x.store.data.activeBotId,'gmail','ca_work',['GMAIL_LIST_MESSAGES']);
    assert.equal(await x.service.execute(g.botId,g.id,'GMAIL_LIST_MESSAGES',{maxResults:2}),'result');
    assert.equal(x.calls.length,1);assert.equal(x.store.data.approvals.length,0);
    await assert.rejects(x.service.execute(other.id,g.id,'GMAIL_LIST_MESSAGES',{}),/not granted/);
    assert.equal(x.calls.length,1);
    const found=await x.service.find(g.botId,'list');assert.match(found,/GMAIL_LIST_MESSAGES/);
    assert.equal(g.sessionId,'session_1');assert.deepEqual(x.api.sessions.use? x.store.data.composio.grants[0].tools:[],['GMAIL_LIST_MESSAGES']);
    assert.ok(x.store.data.composio.audit.some(a=>a.status==='success'));
  }finally{await x.cleanup();}
});
test('multiple accounts on one toolkit remain pinned to distinct scoped MCP sessions',async()=>{
  const x=setup();try{
    x.accounts.push({id:'ca_personal',toolkit:{slug:'gmail'},alias:'personal',status:'ACTIVE',state:{val:{displayName:'personal@example.test'}}});
    const id=x.store.data.activeBotId;
    const work=await x.service.grant(id,'gmail','ca_work',['GMAIL_LIST_MESSAGES']);
    const personal=await x.service.grant(id,'gmail','ca_personal',['GMAIL_LIST_MESSAGES']);
    const result=await x.service.find(id,'LIST_MESSAGES','gmail');assert.match(result,new RegExp(work.id));assert.match(result,new RegExp(personal.id));
    assert.notEqual(work.sessionId,personal.sessionId);
    assert.deepEqual(x.sessions.get(work.sessionId).config.connectedAccounts.gmail,['ca_work']);
    assert.deepEqual(x.sessions.get(personal.sessionId).config.connectedAccounts.gmail,['ca_personal']);
  }finally{await x.cleanup();}
});
test('write requires approval with redacted preview; revoke cancels pending calls immediately',async()=>{
  const x=setup();try{
    const botId=x.store.data.activeBotId;
    const g=await x.service.grant(botId,'gmail','ca_work',['GMAIL_SEND_EMAIL']);
    const first=x.service.execute(botId,g.id,'GMAIL_SEND_EMAIL',{to:'someone@example.test',apiKey:'LEAK_TEST_SECRET'});
    for(let i=0;i<20&&!x.store.data.approvals.some(a=>a.status==='pending');i++)await tick();
    const approval=x.store.data.approvals.find(a=>a.status==='pending');assert.ok(approval);
    assert.doesNotMatch(approval.description,/LEAK_TEST_SECRET/);assert.equal(x.calls.length,0);
    await x.approvals.respond(approval.id,true);assert.equal(await first,'result');assert.equal(x.calls.length,1);
    const pending=x.service.execute(botId,g.id,'GMAIL_SEND_EMAIL',{to:'next@example.test'});
    for(let i=0;i<20&&x.store.data.approvals.filter(a=>a.status==='pending').length===0;i++)await tick();
    await x.service.revokeGrant(g.id);
    assert.match(await pending,/declined|expired/i);assert.equal(x.calls.length,1);
    await assert.rejects(x.service.execute(botId,g.id,'GMAIL_SEND_EMAIL',{}),/not granted/);
    assert.equal(x.store.data.composio.grants.length,0);
  }finally{await x.cleanup();}
});
test('editing a grant cancels an old approved tool request and replaces its scoped session',async()=>{
  const x=setup();try{
    const id=x.store.data.activeBotId;
    const g=await x.service.grant(id,'gmail','ca_work',['GMAIL_SEND_EMAIL']);
    const waiting=x.service.execute(id,g.id,'GMAIL_SEND_EMAIL',{to:'old@example.test'});
    for(let i=0;i<20&&!x.store.data.approvals.some(a=>a.status==='pending');i++)await tick();
    assert.ok(x.store.data.approvals.some(a=>a.status==='pending'));
    const previous=g.updatedAt;await x.service.grant(id,'gmail','ca_work',['GMAIL_LIST_MESSAGES']);
    assert.ok(g.updatedAt>previous);assert.match(await waiting,/declined|expired/i);
    assert.equal(x.calls.length,0);await assert.rejects(x.service.execute(id,g.id,'GMAIL_SEND_EMAIL',{}),/not granted/);
  }finally{await x.cleanup();}
});
test('bot-suggested OAuth requires approval, opens external host, and never auto-grants',async()=>{
  const x=setup();try{
    const botId=x.store.data.activeBotId;const attempt=x.service.connect('gmail',botId);
    await tick();assert.equal(x.opens.length,0);
    const pending=x.store.data.approvals.find(a=>a.status==='pending');assert.ok(pending);
    await x.approvals.respond(pending.id,true);assert.match(await attempt,/Opened secure sign-in/);
    assert.equal(x.opens.length,1);assert.equal(x.store.data.composio.grants.length,0);
  }finally{await x.cleanup();}
});
test('account revision changes on OAuth initiation/completion and disconnect, never on ordinary reads',async()=>{
  const x=setup();try{
    let complete;const connected=new Promise(resolve=>{complete=resolve;}),create=x.api.sessions.create;
    x.api.sessions.create=async(...args)=>{const session=await create(...args);session.authorize=async()=>({redirectUrl:'https://connect.composio.dev/link/test',waitForConnection:()=>connected});return session;};
    assert.equal(x.service.status().accountsRevision,0);await x.service.accounts();assert.equal(x.service.status().accountsRevision,0);
    await x.service.connect('gmail');assert.equal(x.service.status().accountsRevision,1);
    complete({id:'ca_work'});await tick();assert.equal(x.service.status().accountsRevision,2);
    await x.service.disconnect('ca_work');assert.equal(x.service.status().accountsRevision,3);
    await x.service.accounts();assert.equal(x.service.status().accountsRevision,3);
  }finally{await x.cleanup();}
});

test('disconnect removes local grants before requesting remote account deletion',async()=>{
  const x=setup();try{const grant=await x.service.grant(x.store.data.activeBotId,'gmail','ca_work',['GMAIL_LIST_MESSAGES']);
    await x.service.disconnect('ca_work');assert.equal(x.store.data.composio.grants.length,0);assert.deepEqual(x.deletedAccounts,['ca_work']);
    await assert.rejects(x.service.execute(grant.botId,grant.id,'GMAIL_LIST_MESSAGES',{}),/not granted/);
  }finally{await x.cleanup();}
});

test('failed Composio grant creation/edit/revocation restores profile and keeps existing consent/session intact',async()=>{
  const x=setup();let waiting;try{
    const botId=x.store.data.activeBotId,grant=await x.service.grant(botId,'gmail','ca_work',['GMAIL_SEND_EMAIL']);
    await x.service.find(botId,'SEND_EMAIL');
    waiting=x.service.execute(botId,grant.id,'GMAIL_SEND_EMAIL',{to:'pending@example.test'});
    for(let i=0;i<20&&!x.store.data.approvals.some(item=>item.status==='pending');i++)await tick();
    const approval=x.store.data.approvals.find(item=>item.status==='pending'),before=JSON.stringify(x.store.data),disk=profileText(x.store.file),revision=x.store.revision,sessionId=grant.sessionId;
    blockWrites(x.store.file);
    await assert.rejects(x.service.grant(botId,'gmail','ca_work',['GMAIL_LIST_MESSAGES']));await assert.rejects(async ()=>await x.service.revokeGrant(grant.id));
    x.accounts.push({id:'ca_other',toolkit:{slug:'gmail'},alias:'other',status:'ACTIVE',state:{val:{}}});
    await assert.rejects(x.service.grant(botId,'gmail','ca_other',['GMAIL_LIST_MESSAGES']));
    assert.equal(JSON.stringify(x.store.data),before);assert.equal(profileText(x.store.file),disk);assert.equal(x.store.revision,revision);assert.equal(x.store.data.composio.grants[0],grant);assert.equal(grant.sessionId,sessionId);assert.equal(approval.status,'pending');assert.ok(x.sessions.has(sessionId));assert.equal(x.calls.length,0);
    unblockWrites(x.store.file);await x.approvals.respond(approval.id,false);await waiting;
  }finally{unblockWrites(x.store.file);x.approvals.cancelBot(x.store.data.activeBotId);await waiting?.catch(()=>{});await x.cleanup();}
});

test('a grant awaiting remote catalogue/account lookup cannot resurrect a bot being deleted',async()=>{
  const x=setup();try{
    const worker=createBot('Deleting worker');x.store.data.bots.push(worker);await x.store.save();
    const accounts=x.service.accounts.bind(x.service);let release,started;
    const ready=new Promise(resolve=>{started=resolve;}),gate=new Promise(resolve=>{release=resolve;});
    x.service.accounts=async()=>{started();await gate;return accounts();};
    const pending=x.service.grant(worker.id,'gmail','ca_work',['GMAIL_LIST_MESSAGES']);await ready;
    const unlock=x.store.beginBotDeletion(worker.id);release();await assert.rejects(pending,/being deleted/);assert.equal(x.store.data.composio.grants.some(grant=>grant.botId===worker.id),false);unlock();
  }finally{await x.cleanup();}
});
