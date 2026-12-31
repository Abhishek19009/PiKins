import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { selectWindowsRelease, downloadRelease, unpackRelease, installDocfoo, docfooReleaseUpdate, DOCFOO_RELEASE_REPO } from '../dist/main/docfoo/docfoo-installer.js';
import { docfooConnections } from '../dist/main/docfoo/docfoo-connection.js';
import { Docfoo, docfooScanError, collectionFolder } from '../dist/main/docfoo/docfoo.js';
import { Store, createBot, closeStores, profileText, writeProfile, settleProfiles, blockWrites, unblockWrites } from './profile-fixture.mjs';

const runtimeFiles=['docfoo.exe','docfoo-agent.exe','vcruntime140.dll','vcruntime140_1.dll','msvcp140.dll','msvcp140_1.dll'];
const release=()=>{const root='docfoo-cli-0.1.0-windows-x64',asset=name=>({name,size:10,browser_download_url:`https://github.com/${DOCFOO_RELEASE_REPO}/releases/download/v0.1.0/${name}`});return selectWindowsRelease({tag_name:'v0.1.0',assets:[asset(`${root}.zip`),asset(`${root}.zip.sha256`),asset('source-code.zip')]});};
const fixture=async fn=>{const root=mkdtempSync(path.join(os.tmpdir(),'pikins-docfoo-plugin-'));try{return await fn(root);}finally{await closeStores(root);rmSync(root,{recursive:true,force:true});}};
const fakeIO={release:async()=>release(),download:async(_release,file,_signal,progress)=>{writeFileSync(file,'verified-fixture');progress(50);progress(100);},unpack:async(_zip,dir)=>{for(const name of runtimeFiles)writeFileSync(path.join(dir,name),'fixture');}};
function crc32(bytes){let crc=0xffffffff;for(const byte of bytes){crc^=byte;for(let n=0;n<8;n++)crc=(crc>>>1)^(crc&1?0xedb88320:0);}return (crc^0xffffffff)>>>0;}
function zip(entries){const local=[],central=[];let offset=0;for(const item of entries){const name=Buffer.from(item.name),data=Buffer.from(item.data||'fixture'),checksum=crc32(data),a=Buffer.alloc(30),b=Buffer.alloc(46);a.writeUInt32LE(0x04034b50);a.writeUInt16LE(20,4);a.writeUInt16LE(0x800,6);a.writeUInt32LE(checksum,14);a.writeUInt32LE(data.length,18);a.writeUInt32LE(data.length,22);a.writeUInt16LE(name.length,26);b.writeUInt32LE(0x02014b50);b.writeUInt16LE(0x314,4);b.writeUInt16LE(20,6);b.writeUInt16LE(0x800,8);b.writeUInt32LE(checksum,16);b.writeUInt32LE(data.length,20);b.writeUInt32LE(data.length,24);b.writeUInt16LE(name.length,28);b.writeUInt32LE(item.mode??0,38);b.writeUInt32LE(offset,42);local.push(a,name,data);central.push(b,name);offset+=a.length+name.length+data.length;}const directory=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);return Buffer.concat([...local,directory,end]);}

