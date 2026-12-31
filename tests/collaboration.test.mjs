import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store, createBot, closeStores, until } from './profile-fixture.mjs';
import { Collaboration } from '../dist/main/agents/collaboration.js';

async function fixture(fn){
  const root=mkdtempSync(path.join(tmpdir(),'pikins-team-')),store=new Store(root);
  const roster=['Writer','PDF Bot','Researcher','Reviewer'].map(name=>createBot(name));store.data.bots.push(...roster);await store.save();
  let handler=async()=> 'Targeted answer.';let changes=0;
  const coordinator=new Collaboration(store,async(task,question)=>{
    try{if(task.controller.signal.aborted)throw new Error('Cancelled before starting');coordinator.begin(task);coordinator.started(task,`session:${task.botId}`);return await handler(task,question);}
    finally{coordinator.finish(task);}
  },(task,exchange)=>{exchange.fromEntryId=`anchor:${exchange.id}`;exchange.fromSessionId=`session:${task.botId}`;},()=>{changes++;});
  const [writer,pdf,researcher,reviewer]=roster;
  const active=bot=>{const task=coordinator.task(bot.id);coordinator.begin(task);return task;};
  try{return await fn({store,coordinator,writer,pdf,researcher,reviewer,active,setHandler:fn=>{handler=fn;},changes:()=>changes,root});}
  finally{coordinator.shutdown();await closeStores(root);rmSync(root,{recursive:true,force:true});}
}

test('any ordinary bot can ask a specialist directly and follow up in the same thread',()=>fixture(async({store,coordinator,writer,pdf,active,setHandler})=>{
  const root=active(writer),requests=[];setHandler(async(task,question)=>{assert.equal(task.botId,pdf.id);requests.push(question);return `Specific answer ${requests.length}`;});
  const first=await coordinator.request(writer.id,'@pdf-bot','What is the threshold?');
  const second=await coordinator.request(writer.id,pdf.id,'Which page supports it?');
  assert.equal(first.answer,'Specific answer 1');assert.equal(second.exchange.threadId,first.exchange.id);assert.equal(root.root.requests,2);
  assert.ok(store.data.handoffs.every(exchange=>exchange.status==='done'&&exchange.fromId===writer.id&&exchange.toId===pdf.id));
  assert.deepEqual(requests,['What is the threshold?','Which page supports it?']);coordinator.finish(root);
}));

test('nested requests use a shared per-task budget and cannot call back into a waiting ancestor',()=>fixture(async({coordinator,writer,pdf,researcher,active,setHandler})=>{
  const root=active(writer);setHandler(async(task)=>{
    if(task.botId===pdf.id){await assert.rejects(coordinator.request(pdf.id,'@writer','Need clarification'),/waiting cycle/);return (await coordinator.request(pdf.id,'@researcher','Verify this fact')).answer;}
    assert.equal(task.botId,researcher.id);assert.equal(task.depth,2);return 'Verified fact';
  });
  const result=await coordinator.request(writer.id,'@pdf-bot','Get the needed fact');assert.equal(result.answer,'Verified fact');assert.equal(root.root.requests,2);coordinator.finish(root);
}));

test('the wait-for graph rejects cycles between unrelated concurrent roots as well as same-root cycles',()=>fixture(async({coordinator,writer,pdf,active,setHandler})=>{
  const a=active(writer),b=active(pdf);let release;const gate=new Promise(resolve=>{release=resolve;});setHandler(async()=>{await gate;return 'Finished';});
  const pending=coordinator.request(writer.id,'@pdf-bot','First request');
  await until(()=>coordinator.waitingOn(writer.id)===pdf.id);coordinator.begin(b);assert.notEqual(coordinator.current(pdf.id).root.id,a.root.id);
  await assert.rejects(coordinator.request(pdf.id,'@writer','Would create B-A-B'),/waiting cycle/);
  release();await pending;coordinator.finish(a);coordinator.finish(b);
}));

test('request count and depth limits are per root, not global or per Chief',()=>fixture(async({coordinator,writer,pdf,researcher,reviewer,active,setHandler,store})=>{
  const root=active(writer);for(let i=0;i<12;i++)await coordinator.request(writer.id,'@pdf-bot',`Question ${i}`);
  await assert.rejects(coordinator.request(writer.id,'@pdf-bot','Thirteenth'),/12-request/);coordinator.finish(root);
  const another=active(writer);setHandler(async(task)=>{
    if(task.botId===pdf.id)return (await coordinator.request(pdf.id,'@researcher','Nested')).answer;
    if(task.botId===researcher.id)return (await coordinator.request(researcher.id,'@reviewer','Third level')).answer;
    await assert.rejects(coordinator.request(reviewer.id,'@chief','Fourth level'),/3-level/);return 'Within limits';
  });
  assert.equal((await coordinator.request(writer.id,'@pdf-bot','New root')).answer,'Within limits');assert.equal(another.root.requests,3);assert.equal(store.data.handoffs.at(-1).status,'done');coordinator.finish(another);
}));

