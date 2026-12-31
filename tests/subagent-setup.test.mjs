import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, closeStores, blockWrites, unblockWrites } from './profile-fixture.mjs';
import { SubagentSetupRequests } from '../dist/main/agents/subagent-setup.js';
import { parseSubagentSetup, parseSubagentSettings } from '../dist/shared/agents/subagent-setup.js';
import { Approvals } from '../dist/main/security/approvals.js';
const models = [{key:'fixture/parent',name:'Parent',provider:'fixture',levels:['off','low','high']},{key:'fixture/scout',name:'Scout',provider:'fixture',levels:['off','low','high']},{key:'fixture/work',name:'Worker',provider:'fixture',levels:['off']}];
const choices = { explore:{modelKey:'fixture/scout',thinking:'high'},work:{modelKey:'fixture/work',thinking:'off'} };
async function fixture(work){
 const root=mkdtempSync(path.join(os.tmpdir(),'pikins-setup-')),store=new Store(root),bot=store.data.bots[0],records=[];
 bot.modelKey='fixture/parent';bot.thinking='low';await store.save();
 const setup=new SubagentSetupRequests(store,()=>models,b=>({modelKey:b.modelKey,thinking:b.thinking}));setup.onRecord=r=>records.push(r);
 try{await work({root,store,bot,setup,records});}finally{setup.shutdown();await closeStores(root);rmSync(root,{recursive:true,force:true});}
}

test('one guided form selects workspace first, then atomically saves both agents and resolves concurrent invocations',()=>fixture(async({root,store,bot,setup})=>{
 const first=setup.prepareRun(bot.id),second=setup.prepareRun(bot.id),form=setup.pendingFor(bot.id)[0];
 assert.equal(setup.pendingFor(bot.id).length,1);assert.equal(form.phase,'workspace');assert.deepEqual(form.defaults.explore,{modelKey:'fixture/parent',thinking:'low'});
 await assert.rejects(setup.save(bot.id,form.id,choices),/no longer waiting/);assert.equal(bot.subagentSettings,undefined);
 await store.updateBot(bot.id,b=>{b.workspace=root;});setup.workspaceChanged(bot.id);
 assert.equal(setup.pendingFor(bot.id)[0].phase,'models');await setup.save(bot.id,form.id,choices);
 assert.deepEqual(await Promise.all([first,second]),[true,true]);assert.deepEqual(bot.subagentSettings,choices);assert.equal(setup.pendingFor(bot.id).length,0);
 assert.equal(await setup.prepareRun(bot.id),true);
 await store.updateBot(bot.id,b=>{b.modelKey='fixture/work';b.thinking='off';});assert.deepEqual(bot.subagentSettings,choices);
}));

test('configuration-only works without workspace and reopens with saved choices, not parent defaults',()=>fixture(async({store,bot,setup})=>{
 let pending=setup.request(bot.id,'configure'),form=setup.pendingFor(bot.id)[0];assert.equal(form.phase,'models');assert.equal(bot.workspace,null);
 await setup.save(bot.id,form.id,choices);assert.equal(await pending,true);
 await store.updateBot(bot.id,b=>{b.modelKey='fixture/work';b.thinking='off';});
 pending=setup.request(bot.id,'configure');form=setup.pendingFor(bot.id)[0];assert.deepEqual(form.defaults,choices);
 setup.cancel(bot.id,form.id);assert.equal(await pending,false);assert.deepEqual(bot.subagentSettings,choices);
}));

test('saved choices survive restart and workspace changes; choosing a workspace does not ask for model setup twice',()=>fixture(async({root,store,bot,setup})=>{
 const waiting=setup.request(bot.id,'configure'),form=setup.pendingFor(bot.id)[0];await setup.save(bot.id,form.id,choices);await waiting;
 const run=setup.prepareRun(bot.id),guide=setup.pendingFor(bot.id)[0];assert.equal(guide.phase,'workspace');
 await store.updateBot(bot.id,b=>{b.workspace=root;});setup.workspaceChanged(bot.id);assert.equal(await run,true);assert.deepEqual(bot.subagentSettings,choices);
 await store.flush();const reloaded=new Store(root);assert.deepEqual(reloaded.bot(bot.id).subagentSettings,choices);
}));

test('a concurrent run cannot discard an explicitly requested reconfiguration while choosing workspace',()=>fixture(async({root,store,bot,setup})=>{
 let waiting=setup.request(bot.id,'configure'),form=setup.pendingFor(bot.id)[0];await setup.save(bot.id,form.id,choices);await waiting;
 waiting=setup.request(bot.id,'configure');const run=setup.prepareRun(bot.id);form=setup.pendingFor(bot.id)[0];assert.equal(form.phase,'workspace');
 await store.updateBot(bot.id,b=>{b.workspace=root;});setup.workspaceChanged(bot.id);assert.equal(setup.pendingFor(bot.id)[0].phase,'models');
 await setup.save(bot.id,form.id,choices);assert.deepEqual(await Promise.all([waiting,run]),[true,true]);
}));

