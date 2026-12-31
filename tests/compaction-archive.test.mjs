import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, statSync, rmSync, appendFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { stageArchive, recoverArchive, archivedRecords, contextDigest, ARCHIVE_JOURNAL } from '../dist/main/chat/compaction/compaction-archive.js';
import { HistoryIndex } from '../dist/main/chat/history/history-index.js';
import { transcriptMessages, transcriptEntryMessages } from '../dist/main/chat/messages.js';
import { PEER_REQUEST, PEER_OUTGOING } from '../dist/shared/chat/history.js';
const assistant=(text,time,extra=[])=>({role:'assistant',content:[{type:'text',text},...extra],timestamp:time,stopReason:'stop',api:'openai-completions',provider:'openai',model:'offline',usage:{input:100,output:10,cacheRead:0,cacheWrite:0,totalTokens:110,cost:{input:.009,output:.001,cacheRead:0,cacheWrite:0,total:.01}}});
const user=(text,time)=>({role:'user',content:text,timestamp:time});
function totals(manager){const total={input:0,output:0,cost:0};for(const entry of manager.getEntries()){const usage=entry.type==='message'?entry.message.usage:entry.usage;if(usage){total.input+=usage.input;total.output+=usage.output;total.cost+=usage.cost.total;}}return total;}
function plan(root,bot,manager){const ctx=manager.buildSessionContext(),file=manager.getSessionFile(),stat=statSync(file);return {root,botId:bot.id,file,leafId:manager.getLeafId(),header:manager.getHeader(),compactionId:manager.getBranch().filter(e=>e.type==='compaction').at(-1).id,keepIds:manager.buildContextEntries().map(e=>e.id),contextHash:contextDigest(ctx),contextModel:ctx.model,thinkingLevel:ctx.thinkingLevel,sourceSize:stat.size,sourceMtime:stat.mtimeMs,prior:bot.transcript,totals:{input:totals(manager).input+(bot.archivedUsage?.input??0),output:totals(manager).output+(bot.archivedUsage?.output??0),cost:totals(manager).cost+(bot.archivedUsage?.cost??0)},hiddenTurnTimes:[],legacy:[]};}
function commit(root,bot,stage){bot.sessionFile=stage.file;bot.transcript=stage.transcript;bot.archivedUsage=stage.archivedUsage;recoverArchive(root,bot);}
function messages(index,bot,direction='latest',window){const page=index.read({file:bot.sessionFile,archive:bot.transcript,revision:'fixture',direction,firstId:window?.firstId,lastId:window?.lastId});return {page,messages:page.slices.flatMap(s=>s.messages??transcriptEntryMessages(s.entries,[],[],undefined,s.turn).map(m=>s.readOnly?{...m,readOnly:true}:m))};}
async function fixture(work){const root=mkdtempSync(path.join(os.tmpdir(),'compaction-archive-')),bot={id:randomUUID(),sessionFile:null};const dir=path.join(root,'sessions',bot.id);mkdirSync(dir,{recursive:true});const manager=SessionManager.create(root,dir);try{await work({root,bot,manager,dir});}finally{rmSync(root,{recursive:true,force:true});}}
function seed(manager,count=2){let last;for(let i=0;i<count;i++){last=manager.appendMessage(user(`Request ${i}`,i*4+1));manager.appendMessage(assistant(`Reply ${i}`,i*4+2));manager.appendMessage({role:'toolResult',content:[{type:'text',text:'HIDDEN-LARGE-TOOL-OUTPUT '.repeat(20000)}],toolCallId:`tool-${i}`,toolName:'web_search',isError:false,timestamp:i*4+3});}return last;}