test('Stop cancels a related active subtree and leaves unrelated tasks untouched',()=>fixture(async({coordinator,writer,pdf,researcher,reviewer,active,setHandler,store})=>{
  const root=active(writer),unrelated=active(reviewer);let started;const began=new Promise(resolve=>{started=resolve;});
  setHandler(async(task)=>{
    if(task.botId===pdf.id)return (await coordinator.request(pdf.id,'@researcher','Nested work')).answer;
    started();await new Promise(resolve=>task.controller.signal.addEventListener('abort',resolve,{once:true}));throw new Error('Aborted nested work');
  });
  const pending=coordinator.request(writer.id,'@pdf-bot','Get information');await began;coordinator.stop(writer.id);
  await assert.rejects(pending,/stopped|Aborted/);assert.equal(unrelated.controller.signal.aborted,false);
  assert.ok(store.data.handoffs.every(exchange=>exchange.status==='cancelled'));assert.equal(root.controller.signal.aborted,true);coordinator.finish(root);coordinator.finish(unrelated);
}));

test('failed or interrupted exchanges remain durable, do not replay, and have quiet unread state',()=>fixture(async({store,coordinator,writer,pdf,active,setHandler,root})=>{
  store.data.activeBotId=writer.id;const task=active(writer);setHandler(async()=>{throw new Error('Recipient could not answer');});
  await assert.rejects(coordinator.request(writer.id,'@pdf-bot','Specific question'),/could not answer/);
  const exchange=store.data.handoffs.at(-1);assert.equal(exchange.status,'failed');const chief=store.data.bots.find(bot=>bot.role==='chief');assert.deepEqual(new Set(exchange.unreadFor),new Set([pdf.id,chief.id]));
  await coordinator.markRead(pdf.id);assert.deepEqual(exchange.unreadFor,[chief.id]);await coordinator.markRead(chief.id);assert.deepEqual(exchange.unreadFor,[]);coordinator.finish(task);
  exchange.status='running';await store.save();const reopened=new Store(root);
  assert.equal(reopened.data.handoffs.at(-1).status,'interrupted');assert.match(reopened.data.handoffs.at(-1).answer,/interrupted/);
}));

test('long successful teammate answers are returned and durably saved in full',()=>fixture(async({root,store,coordinator,writer,active,setHandler})=>{
  const task=active(writer),text='Report 🙂 '.repeat(10000)+'\nEND_SENTINEL';setHandler(async()=>text);
  try{const result=await coordinator.request(writer.id,'@pdf-bot','Full report');assert.equal(result.answer,text);assert.equal(result.exchange.answer,text);await store.flush();const reopened=new Store(root);assert.equal(reopened.data.handoffs.at(-1).answer,text);}
  finally{coordinator.finish(task);}
}));

test('invalid/self/ambiguous contacts fail before recording an exchange or spending request budget',()=>fixture(async({store,coordinator,writer,active})=>{
  const task=active(writer);
  for(const [reference,question] of [['@writer','Self'],['@missing','Unknown'],['@pdf-bot',''],['@pdf-bot','x'.repeat(12001)]])await assert.rejects(coordinator.request(writer.id,reference,question));
  assert.equal(task.root.requests,0);assert.equal(store.data.handoffs.length,0);coordinator.finish(task);
}));

test('delivery source follows nested requests without changing independent app work',()=>fixture(async({coordinator,writer,pdf,researcher,setHandler,store})=>{
  const parent=coordinator.task(writer.id,undefined,undefined,undefined,false,'telegram');coordinator.begin(parent);
  setHandler(async task=>{assert.equal(task.deliverySource,'telegram');if(task.botId===pdf.id)return (await coordinator.request(pdf.id,researcher.id,'Check evidence')).answer;return 'Verified';});
  assert.equal((await coordinator.request(writer.id,pdf.id,'Research')).answer,'Verified');
  assert.ok(store.data.handoffs.every(exchange=>exchange.deliverySource==='telegram'));
  const independent=coordinator.task(researcher.id);assert.equal(independent.deliverySource,'app');coordinator.finish(independent);coordinator.finish(parent);
}));

test('detached reports retain their original source after the root ends and Chief returns to the app',()=>fixture(async({coordinator,pdf,setHandler,store})=>{
  const chief=store.data.bots.find(bot=>bot.role==='chief'),parent=coordinator.task(chief.id,undefined,undefined,undefined,false,'telegram');coordinator.begin(parent);
  let release;const gate=new Promise(resolve=>{release=resolve;});setHandler(async task=>{assert.equal(task.deliverySource,'telegram');await gate;return 'Finished original request';});
  const exchange=await coordinator.dispatch(chief.id,pdf.id,'Background research');coordinator.finish(parent);
  const app=coordinator.task(chief.id);coordinator.begin(app);release();await until(()=>exchange.status==='done');
  const report=coordinator.resultTask(chief.id,exchange);
  assert.equal(exchange.deliverySource,'telegram');assert.equal(report.deliverySource,'telegram');assert.equal(report.root.id,exchange.rootId);
  assert.equal(coordinator.current(chief.id),app);assert.equal(app.deliverySource,'app');coordinator.finish(report);coordinator.finish(app);
}));