test('validation keeps the form open and never partially saves either row',()=>fixture(async({bot,setup})=>{
 const waiting=setup.request(bot.id,'configure'),form=setup.pendingFor(bot.id)[0];
 for(const bad of [{explore:choices.explore},{...choices,work:{modelKey:'missing/model',thinking:'off'}},{...choices,work:{modelKey:'fixture/work',thinking:'high'}},{...choices,extra:'smuggled'}]){
  await assert.rejects(setup.save(bot.id,form.id,bad));assert.equal(bot.subagentSettings,undefined);assert.equal(setup.pendingFor(bot.id).length,1);
 }
 setup.cancel(bot.id,form.id);assert.equal(await waiting,false);await assert.rejects(setup.save(bot.id,form.id,choices),/no longer waiting/);
}));

test('permission revocation is unrelated to saved model choices or an open configuration card',()=>fixture(async({store,bot,setup})=>{
 const waiting=setup.request(bot.id,'configure'),form=setup.pendingFor(bot.id)[0];await setup.save(bot.id,form.id,choices);await waiting;
 const gate=new Approvals(store),next=setup.request(bot.id,'configure');gate.revoke(bot.id);
 assert.deepEqual(bot.subagentSettings,choices);assert.equal(setup.pendingFor(bot.id).length,1);
 setup.cancelBot(bot.id);assert.equal(await next,false);await gate.shutdown();
}));

test('Stop cancels only its waiter; all cancelled waiters save nothing, and shutdown interrupts without replay',()=>fixture(async({bot,setup,records})=>{
 const a=new AbortController(),b=new AbortController(),first=setup.request(bot.id,'configure',a.signal),second=setup.request(bot.id,'configure',b.signal);
 a.abort();assert.equal(await first,false);assert.equal(setup.pendingFor(bot.id).length,1);
 b.abort();assert.equal(await second,false);assert.equal(setup.pendingFor(bot.id).length,0);assert.equal(bot.subagentSettings,undefined);
 const next=setup.request(bot.id,'configure');setup.shutdown();assert.equal(await next,false);assert.equal(records.at(-1).status,'interrupted');
 assert.equal(parseSubagentSetup({...records[0],status:'pending'},true).status,'interrupted');
}));

test('workspace changes invalidate a pending run setup, but not settings-only configuration',()=>fixture(async({root,store,bot,setup})=>{
 await store.updateBot(bot.id,b=>{b.workspace=root;});let waiting=setup.prepareRun(bot.id);
 await store.updateBot(bot.id,b=>{b.workspace=null;});setup.workspaceChanged(bot.id);assert.equal(await waiting,false);
 waiting=setup.request(bot.id,'configure');await store.updateBot(bot.id,b=>{b.workspace=root;});setup.workspaceChanged(bot.id);assert.equal(setup.pendingFor(bot.id).length,1);setup.cancelBot(bot.id);assert.equal(await waiting,false);
}));

test('failed durable commits retain old choices and an actionable form',()=>fixture(async({store,bot,setup})=>{
 const waiting=setup.request(bot.id,'configure'),form=setup.pendingFor(bot.id)[0];blockWrites(store.file);
 await assert.rejects(setup.save(bot.id,form.id,choices));assert.equal(bot.subagentSettings,undefined);assert.equal(setup.pendingFor(bot.id).length,1);
 unblockWrites(store.file);await setup.save(bot.id,form.id,choices);assert.equal(await waiting,true);assert.deepEqual(bot.subagentSettings,choices);
}));

test('cancel during an in-flight commit rolls back the settings and cannot revive work',()=>fixture(async({store,bot,setup})=>{
 let release,entered;const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve),commit=store.writer.commit.bind(store.writer);let held=false;
 store.writer.commit=async(...args)=>{if(!held){held=true;entered();await gate;}return commit(...args);};
 const controller=new AbortController(),waiting=setup.request(bot.id,'configure',controller.signal),form=setup.pendingFor(bot.id)[0],saving=setup.save(bot.id,form.id,choices);
 await started;controller.abort();assert.equal(await waiting,false);release();assert.equal(await saving,false);assert.equal(bot.subagentSettings,undefined);assert.equal(setup.pendingFor(bot.id).length,0);
}));

test('retry tickets are one-shot, task/bot/workspace scoped and never disclose raw tasks to setup metadata',()=>fixture(async({root,store,bot,setup,records})=>{
 await store.updateBot(bot.id,b=>{b.workspace=root;});const ticket={agent:'work',task:'PRIVATE_ORIGINAL_TASK',workspace:root,taskId:'owner',partialChanges:true},id=setup.recordFailure(bot.id,ticket);
 assert.throws(()=>setup.claimRetry(bot.id,id,'other'),/stale/);assert.equal(setup.claimRetry(bot.id,id,'owner').task,ticket.task);assert.throws(()=>setup.claimRetry(bot.id,id,'owner'),/stale/);
 const waiting=setup.request(bot.id,'retry',undefined,{taskId:'owner'},true),form=setup.pendingFor(bot.id)[0];assert.equal(form.partialChanges,true);assert.equal(JSON.stringify(form).includes(ticket.task),false);setup.cancelBot(bot.id);await waiting;
 assert.ok(records.every(record=>!JSON.stringify(record).includes(ticket.task)));
}));

test('settings and display schemas reject hidden payloads',()=>{
 assert.equal(parseSubagentSettings({...choices,credentials:'secret'}),undefined);
 assert.equal(parseSubagentSettings({...choices,explore:{...choices.explore,instructions:'secret'}}),undefined);
 assert.equal(parseSubagentSetup({id:'x',botId:'b',createdAt:1,status:'pending',phase:'models',mode:'run',defaults:choices,task:'raw'}),undefined);
});
