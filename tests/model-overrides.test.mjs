import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { InMemoryCredentialStore } from '@earendil-works/pi-ai';
import { getBuiltinModelDataGeneratedAt } from '@earendil-works/pi-ai/providers/all';
import { ModelOverrides } from '../dist/main/providers/model-overrides.js';
import { docfooConnections } from '../dist/main/docfoo/docfoo-connection.js';

const fixture=async work=>{const root=mkdtempSync(path.join(os.tmpdir(),'pikins-model-overrides-'));try{return await work(root);}finally{rmSync(root,{recursive:true,force:true});}};
async function runtime(root,extra={}) {const value=await ModelRuntime.create({credentials:new InMemoryCredentialStore(),modelsPath:path.join(root,'models.json'),modelsStorePath:path.join(root,'models-store.json'),...extra});await value.setRuntimeApiKey('openai','offline-model-fixture');return value;}
const key='openai/gpt-4o-mini';

test('Pi model token overrides persist and reset to the true catalogue defaults after restart',()=>fixture(async root=>{
  const api=await runtime(root),manager=new ModelOverrides(root),before=manager.list(api).find(item=>item.key===key);
  manager.set(api,key,{contextWindow:64000,maxTokens:2048});await api.refresh({allowNetwork:false,providers:['openai']});
  assert.equal(api.getModel('openai','gpt-4o-mini').contextWindow,64000);assert.equal(api.getModel('openai','gpt-4o-mini').maxTokens,2048);assert.ok(manager.keys().has(key));
  const restarted=await runtime(root),info=new ModelOverrides(root).list(restarted).find(item=>item.key===key);
  assert.deepEqual(info.defaults,before.defaults);assert.deepEqual(info.effective,{contextWindow:64000,maxTokens:2048});assert.deepEqual(info.override,{contextWindow:64000,maxTokens:2048});
  manager.set(restarted,key,{});await restarted.refresh({allowNetwork:false,providers:['openai']});assert.equal(manager.keys().has(key),false);assert.equal(restarted.getModel('openai','gpt-4o-mini').contextWindow,before.defaults.contextWindow);
  assert.deepEqual(JSON.parse(readFileSync(manager.file,'utf8')),{providers:{}});assert.ok(!readdirSync(root).some(file=>file.endsWith('.tmp')));
}));

test('limit saves preserve custom providers, other models, and non-limit overrides; no config secrets reach UI records',()=>fixture(async root=>{
  const document={description:'preserve me',providers:{openai:{modelOverrides:{'gpt-4o-mini':{compat:{supportsStore:false},name:'Local label'},'gpt-4o':{maxTokens:2000}}},custom:{baseUrl:'https://example.invalid/v1',api:'openai-completions',apiKey:'not-a-real-key',headers:{'X-Private':'fixture-private-header'},models:[{id:'model',contextWindow:90000,maxTokens:4000}]}}};
  writeFileSync(path.join(root,'models.json'),JSON.stringify(document));const api=await runtime(root),manager=new ModelOverrides(root);
  manager.set(api,key,{contextWindow:120000,maxTokens:5000});let saved=JSON.parse(readFileSync(manager.file,'utf8'));
  assert.deepEqual(saved.providers.custom,document.providers.custom);assert.deepEqual(saved.providers.openai.modelOverrides['gpt-4o'],document.providers.openai.modelOverrides['gpt-4o']);assert.equal(saved.description,document.description);
  manager.set(api,key,{});saved=JSON.parse(readFileSync(manager.file,'utf8'));assert.deepEqual(saved.providers.openai.modelOverrides['gpt-4o-mini'],{compat:{supportsStore:false},name:'Local label'});assert.ok(manager.keys().has(key));
  const records=manager.list(api);assert.ok(!JSON.stringify(records).includes('fixture-private-header'));assert.ok(!JSON.stringify(records).includes('not-a-real-key'));assert.deepEqual(records.find(item=>item.key==='custom/model').defaults,{contextWindow:90000,maxTokens:4000});
}));

