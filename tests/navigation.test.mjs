import test from 'node:test';
import assert from 'node:assert/strict';
import { createNavigationTools } from '../dist/main/browser/tools/navigation.js';
import { browserTools } from '../dist/main/browser/browser-tools.js';

test('agent navigation signals a live launch before network loading finishes',async()=>{
  let tab=-1,finish,launches=0;
  const loaded=new Promise(resolve=>{finish=resolve;});
  const browser={getActiveId:()=>tab,getWebContents:()=>tab<0?undefined:{},navigateAndWait:()=>{tab=1;return loaded;}};
  const navigate=createNavigationTools(browser,()=>{launches++;}).find(tool=>tool.name==='navigate');
  const work=navigate.execute('launch',{url:'https://example.com'});
  assert.equal(launches,1);finish('Opened page');assert.equal((await work).content[0].text,'Opened page');assert.equal(launches,1);
});

test('invalid addresses and rejected new tabs do not signal a browser launch',async()=>{
  let tab=1,launches=0,calls=0;
  const browser={getActiveId:()=>tab,getWebContents:()=>({}),navigateAndWait:async()=>{calls++;return 'Could not open a new tab.';}};
  const navigate=createNavigationTools(browser,()=>{launches++;}).find(tool=>tool.name==='navigate');
  await navigate.execute('invalid',{url:'find something useful'});assert.equal(calls,0);assert.equal(launches,0);
  await navigate.execute('blocked-tab',{url:'https://example.com',new_tab:true});assert.equal(calls,1);assert.equal(launches,0);
  browser.navigateAndWait=async()=>{tab++;return 'Opened';};await navigate.execute('new-tab',{url:'https://example.com',new_tab:true});assert.equal(launches,1);
});

test('navigating an existing browser signals once, while paused/private navigation never opens a panel',async()=>{
  let launches=0,privatePage=false;
  const browser={agentPaused:false,touch(){},refreshPrivacy:async()=>{},isPrivate:()=>privatePage,isBlocked:()=>privatePage,getActiveId:()=>1,getTabs:()=>[{id:1,url:'https://example.com'}],getWebContents:()=>({}),navigateAndWait:async()=> 'Navigated'};
  const navigate=browserTools('bot',browser,{request:async()=>true},()=>{launches++;}).find(tool=>tool.name==='navigate');
  await navigate.execute('existing',{url:'https://example.com'});assert.equal(launches,1);
  privatePage=true;await navigate.execute('private',{url:'https://example.com'});assert.equal(launches,1);
  privatePage=false;browser.agentPaused=true;await navigate.execute('paused',{url:'https://example.com'});assert.equal(launches,1);
});

test('local navigation waits for read authorization, then launches a screenshot-capable tab',async()=>{
  let tab=-1,authorize,launches=0,received;
  const granted=new Promise(resolve=>{authorize=resolve;});
  const browser={
    localFiles:{workspace:'/workspace',canRead:()=>true,authorize:async address=>{assert.equal(address.path,'preview.html');return granted;}},
    getActiveId:()=>tab,getWebContents:()=>tab<0?undefined:{getURL:()=>received?.url},
    refreshPrivacy:async()=>{},isBlocked:()=>false,
    navigateAndWait:async(url,newTab)=>{received={url,newTab};tab=1;return 'Opened local preview';},
  };
  const navigate=createNavigationTools(browser,()=>{launches++;}).find(tool=>tool.name==='navigate');
  const work=navigate.execute('local',{url:'preview.html',new_tab:true});
  assert.equal(launches,0);assert.equal(received,undefined);
  authorize('file:///workspace/preview.html');
  assert.equal((await work).content[0].text,'Opened local preview');
  assert.deepEqual(received,{url:'file:///workspace/preview.html',newTab:true});assert.equal(launches,1);
});

test('unsupported URLs, missing workspace and denied local reads do not launch or navigate',async()=>{
  let launches=0,calls=0;
  const browser={getActiveId:()=>-1,getWebContents:()=>undefined,navigateAndWait:async()=>{calls++;return 'Opened';}};
  const navigate=createNavigationTools(browser,()=>{launches++;}).find(tool=>tool.name==='navigate');
  assert.match((await navigate.execute('no-workspace',{url:new URL('../report.pdf',import.meta.url).href})).content[0].text,/workspace/);
  await navigate.execute('scheme',{url:'data:text/html,<h1>unsafe</h1>'});
  browser.localFiles={workspace:'/workspace',authorize:async()=>{throw new Error('Denied or expired');}};
  assert.match((await navigate.execute('denied',{url:'report.pdf'})).content[0].text,/Denied/);
  assert.equal(calls,0);assert.equal(launches,0);
});

test('local-file approval waits retain active-page, pause, privacy and cancellation checks',async()=>{
  for(const change of ['tab','url','blocked','abort','file-access']){
    let tab=1,url='https://example.com',blocked=false,permitted=true,calls=0,launches=0,authorize;
    const abort=new AbortController(),granted=new Promise(resolve=>{authorize=resolve;});
    const page={getURL:()=>url};
    const browser={localFiles:{workspace:'/workspace',canRead:()=>permitted,authorize:async()=>granted},getActiveId:()=>tab,getWebContents:()=>page,refreshPrivacy:async()=>{},isBlocked:()=>blocked,navigateAndWait:async()=>{calls++;return 'Opened';}};
    const navigate=createNavigationTools(browser,()=>{launches++;}).find(tool=>tool.name==='navigate');
    const work=navigate.execute('racing-local',{url:'report.pdf'},abort.signal);
    if(change==='tab')tab=2;else if(change==='url')url='https://other.example';else if(change==='blocked')blocked=true;else if(change==='file-access')permitted=false;else abort.abort();
    authorize('file:///workspace/report.pdf');await work;
    assert.equal(calls,0,change);assert.equal(launches,0,change);
  }
});

test('private or paused browsers never request local file consent, and local screenshots still need approval',async()=>{
  let privatePage=true,reads=0,shots=0,approvals=0;
  const browser={agentPaused:false,touch(){},refreshPrivacy:async()=>{},isPrivate:()=>privatePage,isBlocked:()=>privatePage,getActiveId:()=>1,getTabs:()=>[{id:1,url:'file:///workspace/preview.html'}],getWebContents:()=>({getURL:()=> 'file:///workspace/preview.html'}),localFiles:{workspace:'/workspace',authorize:async()=>{reads++;return 'file:///workspace/preview.html';}},screenshot:async()=>{shots++;return {data:'png',width:10,height:10};}};
  const tools=browserTools('bot',browser,{request:async()=>{approvals++;return false;}}),navigate=tools.find(tool=>tool.name==='navigate'),shot=tools.find(tool=>tool.name==='screenshot');
  await navigate.execute('private',{url:'preview.html'});privatePage=false;browser.agentPaused=true;
  await navigate.execute('paused',{url:'preview.html'});assert.equal(reads,0);
  browser.agentPaused=false;await shot.execute('local-shot',{});assert.equal(approvals,1);assert.equal(shots,0);
});
