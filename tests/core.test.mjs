import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store, createBot, closeStores, until } from './profile-fixture.mjs';
import { Scheduler, nextOccurrence } from '../dist/main/agents/scheduler.js';
import { Approvals } from '../dist/main/security/approvals.js';
import { scopedPath, taskEnvironment, agentWorkingDirectory, workspaceTools } from '../dist/main/workspace/workspace.js';
import { browserTools } from '../dist/main/browser/browser-tools.js';
async function fixture(fn){const root=mkdtempSync(path.join(tmpdir(),'pikins-test-'));try{return await fn(root);}finally{await closeStores(root);rmSync(root,{recursive:true,force:true});}}
test('persists designated Chief, profiles, schedules and interrupted approvals',()=>fixture(async root=>{
  const store=new Store(root);assert.equal(store.data.bots.filter(b=>b.role==='chief').length,1);
  const bot=createBot('Researcher');store.data.bots.push(bot);await store.save();
  const approvals=new Approvals(store);const pending=approvals.request(bot.id,'write_file','write sample');
  await store.flush();await approvals.shutdown();await store.close();
  const reopened=new Store(root);assert.equal(reopened.data.bots.length,3);assert.equal(reopened.data.composio.userId,store.data.composio.userId);assert.ok(reopened.data.bots.every(b=>Number.isSafeInteger(b.avatarVariant)));assert.equal(reopened.data.bots.find(b=>b.handle==='docfoo').id,'builtin-docfoo');assert.equal(reopened.data.approvals[0].status,'interrupted');
  return pending.then(result=>assert.equal(result,false));
}));
test('hidden failed-turn timestamps survive restart without deleting the SDK session',()=>fixture(async root=>{
  const store=new Store(root),bot=store.data.bots[0];
  bot.hiddenTurnTimes=[1700000000000];await store.save();await store.close();
  const reopened=new Store(root).bot(bot.id);
  assert.deepEqual(reopened.hiddenTurnTimes,[1700000000000]);
  assert.equal(store.data.bots.length,2);
}));
test('approval requests are idempotent and never authorize a restarted tool',async()=>{
  const root=mkdtempSync(path.join(tmpdir(),'pikins-test-'));try{const store=new Store(root);const gate=new Approvals(store);const waiting=gate.request(store.data.activeBotId,'click','click send');await store.flush();const item=store.data.approvals[0];assert.equal(await gate.respond(item.id,true),true);assert.equal(await waiting,true);assert.equal(await gate.respond(item.id,true),false);await gate.shutdown();}finally{await closeStores(root);rmSync(root,{recursive:true,force:true});}
});
test('interval schedule coalesces missed runs and prevents overlaps',async()=>{
  const root=mkdtempSync(path.join(tmpdir(),'pikins-test-'));try{const store=new Store(root);let release;let calls=0;const wait=new Promise(resolve=>release=resolve);
  const scheduler=new Scheduler(store,async()=>{calls++;await wait;return 'done';},()=>{});
  const routine=await scheduler.add({botId:store.data.activeBotId,name:'Check',prompt:'Check news',schedule:{kind:'interval',minutes:5}});
  await scheduler.tick(routine.nextRunAt+3600_000);assert.equal(calls,1);assert.equal(routine.running,true);
  await scheduler.tick(routine.nextRunAt+3600_000);assert.equal(calls,1);
  release();await until(()=>!scheduler.active.size);await store.flush();assert.equal(routine.running,false);
  }finally{await closeStores(root);rmSync(root,{recursive:true,force:true});}
});
test('daily schedule accepts IANA zone and skips nonexistent DST minute',()=>{
  const base=Date.parse('2026-03-08T05:00:00.000Z');
  const next=nextOccurrence({kind:'daily',time:'02:30',timezone:'America/New_York'},base);
  assert.equal(new Date(next).toISOString(),'2026-03-09T06:30:00.000Z');
  assert.throws(()=>nextOccurrence({kind:'daily',time:'26:00',timezone:'UTC'}));
});
test('browser tools require consent for clicks and typing and respect private pages',async()=>{
  let approvals=0,clicks=0,types=0,privatePage=false;
  const browser={agentPaused:false,touch(){},refreshPrivacy:async()=>{},isPrivate(){return privatePage;},isBlocked(){return privatePage;},getActiveId(){return 1;},getTabs(){return [{id:1,url:'https://example.com',title:'Example'}];},describeRef:async()=>"Submit",clickRef:async()=>{clicks++;return 'clicked';},typeRef:async()=>{types++;return 'typed';}};
  const tools=browserTools('bot',browser,{request:async()=>{approvals++;return true;}});
  const click=tools.find(t=>t.name==='click'),type=tools.find(t=>t.name==='type');
  const signal=new AbortController().signal;
  await click.execute('click',{ref:'e1'},signal);await type.execute('type',{ref:'e2',text:'hello'},signal);
  assert.equal(approvals,2);assert.equal(clicks,1);assert.equal(types,1);
  privatePage=true;await click.execute('blocked',{ref:'e1'},signal);assert.equal(clicks,1);assert.equal(approvals,2);
});
test('project scripts never inherit model or Composio credentials by default',()=>{
  const env=taskEnvironment({PATH:'bin',COMPOSIO_API_KEY:'FAKE',OPENCODE_API_KEY:'FAKE',AWS_ACCESS_KEY_ID:'FAKE',GH_TOKEN:'FAKE',HOME:'safe'});
  assert.equal(env.PATH,'bin');assert.equal(env.HOME,'safe');assert.equal(env.GIT_CONFIG_NOSYSTEM,'1');
  for(const key of ['COMPOSIO_API_KEY','OPENCODE_API_KEY','AWS_ACCESS_KEY_ID','GH_TOKEN'])assert.equal(env[key],undefined);
});
test('scoped files refuse traversal, symlink escape, and absolute paths',()=>fixture(root=>{
  const workspace=path.join(root,'work');mkdirSync(workspace);
  writeFileSync(path.join(workspace,'ok.txt'),'hi');assert.equal(scopedPath(workspace,'ok.txt'),path.join(workspace,'ok.txt'));
  assert.equal(scopedPath(workspace,'.'),workspace);
  assert.throws(()=>scopedPath(workspace,'../secret'));
  assert.throws(()=>scopedPath(workspace,path.join(root,'secret')));
  try{symlinkSync(root,path.join(workspace,'escape'),'junction');assert.throws(()=>scopedPath(workspace,'escape/secret'));}catch(e){if(e.code!=='EPERM')throw e;}
}));

