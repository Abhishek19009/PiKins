import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Store,createBot,closeStores,settleProfiles} from './profile-fixture.mjs';
import {Scheduler} from '../dist/main/agents/scheduler.js';
import {routineTools} from '../dist/main/agents/routine-tools.js';
import {Approvals} from '../dist/main/security/approvals.js';

async function fixture(run){
  const root=mkdtempSync(path.join(tmpdir(),'pikins-routines-'));
  try{await run(new Store(root),root);}finally{await closeStores(root);rmSync(root,{recursive:true,force:true});}
}
const settle=settleProfiles;
const add=(scheduler,botId,name)=>scheduler.add({botId,name,prompt:'Read public news',schedule:{kind:'interval',minutes:2}});

test('startup skips an interrupted occurrence without pausing tomorrow’s schedule',()=>fixture(async(store,root)=>{
  const botId=store.data.activeBotId,now=new Date().setUTCHours(9,0,0,0),tomorrow=now+24*60*60_000,scheduler=new Scheduler(store,async()=>'',()=>{});
  const routine=await add(scheduler,botId,'Daily 9AM');
  await store.transaction(()=>{routine.schedule={kind:'daily',time:'09:00',timezone:'UTC'};routine.running=true;routine.lastRunAt=now;routine.nextRunAt=tomorrow;routine.lastResult='Earlier result retained';});
  await store.close();const reopened=new Store(root),loaded=reopened.routine(routine.id),calls=[];
  assert.equal(loaded.running,false);assert.equal(loaded.enabled,true);assert.equal(loaded.nextRunAt,tomorrow);assert.equal(loaded.lastRunAt,now);assert.equal(loaded.lastResult,'Earlier result retained');
  const restarted=new Scheduler(reopened,async value=>{calls.push(value.id);return 'Next occurrence';},()=>{});
  await restarted.tick(now+60_000);await settle();assert.deepEqual(calls,[]);
  await restarted.tick(tomorrow);await settle();assert.deepEqual(calls,[routine.id]);assert.equal(loaded.enabled,true);assert.equal(loaded.running,false);
}));

test('startup does not re-enable an interrupted routine that was already paused',()=>fixture(async(store,root)=>{
  const scheduler=new Scheduler(store,async()=>'',()=>{}),routine=await add(scheduler,store.data.activeBotId,'Paused interrupted');
  await store.transaction(()=>{routine.running=true;routine.enabled=false;});await store.close();const reopened=new Store(root);
  assert.equal(reopened.routine(routine.id).enabled,false);assert.equal(reopened.routine(routine.id).running,false);
  const restarted=new Scheduler(reopened,async()=>{throw new Error('Must not run');},()=>{});await restarted.tick(Date.now()+7*24*60*60_000);await settle();
}));

test('bots can list and pause their own routines, and pauses persist without recurring runs',()=>fixture(async(store,root)=>{
  const bot=createBot('Worker'),other=createBot('Other');store.data.bots.push(bot,other);await store.save();
  const calls=[];
  const scheduler=new Scheduler(store,async routine=>{calls.push(routine.id);return 'done';},()=>{});
  const own=await add(scheduler,bot.id,'Own'),another=await add(scheduler,bot.id,'Another'),foreign=await add(scheduler,other.id,'Foreign');
  const tools=routineTools(bot,store,scheduler),list=tools.find(t=>t.name==='list_routines'),pause=tools.find(t=>t.name==='pause_routine');
  const listed=await list.execute('list',{});
  assert.deepEqual(JSON.parse(listed.content[0].text).map(r=>r.id),[own.id,another.id]);
  await pause.execute('missing',{});assert.equal(own.enabled,true);
  await pause.execute('foreign',{routineId:foreign.id});assert.equal(foreign.enabled,true);
  const result=await pause.execute('pause',{routineId:own.id});assert.match(result.content[0].text,/Paused Own/);
  assert.equal(own.enabled,false);assert.equal(another.enabled,true);
  await scheduler.tick(own.nextRunAt+10*60_000);await settle();
  assert.deepEqual(calls.sort(),[another.id,foreign.id].sort());
  const reopened=new Store(root);assert.equal(reopened.routine(own.id).enabled,false);
  let resumedCalls=0;const restarted=new Scheduler(reopened,async routine=>{if(routine.id===own.id)resumedCalls++;return 'done';},()=>{});
  await restarted.tick(Date.now()+60*60_000);await settle();assert.equal(resumedCalls,0);
}));

test('pause all is explicit and cannot affect another bot',()=>fixture(async store=>{
  const bot=createBot('Worker'),other=createBot('Other');store.data.bots.push(bot,other);await store.save();
  const scheduler=new Scheduler(store,async()=>'',()=>{});
  const first=await add(scheduler,bot.id,'First'),second=await add(scheduler,bot.id,'Second'),foreign=await add(scheduler,other.id,'Foreign');
  const pause=routineTools(bot,store,scheduler).find(t=>t.name==='pause_routine');
  await pause.execute('ambiguous',{all:true,routineId:first.id});assert.equal(first.enabled,true);assert.equal(second.enabled,true);
  await pause.execute('all',{all:true});assert.equal(first.enabled,false);assert.equal(second.enabled,false);assert.equal(foreign.enabled,true);
}));

test('pausing cancels a queued run permanently, even if the routine is resumed before it drains',()=>fixture(async store=>{
  let release,signal,calls=0;
  const waiting=new Promise(resolve=>release=resolve);
  const scheduler=new Scheduler(store,async(_routine,current)=>{signal=current;await waiting;if(current.aborted)return 'canceled';calls++;return 'done';},()=>{});
  const routine=await add(scheduler,store.data.activeBotId,'Queued');routine.lastResult='previous result';
  await scheduler.tick(routine.nextRunAt);assert.equal(routine.running,true);
  await scheduler.update(routine.id,{enabled:false});assert.equal(signal.aborted,true);
  await scheduler.update(routine.id,{enabled:true});assert.equal(signal.aborted,true);
  release();await settle();assert.equal(calls,0);assert.equal(routine.running,false);assert.equal(routine.lastResult,'previous result');
  await scheduler.tick(routine.nextRunAt);await settle();assert.equal(calls,1);assert.equal(signal.aborted,false);
}));

test('deleting a routine cancels its active run without resurrecting it',()=>fixture(async(store,root)=>{
  let signal;
  const scheduler=new Scheduler(store,async(_routine,current)=>{
    signal=current;await new Promise(resolve=>current.addEventListener('abort',resolve,{once:true}));throw new Error('Canceled');
  },()=>{});
  const routine=await add(scheduler,store.data.activeBotId,'Remove');
  await scheduler.tick(routine.nextRunAt);await scheduler.remove(routine.id);
  assert.equal(signal.aborted,true);await settle();
  assert.equal(store.data.routines.length,0);assert.equal(new Store(root).data.routines.length,0);
}));