test('latest-release selection accepts only the Windows binary ZIP and its repository checksum',()=>{
  const value=release();assert.equal(value.version,'0.1.0');assert.match(value.zip.name,/windows-x64.zip$/);
  assert.throws(()=>selectWindowsRelease({tag_name:'deps-v1',assets:[]}),/compatible/);
  assert.throws(()=>selectWindowsRelease({tag_name:'v0.1.0',assets:[{...value.zip,browser_download_url:'https://evil.test/package.zip'},value.checksum]}),/location/);
  assert.throws(()=>selectWindowsRelease({tag_name:'v0.1.0',assets:[value.zip]}),/Windows download/);
  value.zip.digest=`sha256:${'a'.repeat(64)}`;
  assert.equal(docfooReleaseUpdate(value,{version:'0.2.2'}),true);
  assert.equal(docfooReleaseUpdate(value,{version:'0.1.0'}),true);
  assert.equal(docfooReleaseUpdate(value,{version:'0.1.0',archiveSha256:'b'.repeat(64)}),true);
  assert.equal(docfooReleaseUpdate(value,{version:'0.1.0',archiveSha256:'a'.repeat(64)}),false);
  assert.throws(()=>selectWindowsRelease({tag_name:'v0.1.0',assets:[{...value.zip,digest:'invalid'},value.checksum]}),/digest/);
});
test('tampered downloads and missing/mismatched checksums fail before any executable can run',()=>fixture(async root=>{
  const original=globalThis.fetch,body=Buffer.from('trusted release'),hash=createHash('sha256').update(body).digest('hex'),value=release();value.zip.size=body.length;value.zip.digest=`sha256:${hash}`;
  try{
    globalThis.fetch=async url=>new Response(String(url).endsWith('.sha256')?`${hash}  ${value.zip.name}\n`:body);
    const good=path.join(root,'good.zip');assert.equal(await downloadRelease(value,good,new AbortController().signal,()=>{}),hash);assert.ok(readFileSync(good).equals(body));
    globalThis.fetch=async url=>new Response(String(url).endsWith('.sha256')?`${hash}  ${value.zip.name}\n`:Buffer.from('tamperedrelease'));
    const bad=path.join(root,'bad.zip');await assert.rejects(downloadRelease(value,bad,new AbortController().signal,()=>{}),/verified|size/);assert.equal(existsSync(bad),false);
    globalThis.fetch=async()=>new Response('not a checksum');await assert.rejects(downloadRelease(value,path.join(root,'missing.zip'),new AbortController().signal,()=>{}),/checksum/);
  }finally{globalThis.fetch=original;}
}));
test('ZIP extraction streams the complete executable pair and MSVC companions; rejects unsafe entries',()=>fixture(async root=>{
  const value=release(),file=path.join(root,'release.zip'),dir=path.join(root,'good');mkdirSync(dir);
  writeFileSync(file,zip(runtimeFiles.map(name=>({name:`${value.root}/${name}`}))));await unpackRelease(file,dir,value.root,new AbortController().signal);
  assert.ok(runtimeFiles.every(name=>existsSync(path.join(dir,name))));
  for(const [index,item] of [{name:`${value.root}/../escape.exe`},{name:`${value.root}/link`,mode:(0xa1ff<<16)>>>0},{name:`other/docfoo.exe`},{name:`${value.root}/C:escape.exe`}].entries()){
    const bad=path.join(root,`bad-${index}.zip`),out=path.join(root,`out-${index}`);mkdirSync(out);writeFileSync(bad,zip([item]));await assert.rejects(unpackRelease(bad,out,value.root,new AbortController().signal));
  }
  assert.equal(existsSync(path.join(root,'escape.exe')),false);
}));
test('installation promotes only verified, setup-ready files; failures and cancellation clean staging',()=>fixture(async root=>{
  const phases=[],directory=path.join(root,'installed');let called=0;
  const value=await installDocfoo({directory,signal:new AbortController().signal,io:fakeIO,platform:'win32',arch:'x64',progress:step=>phases.push(step),setup:async(exe,_signal,progress)=>{called++;assert.ok(runtimeFiles.every(name=>existsSync(path.join(path.dirname(exe),name))));progress('layout model 70%');}});
  assert.equal(called,1);assert.ok(existsSync(value.executable));assert.equal(value.version,'0.1.0');assert.ok(phases.some(p=>p.phase==='downloading'&&p.percent===100));assert.ok(phases.some(p=>p.phase==='dependencies'&&p.percent===70));
  const before=readdirSync(directory);await assert.rejects(installDocfoo({directory,signal:new AbortController().signal,io:fakeIO,platform:'win32',arch:'x64',progress:()=>{},setup:async()=>{throw new Error('setup failed');}}),/setup failed/);assert.deepEqual(readdirSync(directory),before);
  const controller=new AbortController();await assert.rejects(installDocfoo({directory,signal:controller.signal,io:{...fakeIO,download:async()=>{controller.abort();throw new Error('cancelled');}},platform:'win32',arch:'x64',progress:()=>{},setup:async()=>{assert.fail('must not execute');}}),/cancelled/);assert.deepEqual(readdirSync(directory),before);
  await assert.rejects(installDocfoo({directory,signal:new AbortController().signal,io:fakeIO,platform:'linux',arch:'x64',progress:()=>{},setup:async()=>{}}),/Windows x64/);
}));

