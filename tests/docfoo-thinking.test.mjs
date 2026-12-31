import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, createBot, closeStores, profileText, writeProfile, settleProfiles, blockWrites, unblockWrites } from './profile-fixture.mjs';
import { Docfoo } from '../dist/main/docfoo/docfoo.js';
import { docfooConnections } from '../dist/main/docfoo/docfoo-connection.js';
import { DOCFOO_SCAN_REASONING_CAPABILITY, docfooThinkingLevels } from '../dist/shared/docfoo/docfoo.js';

async function fixture(work) {
  const root=mkdtempSync(path.join(os.tmpdir(),'pikins-docfoo-thinking-'));let service;
  try {
    const store=new Store(root),home=path.join(root,'library');mkdirSync(path.join(home,'resources','Docs'),{recursive:true});writeFileSync(path.join(home,'resources','Docs','content.md'),'fixture');
    const files=['one.png','two.png'].map(name=>{const file=path.join(root,name);writeFileSync(file,'fixture');return file;});
    const options=[{key:'app/answer',name:'Answer',vision:false,levels:['off','low','high']},{key:'app/reader',name:'Reader',vision:true,levels:['off','minimal','medium']},{key:'app/plain',name:'Plain',vision:true,levels:['off']}];
    const connections={options:()=>options,preferred:()=>null,prepare:async key=>({model:key,env:{},secrets:[],close:async()=>{}})};
    const calls=[];let supported=true,gate;
    const execute=async(_config,args,execution)=>{
      calls.push(args);
      if(args[0]==='setup')return {ready:true,capabilities:supported?[DOCFOO_SCAN_REASONING_CAPABILITY]:[]};
      if(args[1]==='--status')return {built:['Docs']};
      if(args[0]==='resources')return {tree:[{kind:'dir',rel:'Docs',children:[{kind:'md',rel:'Docs/content.md'}]}]};
      if(args[0]==='scan') {if(gate)await gate();const inputs=args.slice(1).filter(arg=>!arg.startsWith('--'));return inputs.length>1?{results:inputs.map(file=>({file,ok:true,partial:false,cancelled:false}))}:{partial:false,cancelled:false};}
      if(args[1]?.startsWith('--query=')){if(gate)await gate();return {scope:'Docs',answer_markdown:'answer',model:'app/answer',totalSecs:19.128284,timings:[{step:'routing',secs:1.723},{step:'synthesis',secs:17.38}]};}
      return {};
    };
    service=new Docfoo(store,()=>{},execute,{library:home,directory:path.join(root,'plugin'),connections});await service.init();
    Object.assign(store.data.docfoo,{executable:'fake.exe',scope:'Docs',install:{status:'installed',version:'0.1.3',phase:'ready',message:'Ready'},answerModelKey:'app/answer',readerModelKey:'app/reader',collections:{Docs:{name:'Docs'}}});await service.refresh();calls.length=0;
    await work({root,store,service,files,calls,options,setSupported:value=>{supported=value;},setGate:value=>{gate=value;}});
  } finally {await service?.shutdown();await closeStores(root);rmSync(root,{recursive:true,force:true});}
}

test('fresh and legacy DocFoo thinking preferences default off, not a model/provider default',()=>fixture(async({root,store,service,files,calls})=>{
  assert.equal(store.data.docfoo.answerThinking,'off');assert.equal(store.data.docfoo.readerThinking,'off');
  await service.chooseModels('app/answer','app/reader');await service.query('question');await service.readDocuments(files,'Docs');
  assert.ok(calls.filter(args=>args[0]==='scan'||args[1]==='--index'||args[1]?.startsWith('--query=')).every(args=>args.includes('--reasoning=off')));
  const saved=JSON.parse(profileText(store.file));delete saved.docfoo.answerThinking;delete saved.docfoo.readerThinking;writeProfile(store.file,saved);
  const legacy=new Store(root);assert.equal(legacy.data.docfoo.answerThinking,'off');assert.equal(legacy.data.docfoo.readerThinking,'off');
  saved.docfoo.answerThinking='default';saved.docfoo.readerThinking={level:'high'};writeProfile(store.file,saved);
  const invalid=new Store(root);assert.equal(invalid.data.docfoo.answerThinking,'off');assert.equal(invalid.data.docfoo.readerThinking,'off');
}));

test('independent levels persist and route to query, manual/automatic index and sequential/parallel scans',()=>fixture(async({root,store,service,files,calls})=>{
  await service.chooseModels('app/answer','app/reader','high','medium');const reopened=new Store(root);assert.equal(reopened.data.docfoo.answerThinking,'high');assert.equal(reopened.data.docfoo.readerThinking,'medium');
  await service.query('question');await service.prepareCollection('Docs');await service.readDocuments(files,'Docs');await service.setScanParallel(true);await service.readDocuments(files,'Docs');
  const scans=calls.filter(args=>args[0]==='scan'),indices=calls.filter(args=>args[1]==='--index'),queries=calls.filter(args=>args[1]?.startsWith('--query='));
  assert.equal(scans.length,3);assert.ok(scans.every(args=>args.includes('--reasoning=medium')&&args.includes('--text_model=app/reader')));assert.ok(scans.at(-1).includes('--jobs=2'));
  assert.equal(indices.length,3);assert.ok(indices.every(args=>args.includes('--reasoning=high')&&args.includes('--model=app/answer')));assert.ok(queries[0].includes('--reasoning=high'));
}));

