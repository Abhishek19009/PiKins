import test from 'node:test';
import assert from 'node:assert/strict';
import { DialogRequests } from '../dist/main/ipc/dialog-bridge.js';
import { readFileSync } from 'node:fs';

test('app dialog requests are correlated, resolve once, validate responses and release on renderer loss',async()=>{
  const requests=[],bridge=new DialogRequests(request=>requests.push(request)),one=bridge.request({title:'Delete bot?',message:'Keep chat files',danger:true}),two=bridge.request({title:'Stop?',message:'Keep documents'});
  assert.notEqual(requests[0].id,requests[1].id);assert.throws(()=>bridge.respond(requests[0].id,'yes'),/Invalid/);assert.equal(bridge.respond('unknown',true),false);
  assert.equal(bridge.respond(requests[1].id,true),true);assert.equal(await two,true);assert.equal(bridge.respond(requests[1].id,true),false);bridge.cancelAll();assert.equal(await one,false);
});

test('application messages no longer use OS confirmations or alerts; file pickers stay native',()=>{
  for(const file of ['src/renderer/renderer.ts','src/renderer/skills/skills.ts','src/main/main.ts']){const text=readFileSync(file,'utf8');assert.doesNotMatch(text,/(?<![\w.])(?:confirm|prompt)\s*\(|(?:window\.)?(?:alert|confirm)\s*\(\s*["'`]|dialog\.(?:showMessageBox|showErrorBox)\s*\(/);}
  assert.match(readFileSync('src/main/main.ts','utf8'),/dialog\.showOpenDialog/);
});
