import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, createBot, closeStores, profileText, writeProfile, settleProfiles, blockWrites, unblockWrites } from './profile-fixture.mjs';
import { Docfoo, invokeDocfoo } from '../dist/main/docfoo/docfoo.js';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { DOCFOO_QUERY_PROGRESS_CAPABILITY, DOCFOO_QUERY_PROGRESS_SCHEMA, DOCFOO_QUERY_PROGRESS_PREFIX, parseDocfooQueryProgress, docfooQueryProgressText } from '../dist/shared/docfoo/docfoo-query-progress.js';

const line=(phase,seq,extra={})=>DOCFOO_QUERY_PROGRESS_PREFIX+JSON.stringify({schema:DOCFOO_QUERY_PROGRESS_SCHEMA,phase,seq,...extra});
const waitFor=async(predicate)=>{for(let i=0;i<100&&!predicate();i++)await new Promise(resolve=>setTimeout(resolve,5));assert.ok(predicate(),'fixture did not reach its expected state');};

async function fixture(work,supported=true){
  const root=mkdtempSync(path.join(os.tmpdir(),'docfoo-query-progress-'));let service;
  try{
    const store=new Store(root),library=path.join(root,'library');mkdirSync(path.join(library,'resources'),{recursive:true});Object.assign(store.data.docfoo,{library,executable:'fixture.exe'});await store.save();
    const requests=[];let changes=0;
    const execute=async(_config,args,options)=>{
      if(args[1]==='--status')return {built:['Library','Other'],capabilities:supported?[DOCFOO_QUERY_PROGRESS_CAPABILITY]:[]};
      if(args[0]==='resources')return {tree:[]};if(args[0]==='model')return {key:'fixture/model'};if(args[0]==='setup')return {ready:true};
      assert.ok(args[1]?.startsWith('--query='));
      return new Promise((resolve,reject)=>{
        const scope=args[args.indexOf('--scope')+1];
        requests.push({args,options,finish:(answer='Completed answer')=>resolve({scope,answer_markdown:answer,model:'fixture/model'}),fail:()=>reject(new Error('Provider failed'))});
        options.signal.addEventListener('abort',()=>reject(new Error('DocFoo request stopped')),{once:true});
      });
    };
    service=new Docfoo(store,()=>{changes++;},execute);await service.refresh();await service.selectGraph('Library');
    await work({root,store,service,requests,changes:()=>changes});
  }finally{await service?.shutdown();await closeStores(root);rmSync(root,{recursive:true,force:true});}
}

test('only bounded content-free versioned progress frames become friendly live statuses',()=>{
  assert.equal(docfooQueryProgressText('waiting'),"Waiting for writer LLM's response…");
  for(const [index,phase] of ['starting','searching','routing','selecting','traversing','preparing','waiting','writing','finalizing'].entries()){
    assert.deepEqual(parseDocfooQueryProgress(line(phase,index+1)),{phase,seq:index+1});assert.ok(docfooQueryProgressText(phase).endsWith('…'));
  }
  for(const input of ['provider diagnostic: PRIVATE','data: {"answer":"PRIVATE"}','DOCFOO_QUERY_PROGRESS {',line('unknown',1),line('writing',0),line('writing',Infinity),line('writing',1.5),line('writing',1001),line('writing','2'),line('writing',1,{text:'PRIVATE'}),line('writing',1,{schema:'wrong/1'}),line('writing',1)+' '.repeat(512),' '+line('writing',1)])assert.equal(parseDocfooQueryProgress(input),undefined,input);
});

test('answer snapshots appear before completion, without per-token saves, and final citations replace the draft in place',()=>fixture(async({root,store,service,requests})=>{
  const events=[],pending=service.query('question',undefined,undefined,undefined,undefined,event=>events.push(event));void pending.catch(()=>{});
  await waitFor(()=>requests.length===1);assert.deepEqual(service.messages().map(m=>m.role),['user']);
  const request=requests[0];assert.ok(request.args.includes('--stream'));assert.ok(!request.args.includes('--progress'));
  const revision=store.revision;
  request.options.answer('The answer ');const first=service.messages().at(-1);
  assert.equal(first.text,'The answer ');assert.equal(first.responseState,'streaming');assert.match(service.activity,/Writing the answer/);
  request.options.answer('The answer [S1]');const second=service.messages().at(-1);assert.equal(second.id,first.id);assert.equal(second.text,'The answer [S1]');
  assert.equal(store.revision,revision);assert.equal(JSON.stringify(JSON.parse(profileText(store.file)).docfoo).includes('The answer'),false);
  request.finish('The answer [Library/book.md:1-2]');await pending;
  assert.equal(service.messages().at(-1).id,first.id);assert.equal(service.messages().at(-1).text,'The answer [Library/book.md:1-2]');assert.equal(service.messages().at(-1).responseState,undefined);
  assert.equal(events.at(-1).state,'done');assert.equal(Reflect.get(service,'answers').size,0);
  request.options.answer('LATE');assert.equal(service.messages().at(-1).text,'The answer [Library/book.md:1-2]');assert.equal(new Store(root).data.docfoo.queries[0].status,'done');
}));

test('unknown lines, duplicate phases and out-of-order frames do not publish or expose diagnostics',()=>fixture(async({service,requests,changes})=>{
  const pending=service.query('question');await waitFor(()=>requests.length===1);const progress=requests[0].options.progress;
  progress(line('waiting',5));const previous=service.activity,baseline=changes();
  for(const input of [line('routing',4),line('writing',5),line('waiting',6),'PRIVATE provider error',line('writing',7,{text:'PRIVATE answer'})])progress(input);
  assert.equal(service.activity,previous);assert.equal(changes(),baseline);assert.ok(!JSON.stringify(service.snapshot()).includes('PRIVATE'));
  progress(line('writing',7));assert.equal(service.activity,previous);requests[0].options.answer('Actual answer');assert.match(service.activity,/Writing the answer/);requests[0].finish();await pending;
}));