test('selected project becomes the agent cwd, while unselected bots use private storage',()=>fixture(root=>{
  const bot=createBot('Project bot'),workspace=path.join(root,'project');mkdirSync(workspace);
  assert.equal(agentWorkingDirectory(bot,root),path.join(root,'agents',bot.id));
  bot.workspace=workspace;
  assert.equal(agentWorkingDirectory(bot,root),workspace);
  bot.workspace=path.join(root,'missing');
  assert.throws(()=>agentWorkingDirectory(bot,root));
}));

test('workspace info is grounded; deleting a regular file requires approval and rechecks scope',async()=>{
  const root=mkdtempSync(path.join(tmpdir(),'pikins-delete-test-'));
  try {
    const workspace=path.join(root,'project');mkdirSync(workspace);
    const bot=createBot('Project bot');bot.workspace=workspace;
    const other=path.join(root,'outside.txt');writeFileSync(other,'keep');
    const target=path.join(workspace,'draft.txt');writeFileSync(target,'remove');
    const calls=[];let allow=true;
    const approval={request:async(_botId,tool,description)=>{calls.push({tool,description});return allow;}};
    const tools=workspaceTools(bot,approval),info=tools.find(t=>t.name==='workspace_info'),remove=tools.find(t=>t.name==='delete_file');
    const signal=new AbortController().signal;
    assert.equal((await info.execute('info',{},signal)).content[0].text,`Selected coding workspace: ${workspace}`);
    allow=false;assert.match((await remove.execute('bad',{path:'../outside.txt'},signal)).content[0].text,/Denied/i);
    assert.equal(calls[0].tool,'delete_file');assert.match(calls[0].description,/OUTSIDE/);calls.length=0;
    assert.match((await remove.execute('dir',{path:'.'},signal)).content[0].text,/Choose a file|Only regular files/i);
    try {symlinkSync(other,path.join(workspace,'shortcut.txt'),'file');assert.match((await remove.execute('link',{path:'shortcut.txt'},signal)).content[0].text,/workspace|Symlink/i);} catch(e){if(e.code!=='EPERM')throw e;}
    assert.equal(calls.length,0);
    allow=false;assert.match((await remove.execute('denied',{path:'draft.txt'},signal)).content[0].text,/Denied/);
    assert.equal(readFileSync(target,'utf8'),'remove');assert.equal(calls.length,1);
    allow=true;assert.match((await remove.execute('allowed',{path:'draft.txt'},signal)).content[0].text,/Deleted draft.txt/);
    assert.equal(existsSync(target),false);assert.equal(readFileSync(other,'utf8'),'keep');
    assert.equal(calls[1].tool,'delete_file');assert.match(calls[1].description,/Permanently delete draft.txt/);assert.ok(calls[1].description.includes(workspace));
    const write=tools.find(t=>t.name==='write_file');
    assert.match((await write.execute('write',{path:'new.html',content:'project only'},signal)).content[0].text,/Wrote new.html/);
    assert.equal(readFileSync(path.join(workspace,'new.html'),'utf8'),'project only');
    assert.equal(existsSync(path.join(root,'agents',bot.id,'new.html')),false);
    writeFileSync(target,'old');
    const replaced=workspaceTools(bot,{request:async()=>{writeFileSync(target,'changed during approval');return true;}}).find(t=>t.name==='delete_file');
    assert.match((await replaced.execute('changed',{path:'draft.txt'},signal)).content[0].text,/changed during approval/);
    assert.equal(readFileSync(target,'utf8'),'changed during approval');
    const revoked=workspaceTools(bot,{request:async()=>{bot.workspace=null;return true;}}).find(t=>t.name==='delete_file');
    assert.match((await revoked.execute('revoked',{path:'draft.txt'},signal)).content[0].text,/revoked or changed/);
    assert.equal(existsSync(target),true);
    assert.equal(workspaceTools(bot,approval).length,0);
  } finally {rmSync(root,{recursive:true,force:true});}
});
