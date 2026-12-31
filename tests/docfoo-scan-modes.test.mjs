import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, createBot, closeStores, profileText, writeProfile, settleProfiles, blockWrites, unblockWrites } from './profile-fixture.mjs';
import { Docfoo, docfooScanBatch } from '../dist/main/docfoo/docfoo.js';
import { newerDocfooVersion, selectWindowsRelease, DOCFOO_RELEASE_REPO } from '../dist/main/docfoo/docfoo-installer.js';

const fixture=async work=>{const root=mkdtempSync(path.join(os.tmpdir(),'pikins-docfoo-mode-'));let service;try{const store=new Store(root),home=path.join(root,'library');mkdirSync(path.join(home,'resources','Docs'),{recursive:true});
  const files=['one.pdf','two.pdf','three.pdf'].map(name=>{const file=path.join(root,name);writeFileSync(file,'fixture');return file;});const calls=[],graphs=[];let mode='success',peak=0,active=0,capabilities=[];
  const connections={options:()=>[{key:'app/model',name:'Model',vision:true}],preferred:()=>null,prepare:async()=>({model:'app/model',env:{},secrets:[],close:async()=>{}})};
  const execute=async(config,args,options)=>{active++;peak=Math.max(peak,active);calls.push(args);try{
    if(args[0]==='setup')return {ready:true,missing:[]};if(args[1]==='--status')return {built:[...graphs],capabilities};if(args[0]==='resources')return {tree:[{kind:'dir',rel:'Docs',children:existsSync(path.join(home,'resources','Docs','content.md'))?[{kind:'md',rel:'Docs/content.md'}]:[]}]};
    if(args[0]==='scan'){const inputs=args.slice(1).filter(arg=>!arg.startsWith('--'));for(const input of inputs){options.progress(`[${path.basename(input)}] scan: ${input===files[0]?12:4} page(s), 0 cached`);options.progress(`[${path.basename(input)}] layout p2: 8 regions, 1 figures`);}
      if(mode==='malformed')return {results:[{file:'unrequested.pdf',ok:true}]};if(mode==='stalled'){await new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(new Error('DocFoo request stopped')),{once:true}));}
      const results=inputs.map((file,index)=>mode==='failure'&&index===1?{file,ok:false,message:'Original provider failure (429)'}:(mode==='partial'||mode==='provider_stopped')&&file===files[1]?{file,ok:true,partial:true,failedPage:3,message:mode==='provider_stopped'?'The sidecar stopped before answering':'Original incomplete scan failure'}:{file,ok:true,partial:false,cancelled:false});
      writeFileSync(path.join(home,'resources','Docs','content.md'),'complete fixture');return inputs.length>1?{results}:results[0];
    }
    if(args[1]==='--index'){graphs.push('Docs');return {};}return {};
  }finally{active--;}};
  service=new Docfoo(store,()=>{},execute,{library:home,directory:path.join(root,'plugin'),connections});await service.init();Object.assign(store.data.docfoo,{executable:'fake.exe',install:{status:'installed',version:'0.1.1',phase:'ready',message:'Ready'},answerModelKey:'app/model',readerModelKey:'app/model',collections:{Docs:{name:'Docs',needsPreparation:true}}});await service.refresh();
  return await work({root,store,service,files,calls,graphs,peak:()=>peak,setMode:value=>{mode=value;},setCapabilities:value=>{capabilities=value;}});
}finally{await service?.shutdown();await closeStores(root);rmSync(root,{recursive:true,force:true});}};

test('scan mode defaults to sequential, persists, and parallel uses one CLI invocation with --jobs=2',()=>fixture(async({root,store,service,files,calls,peak})=>{
  assert.equal(service.snapshot().scanParallel,false);await service.readDocuments(files,'Docs');assert.equal(calls.filter(args=>args[0]==='scan').length,3);assert.ok(calls.filter(args=>args[0]==='scan').every(args=>!args.some(arg=>arg.startsWith('--jobs'))));
  calls.length=0;await service.setScanParallel(true);assert.equal(new Store(root).data.docfoo.scanParallel,true);await service.readDocuments(files,'Docs');const scans=calls.filter(args=>args[0]==='scan');assert.equal(scans.length,1);assert.deepEqual(scans[0].slice(1,4),files);assert.ok(scans[0].includes('--jobs=2'));assert.ok(scans[0].includes('--text_model=app/model'));assert.equal(calls.filter(args=>args[1]==='--index').length,1);assert.equal(peak(),1);assert.equal(service.snapshot().work.status,'done');assert.equal(store.data.docfoo.scope,null);
}));

