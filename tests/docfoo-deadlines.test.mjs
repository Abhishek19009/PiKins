import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DocfooProcessRunner, DOCFOO_DEADLINES, docfooDeadline, DocfooTerminationError } from '../dist/main/docfoo/docfoo-process.js';
import { Docfoo } from '../dist/main/docfoo/docfoo.js';
import { spawnOwnedProcess } from '../dist/main/runtime/owned-process.js';
import { Store, closeStores } from './profile-fixture.mjs';
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const child=()=>Object.assign(new EventEmitter(),{pid:123,stdout:new PassThrough(),stderr:new PassThrough(),exitCode:null,signalCode:null});
const config={executable:'fixture.exe',library:process.cwd()};
const options=(command='kg.status')=>({command,signal:new AbortController().signal,progress:()=>{},timeoutMs:20,terminationTimeoutMs:25});
const respond=(process,command,data={})=>{process.stdout.write(JSON.stringify({schema:'docfoo.cli/1',command,ok:true,data}));process.exitCode=0;process.emit('close',0);};

for(const command of ['kg.status','resources.list','model','unknown'])test(`${command} uses the short metadata deadline`,()=>assert.equal(docfooDeadline(command),DOCFOO_DEADLINES.metadata));
test('setup checks are metadata probes; scans, index, setup and queries have distinct finite long-operation budgets',()=>{
  assert.equal(docfooDeadline('setup',['setup','--check']),DOCFOO_DEADLINES.metadata);
  for(const [command,key] of [['scan','scan'],['kg.index','index'],['kg.query','query'],['setup','setup']]){assert.equal(docfooDeadline(command),DOCFOO_DEADLINES[key]);assert.ok(docfooDeadline(command)>DOCFOO_DEADLINES.metadata);}
});

for(const command of ['kg.status','kg.query','scan','kg.index','setup'])test(`a hung ${command} times out, drains verified cleanup and releases process ownership`,async()=>{
  const process=child();let stops=0;const runner=new DocfooProcessRunner({spawn:()=>process,wait:async()=>{},terminate:async()=>{stops++;process.emit('close',null);}});
  await assert.rejects(runner.execute(config,['fixture'],options(command)),error=>!(error instanceof DocfooTerminationError)&&/timed out/.test(error.message)&&/do not automatically retry/.test(error.message));
  await tick();assert.equal(stops,1);assert.equal(runner.busy,false);await runner.shutdown();
});

test('ordinary parent completion retains ownership until its descendant group drains',async()=>{
  const process=child(),gate=deferred();let ended=false;const runner=new DocfooProcessRunner({spawn:()=>process,wait:()=>gate.promise,terminate:async()=>{gate.resolve();}});
  const result=runner.execute(config,['fixture'],{...options(),timeoutMs:5000});void result.then(()=>{ended=true;});respond(process,'kg.status',{built:[]});await tick();assert.equal(ended,false);assert.equal(runner.busy,true);
  gate.resolve();assert.deepEqual(await result,{built:[]});await tick();assert.equal(runner.busy,false);await runner.shutdown();
});

for(const hang of ['termination helper','process close','descendant verification'])test(`a hung ${hang} blocks work/Quit with bounded errors and retries the retained handle`,async()=>{
  const process=child();let stops=0,succeed=false,spawns=0;
  const runner=new DocfooProcessRunner({spawn:()=>{spawns++;return process;},terminate:async()=>{stops++;if(!succeed&&hang==='termination helper')await new Promise(()=>{});if(succeed||hang==='descendant verification')process.emit('close',null);},wait:async(_child,expired)=>{if(!succeed&&hang==='descendant verification')while(!expired())await new Promise(resolve=>setTimeout(resolve,2));}});
  await assert.rejects(runner.execute(config,['fixture'],options()),/could not be verified/);assert.equal(runner.busy,true);
  await assert.rejects(runner.execute(config,['no second process'],options()),/could not be verified/);assert.equal(spawns,1);
  await assert.rejects(runner.shutdown(),/Quit is blocked/);assert.equal(stops,2);assert.equal(runner.busy,true);
  succeed=true;await runner.shutdown();assert.equal(stops,3);assert.equal(runner.busy,false);await assert.rejects(runner.execute(config,[],options()),/closing/);
});

test('concurrent shutdown callers share one cleanup attempt and failed cleanup remains retryable',async()=>{
  const process=child();let stops=0,succeed=false;
  const runner=new DocfooProcessRunner({spawn:()=>process,wait:async()=>{},terminate:async()=>{stops++;if(succeed)process.emit('close',null);}}),result=runner.execute(config,[],{...options(),timeoutMs:5000});void result.catch(()=>{});
  const results=await Promise.allSettled([runner.shutdown(),runner.shutdown()]);assert.ok(results.every(result=>result.status==='rejected'));assert.equal(stops,1);assert.equal(runner.busy,true);
  succeed=true;await runner.shutdown();assert.equal(stops,2);assert.equal(runner.busy,false);await assert.rejects(result,/could not be verified/);
});