test('model reuse keeps keys and private headers out of files, argv and persisted metadata',()=>fixture(async root=>{
  const key='fixture-PRIVATE-API-KEY-0123456789',token='fixture-secret-header-0123456789';
  const make=(id,api='openai-completions',provider='test',vision=true)=>({id,name:id,api,provider,input:vision?['text','image']:['text'],baseUrl:'https://example.test/v1',reasoning:false,cost:{input:1,output:2,cacheRead:0,cacheWrite:0},contextWindow:10000,maxTokens:1000});
  const models=[make('reader'),make('oauth-reader','openai-completions','oauth'),make('bedrock','bedrock-converse-stream')];
  const api={getAvailableSnapshot:()=>models,isUsingOAuth:id=>id==='oauth',isUsingSubscription:()=>false,getAuth:async()=>({auth:{apiKey:key,headers:{'X-Private-Token':token}}})};
  const bridge=docfooConnections(()=>api,root,()=> 'test/reader');
  assert.deepEqual(bridge.options(),[{key:'test/reader',name:'reader',provider:'test',vision:true,levels:['off']}]);
  const value=await bridge.prepare('test/reader',new AbortController().signal),text=readFileSync(path.join(value.env.DOCFOO_AGENT_DIR,'models.json'),'utf8');
  assert.equal(value.env.PIKINS_DOCFOO_API_KEY,key);assert.equal(value.model,'test/reader');assert.ok(JSON.parse(text).providers.test);assert.equal(JSON.parse(text).providers['pikins-docfoo'],undefined);assert.ok(text.includes('$PIKINS_DOCFOO_API_KEY'));assert.ok(!text.includes(key)&&!text.includes(token));assert.equal(existsSync(path.join(value.env.DOCFOO_AGENT_DIR,'auth.json')),false);
  const folder=value.env.DOCFOO_AGENT_DIR;await value.close();assert.equal(existsSync(folder),false);
  await assert.rejects(bridge.prepare('oauth/oauth-reader',new AbortController().signal),/supported connected model/);
}));

test('partial scan diagnostics retain the actual CLI error and failed page instead of a generic replacement',()=>{
  const detail='opencode-go API error (400): {"type":"MissingSessionID","message":"Request is missing x-opencode-session"}';
  const error=docfooScanError({partial:true,cancelled:false,failedPage:1,message:detail});
  assert.ok(error.message.startsWith(detail));assert.match(error.message,/page 1/);assert.match(error.message,/Partial output/);
  assert.equal(docfooScanError({partial:false,cancelled:false,message:'nonfatal figure-analysis warning'}),undefined);
  assert.match(docfooScanError({partial:true,cancelled:true,failedPage:2,message:'Stopped by user'}).message,/Stopped by user/);
  assert.match(docfooScanError({partial:true,message:null}).message,/did not return further error details/);
});

test('scan and preparation failures preserve full CLI details and prevent indexing partial documents',()=>fixture(async root=>{
  const store=new Store(root),home=path.join(root,'home');mkdirSync(path.join(home,'resources','paper'),{recursive:true});
  const source=path.join(root,'scan.pdf');writeFileSync(source,'fixture');let stage='scan',indexes=0;
  const connections={options:()=>[{key:'app/model',name:'Model',vision:true}],preferred:()=>null,prepare:async()=>({model:'app/model',env:{},secrets:[],close:async()=>{}})};
  const detail='PROVIDER ERROR 400\n'+('full diagnostic '.repeat(100))+'\nDo not hide this final line.';
  const execute=async(_config,args)=>{
    if(args[0]==='setup')return {ready:true,missing:[]};if(args[1]==='--status')return {built:['paper']};
    if(args[0]==='resources')return {tree:[{kind:'dir',rel:'paper',children:[{kind:'md',rel:'paper/content.md'}]}]};
    if(args[0]==='scan')return {partial:stage==='scan',cancelled:false,failedPage:1,message:detail};
    if(args[1]==='--index'){indexes++;throw new Error(detail);}return {};
  };
  const service=new Docfoo(store,()=>{},execute,{library:home,directory:path.join(root,'plugin'),connections});await service.init();
  Object.assign(store.data.docfoo,{executable:'fake.exe',install:{status:'installed',phase:'ready',message:'Ready'},answerModelKey:'app/model',readerModelKey:'app/model'});
  await service.refresh();await assert.rejects(service.readDocuments([source],'paper'),error=>error.message.includes(detail));
  assert.ok(service.snapshot().work.message.includes(detail));assert.equal(service.snapshot().work.status,'failed');assert.equal(indexes,0);
  stage='prepare';await assert.rejects(service.readDocuments([source],'paper'),error=>error.message===detail);
  assert.equal(service.snapshot().work.phase,'preparing');assert.equal(service.snapshot().work.message,detail);
  await service.shutdown();
}));

test('managed home preserves old citation roots, interrupts unfinished installs, and does not auto-install',()=>fixture(async root=>{
  const store=new Store(root),old=path.join(root,'old-library'),home=path.join(root,'home','.docfoo');
  Object.assign(store.data.docfoo,{library:old,executable:'old.exe',scope:'paper',install:{status:'installing',phase:'downloading',message:'Downloading'},queries:[{id:'history',library:old,scope:'paper',query:'old',createdAt:1,status:'done',result:{answer:'old',model:'m',citations:[],figures:[]}}]});await store.save();
  const reopened=new Store(root);assert.equal(reopened.data.docfoo.install.status,'interrupted');let calls=0;
  const connections={options:()=>[],preferred:()=>null,prepare:async()=>assert.fail('no credentials on startup')};
  const service=new Docfoo(reopened,()=>{},async()=>{calls++;return {};},{library:home,directory:path.join(root,'plugin'),connections});await service.init();
  assert.equal(reopened.data.docfoo.library,home);assert.equal(reopened.data.docfoo.scope,null);assert.equal(reopened.data.docfoo.queries[0].library,old);assert.equal(calls,0);assert.equal(existsSync(home),false);assert.equal(service.installed,false);
  await assert.rejects(service.query('Do not auto install'),/Install DocFoo/);await service.shutdown();
}));

