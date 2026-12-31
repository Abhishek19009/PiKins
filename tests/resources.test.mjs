import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseMinutes, validMinutes, validateResources, resourceSettings } from '../dist/shared/app/resources.js';
import { Store, closeStores, writeProfile } from './profile-fixture.mjs';
import { HistoryCache } from '../dist/main/chat/history/history-cache.js';
import { ViewUpdates } from '../dist/main/ipc/view-updates.js';
import { applyViewUpdate } from '../dist/shared/contracts/view-update.js';

test('resource fields accept only integer minutes 1–1440; no rounding or partial saves',()=>{
  for(const value of [1,10,1440])assert.equal(validMinutes(value),true);
  for(const value of [0,-1,1441,1.5,NaN,Infinity,'10',null])assert.equal(validMinutes(value),false);
  for(const value of ['', '1.0', '1.5', '1e2','+1',' 1','1s','1441','0'])assert.equal(parseMinutes(value),null);
  assert.equal(parseMinutes('1440'),1440);assert.equal(parseMinutes('1'),1);
  assert.throws(()=>validateResources({piSleepMinutes:1,browserIdleMinutes:2.5}),/whole-number/);
  assert.deepEqual(resourceSettings({piSleepMinutes:0,browserIdleMinutes:1440}),{piSleepMinutes:1,browserIdleMinutes:1440});
});

test('global resource defaults migrate and persist without changing existing bot data',async()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'pikins-resources-'));
  try{const store=new Store(root),before=JSON.stringify(store.data.bots);assert.deepEqual(store.data.resources,{piSleepMinutes:1,browserIdleMinutes:10});
    store.data.resources=validateResources({piSleepMinutes:1440,browserIdleMinutes:1});await store.save();
    const reopened=new Store(root);assert.deepEqual(reopened.data.resources,{piSleepMinutes:1440,browserIdleMinutes:1});assert.equal(JSON.stringify(reopened.data.bots),before);
    delete reopened.data.resources;writeProfile(reopened.file,reopened.data);assert.deepEqual(new Store(root).data.resources,{piSleepMinutes:1,browserIdleMinutes:10});
  }finally{await closeStores(root);rmSync(root,{recursive:true,force:true});}
});

const history=(text='hello')=>({branchKey:text,messages:[{role:'assistant',text}]});
test('inactive histories use LRU, at most two recent chats, and a text budget without truncation',()=>{
  const cache=new HistoryCache(2,600);cache.select('active');const large=history('a'.repeat(1000));cache.set('active',large);
  cache.set('one',history());cache.set('two',history());cache.get('one');cache.set('three',history());
  assert.equal(cache.get('two'),undefined);assert.ok(cache.get('one'));assert.ok(cache.get('three'));assert.equal(cache.get('active'),large);
  cache.set('oversized',history('x'.repeat(500)));assert.equal(cache.get('oversized'),undefined);
  cache.select('three');assert.equal(cache.get('active'),undefined);assert.equal(large.messages[0].text.length,1000);
  cache.retain(new Set(['three']));assert.equal(cache.size,1);cache.clear();assert.equal(cache.size,0);
});

test('a large swarm never retains more than the selected history plus two inactive histories',()=>{
  const cache=new HistoryCache();cache.select('selected');cache.set('selected',history());
  for(let i=0;i<200;i++){cache.set(`bot-${i}`,history());assert.ok(cache.size<=3);}
  assert.ok(cache.get('selected'));assert.ok(cache.get('bot-199'));assert.equal(cache.get('bot-1'),undefined);
});

const fixture=()=>{
  const bot={id:'one',name:'One'},messages=[{id:'m',role:'assistant',text:'Saved reply'}],collaborations=[];
  return {data:{bots:[bot],activeBotId:'one'},views:[{bot,messages,collaborations,busy:false,activity:'Idle',activitySince:null,modelKey:null,thinking:null,levels:[],usage:null,piState:'snoozed',browserTabs:0}],models:[],browser:null};
};
test('status deltas omit unchanged heavy profiles/history and merge without losing cards or messages',()=>{
  const publisher=new ViewUpdates(),first=fixture();assert.equal(publisher.next(first,1).full,first);assert.equal(publisher.next(first,1),null);
  const changed={...first,views:[{...first.views[0],busy:true,piState:'live',activity:'Thinking'}]};
  const update=publisher.next(changed,1).update;assert.equal(update.data,undefined);assert.equal(update.models,undefined);assert.equal(update.views[0].messages,undefined);assert.equal(update.views[0].collaborations,undefined);assert.equal(update.views[0].bot,undefined);
  const merged=applyViewUpdate(first,update);assert.equal(merged.views[0].messages,first.views[0].messages);assert.equal(merged.views[0].collaborations,first.views[0].collaborations);assert.equal(merged.views[0].busy,true);
});
test('completed-reply bridges use incremental IPC and clear without retaining a stale transitional bubble',()=>{
  const publisher=new ViewUpdates(),first=fixture(),reply={id:'response',role:'assistant',text:'Completed intermediate'};
  publisher.next(first,1);const bridged={...first,views:[{...first.views[0],pendingReplies:[reply]}]},update=publisher.next(bridged,1).update;
  assert.equal(update.views[0].messages,undefined);assert.deepEqual(applyViewUpdate(first,update).views[0].pendingReplies,[reply]);
  const status={...bridged,views:[{...bridged.views[0],busy:true}]};assert.equal(publisher.next(status,1).update.views[0].pendingReplies,undefined);
  const completed={...status,views:[{...status.views[0],pendingReplies:[],messages:[...first.views[0].messages,reply]}]},patch=publisher.next(completed,1).update;
  const merged=applyViewUpdate(bridged,patch);assert.deepEqual(merged.views[0].pendingReplies,[]);assert.equal(merged.views[0].messages.at(-1),reply);
});

test('branch replacement, empty Clear, bot switch/deletion and explicit resync never retain old history',()=>{
  const publisher=new ViewUpdates(),first=fixture();publisher.next(first,1);
  const clear={...first,views:[{...first.views[0],messages:[]}]};const patch=publisher.next(clear,2).update;
  assert.deepEqual(applyViewUpdate(first,patch).views[0].messages,[]);
  const removed={...clear,data:{...clear.data,bots:[]},views:[]};assert.deepEqual(applyViewUpdate(clear,publisher.next(removed,3).update).views,[]);
  publisher.reset();assert.equal(publisher.next(first,3).full,first);
});