test('unsupported or invalid levels are rejected atomically and models without reasoning allow only Off',()=>fixture(async({store,service})=>{
  const before=structuredClone(store.data.docfoo);
  for(const [answer,reader] of [['max','medium'],['default','off'],['HIGH','off'],[null,'off'],['high','high'],['off',1]])await assert.rejects(async ()=>await service.chooseModels('app/answer','app/reader',answer,reader),/thinking level/);
  await assert.rejects(async ()=>await service.chooseModels('app/plain','app/plain','high','medium'),/thinking level/);assert.deepEqual(store.data.docfoo,before);
  await service.chooseModels('app/plain','app/plain','off','off');assert.equal(store.data.docfoo.answerThinking,'off');assert.equal(store.data.docfoo.readerThinking,'off');
  assert.deepEqual(docfooThinkingLevels(),['off']);
}));

test('failed automatic model saves retain every previous preference and can be retried',()=>fixture(async({root,store,service,calls})=>{
  await service.chooseModels('app/answer','app/reader','high','medium');const before=structuredClone(store.data.docfoo);blockWrites(store.file);
  try{
    await assert.rejects(service.chooseModels('app/plain','app/plain','off','off'),/profile write denied/);
    assert.deepEqual(store.data.docfoo,before);
    const saved=new Store(root).data.docfoo;assert.equal(saved.answerModelKey,'app/answer');assert.equal(saved.readerModelKey,'app/reader');assert.equal(saved.answerThinking,'high');assert.equal(saved.readerThinking,'medium');
  }finally{unblockWrites(store.file);}
  await service.chooseModels('app/plain','app/plain','off','off');const saved=new Store(root).data.docfoo;
  assert.equal(saved.answerModelKey,'app/plain');assert.equal(saved.readerModelKey,'app/plain');assert.equal(saved.answerThinking,'off');assert.equal(saved.readerThinking,'off');assert.equal(calls.length,0);
}));

test('older CLIs keep scan Off with no unsupported flag and refuse non-Off reader settings',()=>fixture(async({store,service,files,calls,setSupported})=>{
  setSupported(false);await service.refresh();assert.equal(service.snapshot().readerThinkingSupported,false);
  await assert.rejects(async ()=>await service.chooseModels('app/answer','app/reader','high','medium'),/scan.reasoning\/1/);
  await service.chooseModels('app/answer','app/reader','high','off');await service.readDocuments(files,'Docs');
  assert.ok(calls.filter(args=>args[0]==='scan').every(args=>!args.some(arg=>arg.startsWith('--reasoning'))));assert.ok(calls.some(args=>args[1]==='--index'&&args.includes('--reasoning=high')));
  store.data.docfoo.readerThinking='medium';const count=calls.length;await assert.rejects(service.readDocuments(files,'Docs'),/scan.reasoning\/1/);assert.equal(calls.length,count);
}));

test('queued queries and scan automatic indexing retain submitted model/thinking choices',()=>fixture(async({store,service,files,calls,setGate})=>{
  await service.chooseModels('app/answer','app/reader','high','medium');
  let release;const hold=new Promise(resolve=>{release=resolve;});let starts=0;setGate(async()=>{starts++;if(starts===1)await hold;});
  const first=service.query('first'),second=service.query('second');const scan=service.readDocuments(files,'Docs');
  await service.chooseModels('app/plain','app/plain','off','off');release();await Promise.all([first,second,scan]);
  assert.ok(calls.filter(args=>args[1]?.startsWith('--query=')||args[1]==='--index').every(args=>args.includes('--reasoning=high')&&args.includes('--model=app/answer')));
  assert.ok(calls.filter(args=>args[0]==='scan').every(args=>args.includes('--reasoning=medium')&&args.includes('--text_model=app/reader')));
}));

test('query timing breakdown survives persistence and reopening history',()=>fixture(async({root,store,service})=>{
  await service.query('question');const result=store.data.docfoo.queries.at(-1).result;
  assert.equal(result.seconds,19.128284);assert.deepEqual(result.timings,[{step:'routing',seconds:1.723},{step:'synthesis',seconds:17.38}]);
  assert.deepEqual(new Store(root).data.docfoo.queries.at(-1).result.timings,result.timings);
}));

test('model metadata exposes only model-supported thinking levels without altering auth bridge',async()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'docfoo-thinking-models-'));
  try {
    const model={id:'model',provider:'app',name:'Model',api:'openai-completions',input:['text','image'],reasoning:true,thinkingLevelMap:{minimal:null,xhigh:'xhigh',max:null},cost:{input:0,output:0}};
    const runtime={getAvailableSnapshot:()=>[model],isUsingOAuth:()=>false,isUsingSubscription:()=>false};
    const bridge=docfooConnections(()=>runtime,root,()=>null);
    assert.deepEqual(bridge.options()[0].levels,['off','low','medium','high','xhigh']);
  }finally{await closeStores(root);rmSync(root,{recursive:true,force:true});}
});