test('parallel failures without partial output still index successes and retain original filenames/errors',()=>fixture(async({store,service,files,calls,setMode})=>{
  await service.setScanParallel(true);setMode('failure');await assert.rejects(service.readDocuments(files,'Docs'),/2 of 3 documents scanned and indexed[\s\S]*two.pdf: Original provider failure \(429\)/);
  assert.equal(calls.filter(args=>args[1]==='--index').length,1);assert.equal(store.data.docfoo.collections.Docs.needsPreparation,false);assert.equal(service.snapshot().work.status,'failed');assert.match(service.snapshot().work.message,/Original provider failure/);assert.equal(service.snapshot().collections.find(item=>item.scope==='Docs').searchable,true);
}));

test('partial scan output pauses automatic indexing and remains marked Needs preparation',()=>fixture(async({store,service,files,calls,setMode})=>{
  await service.setScanParallel(true);setMode('partial');await assert.rejects(service.readDocuments(files,'Docs'),/Original incomplete scan failure[\s\S]*Automatic indexing is paused/);
  assert.equal(calls.filter(args=>args[1]==='--index').length,0);assert.equal(store.data.docfoo.collections.Docs.needsPreparation,true);
}));

test('sequential partial failures stop queued documents and do not index',()=>fixture(async({store,service,files,calls,setMode})=>{
  setMode('partial');await assert.rejects(service.readDocuments(files,'Docs'),/Original incomplete scan failure[\s\S]*Remaining queued documents were not started[\s\S]*resume from saved progress/);
  const scans=calls.filter(args=>args[0]==='scan');assert.equal(scans.length,2);assert.ok(!scans.some(args=>args.includes(files[2])));
  assert.equal(calls.filter(args=>args[1]==='--index').length,0);assert.equal(store.data.docfoo.collections.Docs.needsPreparation,true);
}));

test('a failed provider saying stopped is not reported as user cancellation',()=>fixture(async({service,files,setMode})=>{
  setMode('provider_stopped');await assert.rejects(service.readDocuments(files,'Docs'),/The sidecar stopped before answering/);
  assert.equal(service.snapshot().work.status,'failed');
}));

test('a stale scan marker cannot hide symlinks in a resumable suffixed checkpoint',()=>fixture(async({service,files,calls,root,store})=>{
  const { symlinkSync }=await import('node:fs');
  const card=path.join(root,'library','resources','Docs','one-2');mkdirSync(card,{recursive:true});writeFileSync(path.join(card,'.scan_lock'),'stale');
  try{symlinkSync(root,path.join(card,'assets'),process.platform==='win32'?'junction':'dir');}catch(error){if(['EPERM','EACCES','ENOTSUP'].includes(error.code))return;throw error;}
  await assert.rejects(service.readDocuments(files.slice(0,1),'Docs'),/symbolic links/);
  assert.equal(calls.filter(args=>args[0]==='scan').length,0);assert.equal(store.data.docfoo.collections.Docs.needsPreparation,true);
}));

test('unknown/missing multi-document results cannot silently mark a collection ready',()=>fixture(async({store,service,files,calls,setMode})=>{
  await service.setScanParallel(true);setMode('malformed');await assert.rejects(service.readDocuments(files,'Docs'),/incomplete multi-document/);assert.equal(calls.filter(args=>args[1]==='--index').length,0);assert.equal(store.data.docfoo.collections.Docs.needsPreparation,true);
  assert.throws(()=>docfooScanBatch({results:[{file:files[0],ok:true},{file:files[0],ok:true}]},files.slice(0,2)),/invalid/);
}));

test('changing scan mode while working is refused; Stop cancels the single parallel job before indexing',()=>fixture(async({service,files,calls,setMode})=>{
  await service.setScanParallel(true);setMode('stalled');const pending=service.readDocuments(files,'Docs');const rejected=assert.rejects(pending,/stopped/);await assert.rejects(async ()=>await service.setScanParallel(false),/finish/);
  for(let i=0;i<100&&!calls.some(args=>args[0]==='scan');i++)await new Promise(resolve=>setTimeout(resolve,5));service.cancel();await rejected;assert.equal(calls.filter(args=>args[1]==='--index').length,0);assert.equal(service.snapshot().work.status,'cancelled');
}));

