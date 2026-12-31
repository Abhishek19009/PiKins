import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store, createBot, closeStores, profileText, failWrites } from './profile-fixture.mjs';
import { Approvals } from '../dist/main/security/approvals.js';
import { browserTools } from '../dist/main/browser/browser-tools.js';
import { canRememberAction } from '../dist/shared/security/permissions.js';
async function fixture(fn) {
  const root=mkdtempSync(path.join(tmpdir(),'pikins-permissions-')),store=new Store(root),gate=new Approvals(store);
  try{await fn(store,gate,root);}finally{try{await gate.shutdown();}finally{await closeStores(root);rmSync(root,{recursive:true,force:true});}}
}
async function start(store,gate,...args){const waiting=gate.request(...args);await store.flush();return {waiting,item:store.data.approvals.at(-1)};}
async function decide(store,gate,bot,tool,decision){const {waiting,item}=await start(store,gate,bot,tool,tool);assert.equal(await gate.respond(item.id,decision),true);return waiting;}

test('similar grants match exactly one action and one bot, recording automatic approvals in audit',()=>fixture(async(store,gate)=>{
  const bot=store.data.activeBotId,peer=createBot('Peer');store.data.bots.push(peer);await store.save();
  assert.equal(await decide(store,gate,bot,'screenshot','allow-similar'),true);
  assert.equal(await gate.request(bot,'screenshot','next capture'),true);assert.equal(store.data.approvals.at(-1).status,'approved');
  assert.deepEqual(gate.permissionsFor(bot),{all:false,tools:['screenshot']});
  const click=gate.request(bot,'click','different action'),other=gate.request(peer.id,'screenshot','different bot');await store.flush();
  assert.equal(store.data.approvals.filter(item=>item.status==='pending').length,2);
  gate.cancelBot(bot);gate.cancelBot(peer.id);assert.equal(await click,false);assert.equal(await other,false);
}));
test('broad grants include commands/external access but never suppress destructive, plugin or unknown-tool approvals',()=>fixture(async(store,gate)=>{
  const bot=store.data.activeBotId;await decide(store,gate,bot,'click','allow-all');
  for(const tool of ['type','key_press','screenshot','write_file','run_shell','run_project_task','outside_workspace_read','outside_workspace_list','outside_workspace_write','save_memory','create_routine'])assert.equal(await gate.request(bot,tool,'approved action'),true);
  for(const tool of ['delete_file','composio:grant:send_email','composio:connect','new_unknown_tool']){
    assert.equal(canRememberAction(tool),false);const {waiting,item}=await start(store,gate,bot,tool,'always ask');
    assert.equal(item.status,'pending');await assert.rejects(gate.respond(item.id,'allow-similar'),/individual approval/);await assert.rejects(gate.respond(item.id,'allow-all'),/individual approval/);
    assert.equal(item.status,'pending');await gate.respond(item.id,true);assert.equal(await waiting,true);
  }
}));
test('grants resolve simultaneous matching pending calls but never authorize an interrupted call',()=>fixture(async(store,gate)=>{
  const bot=store.data.activeBotId,{waiting:one,item:first}=await start(store,gate,bot,'click','one'),{waiting:two}=await start(store,gate,bot,'click','two');
  store.data.approvals.push({...first,id:'old-process',status:'interrupted'});await store.save();
  await gate.respond(first.id,'allow-similar');assert.equal(await one,true);assert.equal(await two,true);
  assert.equal(await gate.respond('old-process','allow-all'),false);assert.equal(store.data.approvals.at(-1).status,'interrupted');
}));
test('individual/broad revocation is immediate, grants are session-only and Stop does not revoke consent',()=>fixture(async(store,gate,root)=>{
  const bot=store.data.activeBotId;await decide(store,gate,bot,'click','allow-similar');await decide(store,gate,bot,'screenshot','allow-all');
  gate.cancelBot(bot);assert.equal(gate.permissionsFor(bot).all,true);gate.revoke(bot,'*');assert.deepEqual(gate.permissionsFor(bot),{all:false,tools:['click']});
  gate.revoke(bot,'click');assert.deepEqual(gate.permissionsFor(bot),{all:false,tools:[]});await decide(store,gate,bot,'type','allow-similar');
  await gate.shutdown();const reopened=new Store(root),fresh=new Approvals(reopened);assert.deepEqual(fresh.permissionsFor(bot),{all:false,tools:[]});
  assert.equal(profileText(store.file).includes('allow-similar'),false);await fresh.shutdown();gate.revoke(bot);assert.deepEqual(gate.permissionsFor(bot),{all:false,tools:[]});
}));
test('expired and aborted requests cannot establish remembered consent; notification may respond synchronously',()=>fixture(async(store,gate)=>{
  const bot=store.data.activeBotId,abort=new AbortController();abort.abort();const before=store.data.approvals.length;
  assert.equal(await gate.request(bot,'click','cancelled',abort.signal),false);assert.equal(store.data.approvals.length,before);
  const {waiting:expired,item}=await start(store,gate,bot,'click','expired');item.expiresAt=0;await gate.respond(item.id,'allow-all');assert.equal(await expired,false);assert.equal(gate.permissionsFor(bot).all,false);
  gate.onChange=()=>{const pending=store.data.approvals.find(item=>item.status==='pending');if(pending)void gate.respond(pending.id,'allow-similar');};
  assert.equal(await gate.request(bot,'click','synchronous'),true);gate.onChange=()=>{};
}));
test('notebook execution consent is scoped to one bot, action, notebook and runtime epoch',()=>fixture(async(store,gate)=>{
  const bot=store.data.activeBotId,peer=createBot('Peer');store.data.bots.push(peer);await store.save();gate.openNotebookSession('book','epoch-one');
  const request=(id,tool='marimo_execute',book='book',epoch='epoch-one')=>start(store,gate,id,tool,'Live Python',undefined,book,epoch);
  const {waiting:first,item}=await request(bot),{waiting:queued}=await request(bot);await gate.respond(item.id,'allow-notebook');
  assert.equal(await first,true);assert.equal(await queued,true);assert.equal(await gate.request(bot,'marimo_execute','Live Python',undefined,'book','epoch-one'),true);
  assert.deepEqual(gate.notebookExecutors('book','epoch-one'),[bot]);assert.deepEqual(gate.permissionsFor(bot),{all:false,tools:[]});
  for(const [id,tool,book,epoch] of [[peer.id,'marimo_execute','book','epoch-one'],[bot,'marimo_install_packages','book','epoch-one'],[bot,'marimo_execute','other','epoch-one'],[bot,'marimo_execute','book','old-epoch'],[bot,'delete_file','book','epoch-one']]){
    const {waiting,item:pending}=await request(id,tool,book,epoch);assert.equal(pending.status,'pending');
    if(tool!=='marimo_execute'||book!=='book'||epoch!=='epoch-one')await assert.rejects(gate.respond(pending.id,'allow-notebook'),/running notebook/);
    await gate.respond(pending.id,'deny');assert.equal(await waiting,false);
  }
  gate.revoke(bot,'marimo_execute');assert.deepEqual(gate.notebookExecutors('book','epoch-one'),[]);const {waiting:again,item:next}=await request(bot);await gate.respond(next.id,'allow-notebook');await again;
  gate.closeNotebookSession('book','stale-view');assert.deepEqual(gate.notebookExecutors('book','epoch-one'),[bot]);gate.closeNotebookSession('book','epoch-one');gate.openNotebookSession('book','epoch-two');
  const {waiting:fresh,item:current}=await request(bot,'marimo_execute','book','epoch-two');await gate.respond(current.id,'deny');await fresh;
}));
test('expired, aborted and restarted notebook requests cannot establish consent',()=>fixture(async(store,gate,root)=>{
  const bot=store.data.activeBotId;gate.openNotebookSession('book','epoch');
  const {waiting:first,item:expired}=await start(store,gate,bot,'marimo_execute','Live',undefined,'book','epoch');expired.expiresAt=0;await gate.respond(expired.id,'allow-notebook');assert.equal(await first,false);
  const abort=new AbortController(),{waiting:cancelled,item:old}=await start(store,gate,bot,'marimo_execute','Live',abort.signal,'book','epoch');abort.abort();assert.equal(await cancelled,false);await store.flush();assert.equal(await gate.respond(old.id,'allow-notebook'),false);
  const {waiting,item}=await start(store,gate,bot,'marimo_execute','Live',undefined,'book','epoch');await gate.respond(item.id,'allow-notebook');await waiting;assert.deepEqual(gate.notebookExecutors('book','epoch'),[bot]);
  await gate.shutdown();const reopened=new Store(root),fresh=new Approvals(reopened);fresh.openNotebookSession('book','new-epoch');assert.deepEqual(fresh.notebookExecutors('book','new-epoch'),[]);
  assert.ok(!profileText(store.file).includes('allow-notebook'));await fresh.shutdown();assert.deepEqual(gate.notebookExecutors('book','epoch'),[]);
}));
test('failed approval audit writes roll back notebook consent and leave a retryable request',()=>fixture(async(store,gate)=>{
  const bot=store.data.activeBotId;gate.openNotebookSession('book','epoch');const {waiting,item}=await start(store,gate,bot,'marimo_execute','Live',undefined,'book','epoch'),recover=failWrites(store,'disk failure');
  try{await assert.rejects(gate.respond(item.id,'allow-notebook'),/disk failure/);assert.equal(item.status,'pending');assert.deepEqual(gate.notebookExecutors('book','epoch'),[]);}finally{recover();}
  await gate.respond(item.id,'deny');assert.equal(await waiting,false);
}));
test('remembered browser consent retains privacy, page identity and abort checks',()=>fixture(async(store,gate)=>{
  const bot=store.data.activeBotId;await decide(store,gate,bot,'click','allow-similar');let privatePage=false,url='https://example.com',clicks=0;
  const browser={agentPaused:false,touch(){},refreshPrivacy:async()=>{},isPrivate:()=>privatePage,isBlocked:()=>privatePage,getActiveId:()=>1,getTabs:()=>[{id:1,url}],describeRef:async()=>'Submit',clickRef:async()=>{clicks++;return 'clicked';}};
  const click=browserTools(bot,browser,gate).find(tool=>tool.name==='click');await click.execute('ok',{ref:'e1'},new AbortController().signal);assert.equal(clicks,1);
  privatePage=true;await click.execute('private',{ref:'e1'},new AbortController().signal);assert.equal(clicks,1);
  privatePage=false;gate.onChange=()=>{url='https://other.example';};const result=await click.execute('changed',{ref:'e1'},new AbortController().signal);assert.match(result.content[0].text,/Page changed/);assert.equal(clicks,1);gate.onChange=()=>{};
}));
