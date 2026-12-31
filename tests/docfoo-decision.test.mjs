import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Store, closeStores } from './profile-fixture.mjs';
import { DocfooDecisionModels, decisionModels } from '../dist/main/docfoo/docfoo-decision.js';
import { Docfoo } from '../dist/main/docfoo/docfoo.js';
import { DOCFOO_DECISION_CAPABILITY, DEFAULT_DOCFOO_DECISION_MODEL } from '../dist/shared/docfoo/docfoo-decision.js';

const catalogue={data:[{id:'nace-ai/drex-v2',name:'Drex v2',architecture:{output_modalities:['decisions']}},{id:'typesafe/jev-1.13',name:'Jev',architecture:{output_modalities:['decisions']}},{id:'~nace-ai/drex-latest',architecture:{output_modalities:['decisions']}},{id:'chat/not-a-decision',architecture:{output_modalities:['text']}},{id:'bad\nmodel',architecture:{output_modalities:['decisions']}}]};
async function fixture(work){const root=mkdtempSync(path.join(os.tmpdir(),'docfoo-decisions-'));try{await work(root);}finally{await closeStores(root);rmSync(root,{recursive:true,force:true});}}

test('catalogue lists only all advertised decision models (including aliases), caches offline, and retains selection on refresh failure',()=>fixture(async root=>{
  let selected=DEFAULT_DOCFOO_DECISION_MODEL,fail=false,requests=0;const secret='fixture-private-decision-key';
  const runtime={getAuth:async(provider)=>{assert.equal(provider,'openrouter');return {auth:{apiKey:secret}};}};
  const service=new DocfooDecisionModels(()=>runtime,()=>selected,path.join(root,'models.json'),async(url,options)=>{requests++;assert.equal(url,'https://openrouter.ai/api/v1/models?output_modalities=decisions');assert.equal(options.redirect,'error');assert.ok(!JSON.stringify(options).includes(secret));if(fail)throw new Error('offline catalogue');return Response.json(catalogue);});
  const refreshed=await service.refresh();assert.equal(refreshed.models.length,3);assert.equal(refreshed.configured,true);assert.equal(requests,1);assert.ok(!readFileSync(path.join(root,'models.json'),'utf8').includes(secret));
  service.validate('nace-ai/drex-v2');selected='nace-ai/drex-v2';fail=true;await assert.rejects(service.refresh(),/offline catalogue/);assert.equal((await service.status()).model,selected);assert.equal((await service.status()).models.length,3);
  assert.throws(()=>service.validate('chat/not-a-decision'),/Choose a decision/);
  const offline=new DocfooDecisionModels(()=>runtime,()=>selected,path.join(root,'models.json'),async()=>{throw new Error('must not fetch');});assert.equal((await offline.status()).models.length,3);await offline.shutdown();await service.shutdown();
}));

test('malformed or incomplete catalogue refresh cannot replace the last good list',()=>fixture(async root=>{
  assert.throws(()=>decisionModels({data:'not-an-array'}),/invalid/);let payload=catalogue;
  const service=new DocfooDecisionModels(()=>({getAuth:async()=>({auth:{apiKey:'fixture'}})}),()=>DEFAULT_DOCFOO_DECISION_MODEL,path.join(root,'models.json'),async()=>Response.json(payload));await service.refresh();payload={...catalogue,total_count:100};await assert.rejects(service.refresh(),/incomplete/);assert.equal((await service.status()).models.length,3);await service.shutdown();
}));

test('request auth is private, ignores the writer provider, and disconnected routing is explicitly disabled',()=>fixture(async root=>{
  const service=new DocfooDecisionModels(()=>({getAuth:async()=>({auth:{apiKey:'private-only'}})}),()=>DEFAULT_DOCFOO_DECISION_MODEL,path.join(root,'models.json'));
  const connection=await service.prepare(new AbortController().signal);assert.equal(connection.env.OPENROUTER_API_KEY,'private-only');assert.equal(connection.disabled,false);assert.deepEqual(connection.secrets,['private-only']);
  const disconnected=new DocfooDecisionModels(()=>({getAuth:async()=>{throw new Error('credentials locked');}}),()=>DEFAULT_DOCFOO_DECISION_MODEL,path.join(root,'unused.json'));
  const missing=await disconnected.prepare(new AbortController().signal);assert.equal(missing.disabled,true);assert.equal(missing.env.OPENROUTER_API_KEY,'');
  const cancelled=new AbortController();cancelled.abort();await assert.rejects(service.prepare(cancelled.signal));await service.shutdown();await disconnected.shutdown();
}));