test('invalid limit drafts and malformed config cannot overwrite a saved models.json',()=>fixture(async root=>{
  const api=await runtime(root),manager=new ModelOverrides(root);manager.set(api,key,{maxTokens:2048});
  for(const value of [null,[],1,{name:'Unsupported field'},{contextWindow:0},{maxTokens:-1},{maxTokens:1.1},{maxTokens:'2048'},{contextWindow:1000,maxTokens:1001},{contextWindow:10},{maxTokens:Number.MAX_SAFE_INTEGER+1}]){const before=readFileSync(manager.file,'utf8');assert.throws(()=>manager.set(api,key,value));assert.equal(readFileSync(manager.file,'utf8'),before);}
  assert.throws(()=>manager.set(api,'openai/unknown',{}),/usable model/);
  for(const text of ['not JSON','[]','null']){writeFileSync(manager.file,text);assert.throws(()=>manager.set(api,key,{}));assert.equal(readFileSync(manager.file,'utf8'),text);}
}));

test('effective token overrides are passed privately to the integrated DocFoo reader and answerer',()=>fixture(async root=>{
  const api=await runtime(root),manager=new ModelOverrides(root);manager.set(api,key,{contextWindow:70000,maxTokens:3000});await api.refresh({allowNetwork:false,providers:['openai']});
  const connections=docfooConnections(()=>api,path.join(root,'connections'),()=>key,model=>manager.keys().has(model));
  assert.equal(connections.options().find(item=>item.key===key).overridden,true);
  const connection=await connections.prepare(key,new AbortController().signal);try{const config=JSON.parse(readFileSync(path.join(connection.env.DOCFOO_AGENT_DIR,'models.json'),'utf8')),model=config.providers.openai.models[0];assert.equal(model.contextWindow,70000);assert.equal(model.maxTokens,3000);assert.ok(!JSON.stringify(config).includes('offline-model-fixture'));}finally{await connection.close();}
}));

test('forced Pi refresh fetches new catalogue models, bypasses TTL, preserves overrides and restores cached models offline',()=>fixture(async root=>{
  const requests=[];let generation=1;const server=createServer((request,response)=>{requests.push(request.url);response.setHeader('Content-Type','application/json');response.setHeader('Last-Modified',new Date((getBuiltinModelDataGeneratedAt()??Date.now())+60000).toUTCString());
    if(new URL(request.url,'http://127.0.0.1').pathname!=='/api/models/providers/openai'){response.statusCode=404;response.end('{}');return;}
    response.end(JSON.stringify([{id:`fresh-fixture-${generation}`,name:`Fresh fixture ${generation}`,api:'openai-completions',provider:'openai',baseUrl:'https://example.invalid/v1',reasoning:false,input:['text','image'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:100000,maxTokens:5000}]));
  });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address(),api=await runtime(root,{catalogBaseUrl:`http://127.0.0.1:${address.port}`}),manager=new ModelOverrides(root);
  try{manager.set(api,key,{maxTokens:2048});const first=await api.refresh({allowNetwork:true,force:true,providers:['openai'],signal:AbortSignal.timeout(10000)});assert.equal(first.aborted,false);assert.equal(first.errors.size,0);assert.ok(api.getAvailableSnapshot().some(model=>model.id==='fresh-fixture-1'));
    const count=requests.length;await api.refresh({allowNetwork:true,providers:['openai']});assert.equal(requests.length,count);generation=2;await api.refresh({allowNetwork:true,force:true,providers:['openai']});assert.ok(requests.length>count);assert.ok(api.getAvailableSnapshot().some(model=>model.id==='fresh-fixture-2'));assert.equal(api.getModel('openai','gpt-4o-mini').maxTokens,2048);
  }finally{await new Promise(resolve=>server.close(resolve));}
  const restored=await runtime(root);assert.ok(restored.getAvailableSnapshot().some(model=>model.id==='fresh-fixture-2'));assert.equal(restored.getModel('openai','gpt-4o-mini').maxTokens,2048);
}));