test('named collection scanning automatically prepares only that graph, uses shared models, and never applies it implicitly',()=>fixture(async root=>{
  const store=new Store(root),home=path.join(root,'home','.docfoo');mkdirSync(path.join(home,'resources'),{recursive:true});
  const option=[{key:'app/text',name:'Answerer',vision:false},{key:'app/vision',name:'Reader',vision:true}],closed=[];
  const connections={options:()=>option,preferred:()=> 'app/text',prepare:async key=>({model:`shared/${key.split('/')[1]}`,env:{},secrets:[],close:async()=>{closed.push(key);}})};
  const graphs=[],calls=[];let active=0,peak=0;
  const tree=()=>readdirSync(path.join(home,'resources')).map(rel=>({name:rel,rel,kind:'dir',children:existsSync(path.join(home,'resources',rel,'content.md'))?[{kind:'md',rel:`${rel}/content.md`}]:[]}));
  const progress=[];
  const execute=async(config,args,options)=>{active++;peak=Math.max(peak,active);calls.push(args);await new Promise(resolve=>setTimeout(resolve,3));try{
    if(args[0]==='setup')return {ready:true,missing:[]};if(args[1]==='--status')return {built:[...graphs]};if(args[0]==='resources')return {tree:tree()};
    if(args[0]==='scan'){for(const event of ['scan: 4 page(s), 0 cached','  rendered 2/4','  layout p2: 8 regions, 2 figures','  OCR batch pages 2-3','  p3 OCR ok (4000 chars)','  analyzing p3: 2 asset(s)']){options.progress(event);progress.push({...service.snapshot().work});}const scope=args.find(arg=>arg.startsWith('--output='))?.slice(9)||'';writeFileSync(path.join(home,'resources',scope,'content.md'),'scanned text');return {partial:false,cancelled:false};}
    if(args[1]==='--index'){for(const event of ['indexing 1 document(s), 9 section(s)…','Indexing with fixture','sync: +1 ~0 -0 =0','[2/9] Recipe — 5 entities, 3 relations','Grouping topics','Measuring the lexical noise floor']){options.progress(event);progress.push({...service.snapshot().work});}const scope=args.find(arg=>arg.startsWith('--scope='))?.slice(8)||'';graphs.push(scope);return {};}
    if(args[1]?.startsWith('--query=')){const scope=args[args.indexOf('--scope')+1];return {scope,answer_markdown:'grounded',model:'shared/text'};}
    return {};
  }finally{active--;}};
  const service=new Docfoo(store,()=>{},execute,{library:home,directory:path.join(root,'plugin'),connections});await service.init();
  store.data.docfoo.install={status:'installed',phase:'ready',message:'Ready'};store.data.docfoo.executable='fake.exe';await service.defaults();await service.refresh();
  assert.deepEqual(service.snapshot().collections,[]);assert.equal(existsSync(path.join(home,'resources','Library')),false);
  const scope=await service.createCollection('Grandma’s recipes 日本語');assert.equal(scope,'Grandma_s recipes');assert.ok(existsSync(path.join(home,'resources',scope)));
  assert.deepEqual(service.snapshot().collections,[{scope,name:'Grandma’s recipes 日本語',documents:0,searchable:false,needsPreparation:true}]);
  const input=path.join(root,'recipe.pdf');writeFileSync(input,'test PDF');
  await service.readDocuments([input],scope);
  assert.equal(peak,1);assert.ok(progress.some(work=>work.detail.includes('page 2–3 of 4')));assert.ok(progress.some(work=>work.detail.includes('section 2 of 9')&&work.detail.includes('5 entities')));assert.ok(progress.some(work=>work.detail.includes('Grouping topics')));assert.equal(store.data.docfoo.scope,null);assert.equal(service.snapshot().collections.find(item=>item.scope===scope).name,'Grandma’s recipes 日本語');assert.equal(service.snapshot().collections.find(item=>item.scope===scope).searchable,true);
  assert.ok(calls.find(args=>args[0]==='scan').includes('--text_model=shared/vision'));assert.ok(calls.find(args=>args[1]==='--index').includes('--model=shared/text'));assert.deepEqual(closed,['app/vision','app/text']);
  await service.selectGraph(scope);assert.equal(await service.query('What is in the recipe?'),'grounded');assert.equal(service.snapshot().work.status,'done');await service.shutdown();
}));