test('queue and scope pinning keep only the active query in the icon activity',()=>fixture(async({store,service,requests})=>{
  const first=service.query('first');await waitFor(()=>requests.length===1);const second=service.query('second');await service.selectGraph('Other');
  requests[0].options.answer('First reply so far');assert.match(service.activity,/Writing the answer/);assert.deepEqual(service.messages().map(m=>({role:m.role,text:m.text})),[{role:'user',text:'first'},{role:'assistant',text:'First reply so far'},{role:'user',text:'second'}]);
  assert.deepEqual(store.data.docfoo.queries.map(q=>({scope:q.scope,status:q.status})),[{scope:'Library',status:'running'},{scope:'Library',status:'queued'}]);
  requests[0].finish();await first;await waitFor(()=>requests.length===2);assert.equal(requests[1].args.at(-1),'Library');assert.equal(service.activity,'DocFoo · querying Library');assert.equal(service.messages().filter(m=>m.role==='assistant').length,1);
  requests[0].options.answer('Late first draft');assert.equal(service.activity,'DocFoo · querying Library');
  requests[1].finish();await second;
}));

test('Stop ignores late progress and removes temporary status for active and queued queries',()=>fixture(async({store,service,requests,changes})=>{
  const first=service.query('first'),firstRejected=assert.rejects(first,/stopped/);await waitFor(()=>requests.length===1);
  const second=service.query('second'),secondRejected=assert.rejects(second,/stopped/);requests[0].options.progress(line('waiting',1));service.cancel();
  await Promise.all([firstRejected,secondRejected]);const baseline=changes();requests[0].options.progress(line('writing',99));assert.equal(changes(),baseline);
  assert.equal(requests.length,1);assert.ok(store.data.docfoo.queries.every(q=>q.status==='cancelled'));assert.equal(Reflect.get(service,'queryProgress').size,0);assert.ok(service.messages().at(-1).text.includes('stopped'));
}));

test('older CLI remains usable without passing an unsupported progress flag or inventing stages',()=>fixture(async({service,requests})=>{
  assert.equal(service.snapshot().queryProgressSupported,false);const pending=service.query('question');await waitFor(()=>requests.length===1);assert.ok(!requests[0].args.includes('--progress'));assert.ok(requests[0].args.includes('--stream'));
  requests[0].options.progress(line('writing',1));assert.equal(service.activity,'DocFoo · querying Library');assert.deepEqual(service.messages().map(m=>m.role),['user']);requests[0].finish();await pending;
},false));

test('terminal failed, interrupted and cancelled query diagnostics remain visible',()=>fixture(async({store,service})=>{
  for(const status of ['failed','interrupted','cancelled'])store.data.docfoo.queries.push({id:status,query:`${status} question`,library:store.data.docfoo.library,scope:'Library',createdAt:1,status,error:`Original ${status} diagnostic`});
  await store.save();assert.deepEqual(service.messages().filter(m=>m.role==='assistant').map(m=>m.text),['Original failed diagnostic','Original interrupted diagnostic','Original cancelled diagnostic']);
  delete store.data.docfoo.queries[1].error;await store.save();assert.ok(service.messages().some(m=>m.text==='Interrupted · Library'));assert.ok(!service.messages().some(m=>m.text.includes('Querying')));
}));

test('the answer projection remains visible while its final commit is pending',()=>fixture(async({store,service,requests})=>{
  const pending=service.query('Held final commit');await waitFor(()=>requests.length===1);requests[0].options.answer('Visible draft');
  let release,entered;const gate=new Promise(resolve=>{release=resolve;}),started=new Promise(resolve=>{entered=resolve;}),commit=store.writer.commit.bind(store.writer);
  store.writer.commit=async(changes,revision)=>{if(changes.put.some(row=>row.table==='docfoo_queries'&&row.value.status==='done')){entered();await gate;}return commit(changes,revision);};
  try{requests[0].finish('Final saved answer');await started;assert.equal(service.messages().at(-1).text,'Visible draft');assert.equal(service.busy,true);}
  finally{release();}
  await pending;store.writer.commit=commit;assert.equal(service.messages().at(-1).text,'Final saved answer');
}));

test('process runner forwards split stderr frames before final stdout JSON',async()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'docfoo-progress-pipe-'));
  try{
    const file=path.join(root,'process.cjs'),frame=line('waiting',1);
    writeFileSync(file,`process.stderr.write(${JSON.stringify(frame.slice(0,24))});setTimeout(()=>process.stderr.write(${JSON.stringify(frame.slice(24)+'\n')}),25);setTimeout(()=>console.log(JSON.stringify({ok:true,schema:'docfoo.cli/1',command:'kg.query',data:{answer:'complete'}})),200);`);
    let received,completed=false;const pending=invokeDocfoo({executable:process.execPath,library:root},['kg'],{signal:new AbortController().signal,command:'kg.query',progress:text=>{received=parseDocfooQueryProgress(text);assert.equal(completed,false);}},(exe,args,options)=>spawn(exe,[file,...args],options)).then(result=>{completed=true;return result;});
    await waitFor(()=>!!received);assert.deepEqual(received,{phase:'waiting',seq:1});assert.equal((await pending).answer,'complete');
  }finally{await closeStores(root);rmSync(root,{recursive:true,force:true});}
});
