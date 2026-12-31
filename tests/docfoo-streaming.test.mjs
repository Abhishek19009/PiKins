import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { Docfoo, invokeDocfoo } from '../dist/main/docfoo/docfoo.js';
import { Store, createBot, closeStores, profileText, writeProfile, settleProfiles, blockWrites, unblockWrites } from './profile-fixture.mjs';

const waitFor=async fn=>{for(let i=0;i<200&&!fn();i++)await new Promise(resolve=>setTimeout(resolve,5));assert.ok(fn());};

test('DocFoo forwards arbitrary stderr chunks immediately, even without line breaks, while final JSON remains authoritative',async()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'docfoo-stream-pipe-'));
  try{
    const file=path.join(root,'fixture.cjs');
    writeFileSync(file,`process.stderr.write('Early answer ');setTimeout(()=>process.stderr.write('😀 [S1]'),30);setTimeout(()=>console.log(JSON.stringify({schema:'docfoo.cli/1',ok:true,command:'kg.query',data:{answer_markdown:'Early answer 😀 [book.md:1-2]'}})),200);`);
    const snapshots=[];let completed=false;
    const pending=invokeDocfoo({executable:process.execPath,library:root},['kg','--stream'],{signal:new AbortController().signal,command:'kg.query',progress:()=>assert.fail('answer text is not progress'),answer:text=>{assert.equal(completed,false);snapshots.push(text);}},(exe,args,options)=>spawn(exe,[file,...args],options)).then(result=>{completed=true;return result;});
    await waitFor(()=>snapshots.length>=1);assert.equal(completed,false);assert.equal(snapshots[0],'Early answer ');
    const result=await pending;assert.equal(snapshots.at(-1),'Early answer 😀 [S1]');assert.equal(result.answer_markdown,'Early answer 😀 [book.md:1-2]');
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('known process secrets split across answer chunks remain redacted',async()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'docfoo-stream-secret-'));
  try{
    const file=path.join(root,'fixture.cjs'),secret='fixture-credential-12345678';
    writeFileSync(file,`process.stderr.write('Answer '+process.env.FIXTURE_KEY.slice(0,10));setTimeout(()=>process.stderr.write(process.env.FIXTURE_KEY.slice(10)+' '),25);setTimeout(()=>console.log(JSON.stringify({schema:'docfoo.cli/1',ok:true,command:'kg.query',data:{answer_markdown:'safe'}})),50);`);
    const snapshots=[];await invokeDocfoo({executable:process.execPath,library:root,secrets:[secret],env:{FIXTURE_KEY:secret}},['kg','--stream'],{signal:new AbortController().signal,command:'kg.query',progress:()=>{},answer:text=>snapshots.push(text)},(exe,args,options)=>spawn(exe,[file,...args],options));
    assert.ok(snapshots.length>=1);assert.ok(snapshots.every(text=>!text.includes(secret)&&!text.includes(secret.slice(0,10))));
  }finally{rmSync(root,{recursive:true,force:true});}
});

for(const stopped of [false,true])test(`DocFoo ${stopped?'Stop':'failure'} retains only the streamed incomplete answer, persists once, and rejects late chunks`,async()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'docfoo-stream-interrupt-'));let service;
  try{
    const store=new Store(root),library=path.join(root,'library');mkdirSync(path.join(library,'resources'),{recursive:true});Object.assign(store.data.docfoo,{executable:'fixture.exe',library});await store.save();
    let options,fail;const execute=async(_config,args,opts)=>{
      if(args[1]==='--status')return {built:['Library']};if(args[0]==='resources')return {tree:[]};if(args[0]==='setup')return {ready:true};if(args[0]==='model')return {key:'fixture/model'};
      options=opts;return new Promise((_resolve,reject)=>{fail=()=>reject(new Error('Provider disconnected'));opts.signal.addEventListener('abort',()=>reject(new Error('DocFoo request stopped')),{once:true});});
    };
    service=new Docfoo(store,()=>{},execute);await service.refresh();await service.selectGraph('Library');
    const events=[],pending=service.query('Question',undefined,undefined,undefined,undefined,event=>events.push(event)),rejected=assert.rejects(pending);
    await waitFor(()=>options);const revision=store.revision;options.answer('Evidence found so far');assert.equal(store.revision,revision);
    assert.equal(JSON.parse(profileText(store.file)).docfoo.queries[0].partialAnswer,undefined);
    if(stopped)service.cancel();else fail();await rejected;
    const rows=service.messages();assert.equal(rows[1].text,'Evidence found so far');assert.equal(rows[1].responseState,stopped?'stopped':'failed');assert.equal(rows[1].docfooQueryId,undefined);
    assert.equal(events.at(-1).state,stopped?'stopped':'failed');options.answer('LATE');assert.equal(service.messages()[1].text,'Evidence found so far');
    assert.equal(new Store(root).data.docfoo.queries[0].partialAnswer,'Evidence found so far');assert.equal(Reflect.get(service,'answers').size,0);
  }finally{await service?.shutdown();await closeStores(root);rmSync(root,{recursive:true,force:true});}
});