test('successful compaction archives only display data and seeds the exact SDK context; raw source is deleted only after commit',()=>fixture(async({root,bot,manager})=>{
  seed(manager);const recent=manager.appendMessage(user('Retained request',20));manager.appendMessage(assistant('Retained answer',21,[{type:'thinking',thinking:'KEPT reasoning'}]));manager.appendCompaction('PRIVATE SUMMARY',recent,1000);
  bot.sessionFile=manager.getSessionFile();const source=bot.sessionFile,original=readFileSync(source),ctx=manager.buildSessionContext(),before=transcriptMessages({sessionManager:manager}).filter(m=>m.role!=='tool');
  const stage=await stageArchive(plan(root,bot,manager));assert.equal(existsSync(source),true);assert.deepEqual(readFileSync(source),original);assert.deepEqual(SessionManager.open(stage.file).buildSessionContext(),ctx);assert.equal(SessionManager.open(stage.file).getSessionId(),manager.getSessionId());
  assert.ok(statSync(stage.file).size<original.length/20);assert.ok(!readFileSync(stage.transcript.file,'utf8').includes('HIDDEN-LARGE-TOOL-OUTPUT'));assert.ok(!readFileSync(stage.transcript.file,'utf8').includes('PRIVATE SUMMARY'));assert.ok(!readFileSync(stage.transcript.file,'utf8').includes('KEPT reasoning'));
  commit(root,bot,stage);assert.equal(existsSync(source),false);assert.equal(existsSync(path.join(path.dirname(source),ARCHIVE_JOURNAL)),false);
  const after=messages(new HistoryIndex(),bot).messages;assert.deepEqual(after,before);assert.ok(after.filter(m=>m.role==='user').every(m=>m.readOnly));assert.ok(bot.archivedUsage.cost>0);
}));

test('long completed answers survive physical compaction and cold history paging without losing their tail',()=>fixture(async({root,bot,manager})=>{
  const text='x'.repeat(49999)+'🙂\n```ts\n'+('const answer = "汉🙂";\n'.repeat(4000))+'```\n[Citation](https://example.invalid)\nEND_SENTINEL';
  manager.appendMessage(user('Keep the full report',1));const answerId=manager.appendMessage(assistant(text,2)),kept=manager.appendMessage(user('Recent',3));manager.appendMessage(assistant('Recent reply',4));manager.appendCompaction('Summary',kept,1000);bot.sessionFile=manager.getSessionFile();
  commit(root,bot,await stageArchive(plan(root,bot,manager)));
  assert.equal([...archivedRecords(bot.transcript,bot.id)].flatMap(record=>record.messages).find(message=>message.id===answerId).text,text);
  assert.equal(messages(new HistoryIndex(),bot).messages.find(message=>message.id===answerId).text,text);
}));

test('retained pre-marker queries are archived once but remain intact in model context; later messages are editable',()=>fixture(async({root,bot,manager})=>{
  seed(manager);const kept=manager.appendMessage(user('Keep the exact attachment\n<user_attachment name="notes.txt">BODY NEEDED BY MODEL</user_attachment>',20));manager.appendMessage(assistant('Kept answer',21));manager.appendCompaction('Summary',kept,1000);bot.sessionFile=manager.getSessionFile();
  const stage=await stageArchive(plan(root,bot,manager));commit(root,bot,stage);const active=SessionManager.open(bot.sessionFile);assert.ok(JSON.stringify(active.buildSessionContext()).includes('BODY NEEDED BY MODEL'));
  const fresh=active.appendMessage(user('After compaction',30));active.appendMessage(assistant('New response',31));const view=messages(new HistoryIndex(),bot).messages;assert.equal(view.filter(m=>m.id===kept).length,1);assert.equal(view.find(m=>m.id===kept).readOnly,true);assert.equal(view.find(m=>m.id===fresh).readOnly,undefined);assert.ok(!view.find(m=>m.id===kept).text.includes('BODY NEEDED BY MODEL'));
}));

