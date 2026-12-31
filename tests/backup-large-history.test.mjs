import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, statSync, rmSync, openSync, closeSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { Store, closeStores } from './profile-fixture.mjs';
import { collectBackup, prepareBackupContent } from '../dist/main/backup/backup-content.js';
const assistant=(text,timestamp)=>({role:'assistant',content:[{type:'text',text}],timestamp,stopReason:'stop',api:'openai-completions',provider:'fixture',model:'offline',usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}});

for(const count of [0,200000])test(`a real portable backup/restore handles ${count} retained archived messages without spreading timestamps`,{timeout:90000},async()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'pikins-large-backup-'));
  try{
    const store=new Store(root),bot=store.data.bots[0],directory=path.join(root,'sessions',bot.id);mkdirSync(directory,{recursive:true});
    const manager=SessionManager.create(root,directory);manager.appendMessage({role:'user',content:'Current question',timestamp:count+10});manager.appendMessage(assistant('Current END_SENTINEL',count+11));bot.sessionFile=manager.getSessionFile();
    if(count){
      const file=path.join(directory,'transcript.jsonl'),fd=openSync(file,'wx');
      try{
        writeFileSync(fd,JSON.stringify({type:'transcript_archive',version:1,id:'large-history',botId:bot.id})+'\n');
        for(let offset=0;offset<count;offset+=1000){let batch='';for(let i=offset;i<Math.min(count,offset+1000);i++){const id=`archived-${i}`;batch+=JSON.stringify({type:'transcript',id,messages:[{role:'assistant',id,text:`Retained ${i}`,time:i+1}]})+'\n';}writeFileSync(fd,batch);}
      }finally{closeSync(fd);}
      bot.transcript={file,bytes:statSync(file).size,compactionId:'large-history'};
    }
    store.data.composio.audit=[0,1,count+10].map(at=>({id:String(at),botId:bot.id,toolkit:'fixture',accountLabel:'local',tool:'FIXTURE_READ',at,status:'success',summary:'Audit'}));await store.save();
    const stage=path.join(root,'snapshot'),manifest=collectBackup(root,stage),data=JSON.parse(readFileSync(path.join(stage,'pikins.json'),'utf8'));
    assert.deepEqual(data.composio.audit.map(item=>item.at),count?[1,count+10]:[count+10]);assert.ok(manifest.bytes<500*1024*1024);
    if(count){const copied=readFileSync(path.join(stage,'sessions',bot.id,'transcript.jsonl'),'utf8');assert.equal(copied.split('\n').length,count+2);assert.ok(copied.includes('Retained 199999'));}
    prepareBackupContent(stage,path.join(root,'restored'));const restored=JSON.parse(readFileSync(path.join(stage,'pikins.json'),'utf8')).bots.find(item=>item.id===bot.id);assert.equal(!!restored.transcript,!!count);
  }finally{await closeStores(root);rmSync(root,{recursive:true,force:true});}
});

test('backup time filtering handles a retained message with no timestamp and a bot with no transcript',async()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'pikins-backup-times-'));
  try{
    const store=new Store(root),bot=store.data.bots[0],directory=path.join(root,'sessions',bot.id);mkdirSync(directory,{recursive:true});const manager=SessionManager.create(root,directory);manager.appendMessage(assistant('Missing timestamp',undefined));bot.sessionFile=manager.getSessionFile();
    store.data.composio.audit=[bot.id,store.data.bots.at(-1).id].map((botId,i)=>({id:String(i),botId,toolkit:'fixture',accountLabel:'local',tool:'FIXTURE_READ',at:100,status:'success',summary:'Audit'}));await store.save();
    const stage=path.join(root,'snapshot');collectBackup(root,stage);assert.deepEqual(JSON.parse(readFileSync(path.join(stage,'pikins.json'),'utf8')).composio.audit,[]);
  }finally{await closeStores(root);rmSync(root,{recursive:true,force:true});}
});