test('callback failures and excessive output stop the owned process rather than escaping or accumulating output',async()=>{
  for(const mode of ['callback','output']){
    const process=child();let stops=0;const runner=new DocfooProcessRunner({spawn:()=>process,wait:async()=>{},terminate:async()=>{stops++;process.emit('close',null);}});
    const result=runner.execute(config,[],{...options(),timeoutMs:5000,progress:()=>{throw new Error('UI callback failed');}});
    if(mode==='callback')process.stderr.write('Progress\n');else process.stdout.write('x'.repeat(16*1024*1024+1));
    await assert.rejects(result,mode==='callback'?/UI callback failed/:/16 MB/);assert.equal(stops,1);await runner.shutdown();
  }
});

test('already-aborted and unsupported deadline requests never spawn a process',async()=>{
  let spawns=0;const runner=new DocfooProcessRunner({spawn:()=>{spawns++;return child();}}),controller=new AbortController();controller.abort();
  await assert.rejects(runner.execute(config,[],{...options(),signal:controller.signal}));
  for(const timeoutMs of [0,-1,NaN,Infinity,2147483648])await assert.rejects(runner.execute(config,[],{...options(),timeoutMs}),/deadlines/);
  assert.equal(spawns,0);await runner.shutdown();
});

test('cancellation raced inside spawn is observed after listener registration and completes cleanup',async()=>{
  const process=child(),controller=new AbortController();let stops=0;
  const runner=new DocfooProcessRunner({spawn:()=>{controller.abort();return process;},wait:async()=>{},terminate:async()=>{stops++;queueMicrotask(()=>process.emit('close',null));}});
  await assert.rejects(runner.execute(config,[],{...options(),signal:controller.signal}),/stopped/);assert.equal(stops,1);await runner.shutdown();
});

for(const verified of [true,false])test(`DocFoo FIFO ${verified?'resumes after verified timeout cleanup':'blocks queued work and Quit until retry verifies cleanup'}`,async()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'pikins-docfoo-fifo-'));let service,runner,succeed=verified;const children=[];
  try{
    mkdirSync(path.join(root,'resources'));const store=new Store(root);store.data.docfoo.executable='fixture.exe';store.data.docfoo.library=root;await store.save();
    runner=new DocfooProcessRunner({spawn:(_exe,args)=>{const process=child();children.push(process);if(children.length>1)queueMicrotask(()=>{const command=args[4]==='kg'?'kg.status':args[4]==='resources'?'resources.list':args[4];respond(process,command,command==='kg.status'?{built:[]}:command==='resources.list'?{tree:[]}:command==='setup'?{ready:true,missing:[]}:{});});return process;},wait:async()=>{},terminate:async process=>{if(succeed)process.emit('close',null);}});
    service=new Docfoo(store,()=>{},(config,args,call)=>runner.execute(config,args,{...call,timeoutMs:20,terminationTimeoutMs:25}),undefined,runner);
    const first=service.refresh(),second=service.refresh();void first.catch(()=>{});void second.catch(()=>{});
    await assert.rejects(first,verified?/timed out/:/could not be verified/);
    if(verified){await second;assert.ok(children.length>1);assert.equal(service.busy,false);await service.shutdown();}
    else{await assert.rejects(second,/stopped/);assert.equal(children.length,1);assert.equal(service.busy,true);assert.match(service.snapshot().error,/could not be verified/);await assert.rejects(service.shutdown(),/retry Quit/);succeed=true;await service.shutdown();assert.equal(service.busy,false);}
  }finally{succeed=true;await service?.shutdown();await runner?.shutdown();await closeStores(root);rmSync(root,{recursive:true,force:true});}
});

test('real supervised DocFoo timeout kills descendants and prevents late external output',{timeout:25000},async()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'pikins-docfoo-owned-')),marker=path.join(root,'late'),ready=deferred();let pid=0,runner;
  try{
    const file=path.join(root,'fixture.cjs');writeFileSync(file,`const c=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify("setTimeout(()=>require('node:fs').writeFileSync("+JSON.stringify(marker)+",'SIDE EFFECT'),12000);setInterval(()=>{},1000)")}],{stdio:'ignore'});console.error('DESCENDANT='+c.pid);setInterval(()=>{},1000);`);
    runner=new DocfooProcessRunner({spawn:(exe,args,options)=>spawnOwnedProcess(exe,[file,...args],options.env,options.cwd)});
    const result=runner.execute({executable:process.execPath,library:root},[],{signal:new AbortController().signal,command:'kg.query',timeoutMs:6000,terminationTimeoutMs:10000,progress:text=>{const found=/DESCENDANT=(\d+)/.exec(text);if(found){pid=Number(found[1]);ready.resolve();}}});void result.catch(()=>{});
    await Promise.race([ready.promise,result.then(()=>{throw new Error('Exited before descendant');})]);assert.ok(pid>0);await assert.rejects(result,/timed out/);await runner.shutdown();
    let alive=true;for(let i=0;i<100&&alive;i++){try{process.kill(pid,0);await new Promise(resolve=>setTimeout(resolve,10));}catch{alive=false;}}
    assert.equal(alive,false,'Timed-out DocFoo descendant is still running');assert.equal(existsSync(marker),false);
  }finally{await runner?.shutdown();rmSync(root,{recursive:true,force:true});}
});