async function docfooFixture(root,work){
  const store=new Store(root),library=path.join(root,'library');mkdirSync(path.join(library,'resources'),{recursive:true});await store.transaction(()=>{store.data.docfoo.executable='fixture.exe';store.data.docfoo.library=library;store.data.docfoo.scope='';store.data.docfoo.install={status:'installed',version:'0.2.1',phase:'ready',message:'fixture'};store.data.docfoo.answerModelKey='openai/writer';});
  const calls=[];let supported=true,release,gate;
  const decisions={prepare:async()=>({env:{OPENROUTER_API_KEY:'private-routing-key'},secrets:['private-routing-key'],disabled:false})};
  const service=new Docfoo(store,()=>{},async(config,args,options)=>{
    if(options.command==='kg.status')return {built:[''],capabilities:supported?[DOCFOO_DECISION_CAPABILITY]:[]};
    if(options.command==='resources.list')return {tree:[]};
    if(options.command==='setup')return {ready:true};
    if(options.command==='kg.query'){calls.push({config,args});if(gate)await gate;return {scope:'',answer_markdown:'Evidence answer',model:'writer',citations:[],figures:[]};}
    throw new Error('Unexpected command');
  },{library,directory:root,decisions,connections:{options:()=>[{key:'openai/writer',name:'Writer',vision:false}],preferred:()=>null,prepare:async()=>({model:'openai/writer',env:{PIKINS_DOCFOO_API_KEY:'private-writer-key'},secrets:['private-writer-key'],close:async()=>{}})}});
  await service.init();await service.refresh();
  try{await work({store,service,calls,setSupported:value=>{supported=value;},gate:()=>{gate=new Promise(r=>{release=r;});return ()=>{gate=undefined;release();};}});}finally{release?.();await service.shutdown();}
}

test('DocFoo snapshots the selected decision model for queued requests and passes separately resolved auth/flags',()=>fixture(root=>docfooFixture(root,async({store,service,calls,gate})=>{
  assert.equal(store.data.docfoo.decisionModel,DEFAULT_DOCFOO_DECISION_MODEL);
  const release=gate(),first=service.query('First question');while(calls.length<1)await new Promise(r=>setTimeout(r,5));
  await store.transaction(()=>{store.data.docfoo.decisionModel='nace-ai/drex-v2';});const second=service.query('Second question');
  while(store.data.docfoo.queries.length<2)await new Promise(r=>setTimeout(r,5));await store.transaction(()=>{store.data.docfoo.decisionModel='microsoft/decision-1';});release();await Promise.all([first,second]);
  assert.ok(calls[0].args.includes('--decision-model=typesafe/jev-1.13'));assert.ok(calls[1].args.includes('--decision-model=nace-ai/drex-v2'));assert.ok(calls.every(call=>call.args.includes('--decision-provider=openrouter')));
  assert.equal(calls[1].config.env.OPENROUTER_API_KEY,'private-routing-key');assert.equal(calls[1].config.env.PIKINS_DOCFOO_API_KEY,'private-writer-key');assert.ok(calls[1].config.secrets.includes('private-routing-key'));
  assert.ok(!JSON.stringify(store.data).includes('private-routing-key'));
})));

test('queued study batches pin one decision-model selection before their FIFO starts',()=>fixture(root=>docfooFixture(root,async({store,service,calls,gate})=>{
  const release=gate(),foreground=service.query('Occupy the queue');while(calls.length<1)await new Promise(r=>setTimeout(r,5));
  await store.transaction(()=>{store.data.docfoo.decisionModel='nace-ai/drex-v2';});
  const comments=[{id:'study-comment',question:'Explain the passage',anchor:{text:'A passage'},context:'Nearby source context',status:'queued'}];
  const document={library:store.data.docfoo.library,file:'source.md',selectedScope:'',comments};
  const study=service.answerComments(document,comments,new AbortController().signal);
  await store.transaction(()=>{store.data.docfoo.decisionModel='microsoft/decision-1';});release();await Promise.all([foreground,study]);
  assert.ok(calls[1].args.includes('--decision-model=nace-ai/drex-v2'));assert.equal(comments[0].status,'done');
})));

test('older CLI capabilities block querying with an update-needed message, never silently ignore settings',()=>fixture(root=>docfooFixture(root,async({service,calls,setSupported})=>{
  setSupported(false);await service.refresh();await assert.rejects(service.query('Should not query'),/Update DocFoo.*selected model was not ignored/);assert.equal(calls.length,0);assert.equal(service.snapshot().decisionRoutingSupported,false);
})));