test('multiple compactions append exactly once, preserve cumulative usage and prune inactive branches',()=>fixture(async({root,bot,manager})=>{
  const first=seed(manager);const oldLeaf=manager.getLeafId();manager.branch(first);manager.appendMessage(assistant('Abandoned reply',80));manager.branch(oldLeaf);manager.appendCompaction('First summary',first,1000);bot.sessionFile=manager.getSessionFile();
  const stage=await stageArchive(plan(root,bot,manager));commit(root,bot,stage);const active=SessionManager.open(bot.sessionFile),u=active.appendMessage(user('Second round',100));active.appendMessage(assistant('Second response',101));active.appendCompaction('Second summary',u,2000);
  const expected=plan(root,bot,active).totals,second=await stageArchive(plan(root,bot,active));commit(root,bot,second);const records=[...archivedRecords(bot.transcript,bot.id)];assert.equal(new Set(records.map(r=>r.id)).size,records.length);assert.ok(!JSON.stringify(records).includes('Abandoned reply'));assert.equal(records.flatMap(r=>r.messages).filter(m=>m.text==='Retained answer').length,0);
  const local=totals(SessionManager.open(bot.sessionFile));for(const key of ['input','output','cost'])assert.ok(Math.abs(local[key]+bot.archivedUsage[key]-expected[key])<1e-10);assert.equal(messages(new HistoryIndex(),bot).messages.filter(m=>m.text==='Second round').length,1);
}));

test('crash before profile commit rolls back archive append and staged file; crash after commit finishes raw-source retirement',()=>fixture(async({root,bot,manager})=>{
  const kept=seed(manager);manager.appendCompaction('Summary',kept,1000);bot.sessionFile=manager.getSessionFile();const original=readFileSync(bot.sessionFile);const abandoned=await stageArchive(plan(root,bot,manager));recoverArchive(root,bot);assert.equal(existsSync(abandoned.file),false);assert.equal(existsSync(abandoned.transcript.file),false);assert.deepEqual(readFileSync(bot.sessionFile),original);
  const stage=await stageArchive(plan(root,bot,manager));const source=bot.sessionFile;bot.sessionFile=stage.file;bot.transcript=stage.transcript;bot.archivedUsage=stage.archivedUsage;recoverArchive(root,bot);assert.equal(existsSync(source),false);assert.ok(messages(new HistoryIndex(),bot).messages.length>0);
}));

test('failed validation never prunes the original and a second uncommitted append is not visible',()=>fixture(async({root,bot,manager})=>{
  const kept=seed(manager);manager.appendCompaction('Summary',kept,1000);bot.sessionFile=manager.getSessionFile();const original=readFileSync(bot.sessionFile);const bad=plan(root,bot,manager);bad.contextHash='invalid';await assert.rejects(stageArchive(bad),/change the model context/);recoverArchive(root,bot);assert.deepEqual(readFileSync(bot.sessionFile),original);
  commit(root,bot,await stageArchive(plan(root,bot,manager)));const index=new HistoryIndex(),before=messages(index,bot).messages;appendFileSync(bot.transcript.file,'{"type":"transcript","id":"uncommitted","messages":[]}\n');assert.deepEqual(messages(index,bot).messages,before);assert.equal([...archivedRecords(bot.transcript,bot.id)].some(r=>r.id==='uncommitted'),false);
}));

test('bounded older/newer pages cross the archive/live boundary without waking Pi or losing IDs',()=>fixture(async({root,bot,manager})=>{
  let recent;for(let i=0;i<180;i++){recent=manager.appendMessage(user(`Query ${i}`,i*2+1));manager.appendMessage(assistant(`Response ${i}`,i*2+2));}manager.appendCompaction('Summary',recent,1000);bot.sessionFile=manager.getSessionFile();commit(root,bot,await stageArchive(plan(root,bot,manager)));
  const active=SessionManager.open(bot.sessionFile);for(let i=180;i<220;i++){active.appendMessage(user(`Query ${i}`,i*2+1));active.appendMessage(assistant(`Response ${i}`,i*2+2));}
  const index=new HistoryIndex(),seen=new Set();let current=messages(index,bot);assert.equal(current.messages.at(-1).text,'Response 219');while(true){for(const m of current.messages)seen.add(m.id);assert.ok(current.messages.length<=96);if(!current.page.window.hasOlder)break;current=messages(index,bot,'older',current.page.window);}assert.equal(seen.size,441);assert.equal(current.messages[0].text,'Query 0');assert.equal(current.page.window.hasNewer,true);
  current=messages(index,bot,'newer',current.page.window);assert.equal(current.page.window.hasOlder,true);
}));