test('historical v0.1.0 stays gated while reset-release capabilities enable parallel scans and study queries',()=>fixture(async({store,service,files,calls,setCapabilities})=>{
  store.data.docfoo.install.version='0.1.0';assert.equal(service.snapshot().parallelSupported,false);await assert.rejects(async ()=>await service.setScanParallel(true),/supporting Parallel/);for(const value of [null,1,'parallel'])await assert.rejects(async ()=>await service.setScanParallel(value),/Choose/);
  setCapabilities(['kg.decision-model/1','kg.query.progress.v1']);await service.refresh();
  assert.equal(service.snapshot().parallelSupported,true);assert.equal(service.snapshot().studyConcurrency,3);
  await service.setScanParallel(true);await service.readDocuments(files.slice(0,2),'Docs');assert.ok(calls.some(args=>args[0]==='scan'&&args.includes('--jobs=2')));
  assert.equal(newerDocfooVersion('0.1.1','0.1.0'),true);assert.equal(newerDocfooVersion('0.1.1','0.1.1'),false);assert.equal(newerDocfooVersion('0.1.10','0.1.2'),true);assert.equal(newerDocfooVersion('0.2.0','1.0.0'),false);assert.equal(newerDocfooVersion('bad','0.1.0'),false);
}));

test('managed update installs reset v0.1.0, retains its digest, and preserves the working installation on failure',async()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'pikins-docfoo-update-'));let service;try{const store=new Store(root),home=path.join(root,'library'),directory=path.join(root,'plugin'),old=path.join(directory,'version-0.2.2-fixture');mkdirSync(old,{recursive:true});mkdirSync(path.join(home,'resources'),{recursive:true});writeFileSync(path.join(old,'docfoo.exe'),'old');
    const hash='a'.repeat(64),prefix='docfoo-cli-0.1.0-windows-x64',asset=name=>({name,size:10,browser_download_url:`https://github.com/${DOCFOO_RELEASE_REPO}/releases/download/v0.1.0/${name}`}),release=selectWindowsRelease({tag_name:'v0.1.0',assets:[{...asset(`${prefix}.zip`),digest:`sha256:${hash}`},asset(`${prefix}.zip.sha256`)]});
    let fail=false;const io={release:async()=>release,download:async(_release,file)=>{if(fail)throw new Error('Download offline');writeFileSync(file,'verified fixture');return hash;},unpack:async(_zip,dir)=>{for(const name of ['docfoo.exe','docfoo-agent.exe','vcruntime140.dll','vcruntime140_1.dll','msvcp140.dll','msvcp140_1.dll'])writeFileSync(path.join(dir,name),'fixture');}};
    const connections={options:()=>[],preferred:()=>null,prepare:async()=>assert.fail('no model usage during updates')};const environment={library:home,directory,connections,installerIO:io};
    service=new Docfoo(store,()=>{},async(_config,args)=>args[0]==='setup'?{ready:true,missing:[]}:args[0]==='resources'?{tree:[]}:{built:[],capabilities:['kg.decision-model/1','kg.query.progress.v1']},environment);
    Object.assign(store.data.docfoo,{executable:path.join(old,'docfoo.exe'),install:{status:'installed',version:'0.2.2',phase:'ready',message:'Ready'}});await service.checkUpdate();assert.equal(service.snapshot().latestVersion,'0.1.0');assert.equal(service.snapshot().updateAvailable,true);await service.install();assert.equal(store.data.docfoo.install.version,'0.1.0');assert.equal(store.data.docfoo.install.archiveSha256,hash);assert.equal(existsSync(old),false);assert.equal(service.snapshot().parallelSupported,true);assert.equal(service.snapshot().studyConcurrency,3);await service.checkUpdate();assert.equal(service.snapshot().updateAvailable,false);
    const working=store.data.docfoo.executable;fail=true;await assert.rejects(service.install(),/Download offline/);assert.equal(service.installed,true);assert.equal(store.data.docfoo.executable,working);assert.equal(existsSync(working),true);assert.equal(store.data.docfoo.install.version,'0.1.0');assert.equal(store.data.docfoo.install.archiveSha256,hash);assert.match(store.data.docfoo.install.error,/Download offline/);
    assert.equal(JSON.parse(profileText(store.file)).docfoo.executable,working);
  }finally{await service?.shutdown();await closeStores(root);rmSync(root,{recursive:true,force:true});}
});