test('split peer turns retain attribution and shared artifacts after the requesting entry is archived',()=>fixture(async({root,bot,manager})=>{
  seed(manager);manager.appendCustomMessageEntry(PEER_REQUEST,'SECRET PEER ENVELOPE',false,{exchangeId:'peer-1'});const kept=manager.appendMessage(assistant('DUPLICATE PEER ANSWER',20));manager.appendCompaction('Peer summary',kept,1000);manager.appendMessage(assistant('ANOTHER DUPLICATE PEER ANSWER',21));manager.appendCustomEntry(PEER_OUTGOING,{exchangeId:'peer-2'});bot.sessionFile=manager.getSessionFile();
  const before=transcriptMessages({sessionManager:manager}).filter(m=>m.role!=='tool');commit(root,bot,await stageArchive(plan(root,bot,manager)));const after=messages(new HistoryIndex(),bot).messages;assert.deepEqual(after,before);assert.ok(!JSON.stringify(after).includes('DUPLICATE PEER'));assert.deepEqual(after.filter(m=>m.role==='collaboration').map(m=>m.collaborationId),['peer-1','peer-2']);
}));

test('archive externalizes inline images and retains cancelled/answered Q&A without hidden tool metadata',()=>fixture(async({root,bot,manager})=>{
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6fWQAAAAASUVORK5CYII=';
  manager.appendMessage({role:'user',content:[{type:'text',text:'Look at this image'},{type:'image',data:png,mimeType:'image/png'}],timestamp:1});manager.appendMessage(assistant('Image reviewed',2));
  const question={id:'one',label:'Choice',prompt:'Pick one',options:[{value:'a',label:'First'},{value:'b',label:'Second'}]};
  for(const status of ['answered','cancelled'])manager.appendMessage({role:'toolResult',toolName:'qna',toolCallId:status,isError:false,timestamp:3,content:[{type:'text',text:'HIDDEN TOOL RESPONSE'}],details:{qna:{id:status,botId:bot.id,createdAt:3,status,questions:[question],...(status==='answered'?{answers:[{questionId:'one',values:['a']}]}:{}),hiddenPayload:'NEVER ARCHIVE THIS'}}});
  const kept=manager.appendMessage(user('Recent',4));manager.appendMessage(assistant('Recent answer',5));manager.appendCompaction('Summary',kept,1000);bot.sessionFile=manager.getSessionFile();commit(root,bot,await stageArchive(plan(root,bot,manager)));
  const text=readFileSync(bot.transcript.file,'utf8'),view=messages(new HistoryIndex(),bot).messages;assert.ok(!text.includes(png));assert.ok(!text.includes('HIDDEN TOOL RESPONSE'));assert.ok(!text.includes('NEVER ARCHIVE THIS'));assert.deepEqual(view.filter(m=>m.role==='qna').map(m=>m.qna.status),['answered','cancelled']);
  const image=view.find(m=>m.images?.length).images[0];assert.deepEqual(readFileSync(path.join(root,'chat-images',`${image.id}.original`)),Buffer.from(png,'base64'));assert.equal(JSON.parse(readFileSync(path.join(root,'chat-images',`${image.id}.json`),'utf8')).persisted,true);
}));

test('an image storage failure aborts pruning rather than silently losing a visible image',()=>fixture(async({root,bot,manager})=>{
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6fWQAAAAASUVORK5CYII=';
  manager.appendMessage({role:'user',content:[{type:'text',text:'Keep this image'},{type:'image',data:png,mimeType:'image/png'}],timestamp:1});manager.appendMessage(assistant('Reviewed',2));const kept=manager.appendMessage(user('Recent',3));manager.appendMessage(assistant('Recent answer',4));manager.appendCompaction('Summary',kept,1000);bot.sessionFile=manager.getSessionFile();
  const original=readFileSync(bot.sessionFile);writeFileSync(path.join(root,'chat-images'),'not a directory');await assert.rejects(stageArchive(plan(root,bot,manager)));recoverArchive(root,bot);assert.deepEqual(readFileSync(bot.sessionFile),original);assert.equal(bot.transcript,undefined);
}));
