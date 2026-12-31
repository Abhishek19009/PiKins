import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, readdirSync, symlinkSync } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { ChatFiles, textFile, validateFileBytes } from '../dist/main/media/chat-files.js';
import { Attachments, withoutAttachmentFile } from '../dist/main/media/attachments.js';
import { Documents } from '../dist/main/documents/documents.js';
import { PythonRuntime } from '../dist/main/runtime/python-runtime.js';
import { Skills } from '../dist/main/skills/skills.js';
import { Store, createBot, closeStores, profileText, writeProfile, settleProfiles, blockWrites, unblockWrites } from './profile-fixture.mjs';
import { Approvals } from '../dist/main/security/approvals.js';
import { attachmentFiles, fileAttachment, validChatFile } from '../dist/shared/media/chat-files.js';
import { canRememberAction } from '../dist/shared/security/permissions.js';
import { restoreQuery, prepareQueryEdit } from '../dist/main/chat/chat-session.js';
import { transcriptMessages, toMessages } from '../dist/main/chat/messages.js';
import { conversationEntries } from '../dist/renderer/chat/conversation.js';
import { collectBackup, prepareBackupContent, backupRelative } from '../dist/main/backup/backup-content.js';
const pdf = Buffer.from('%PDF-1.7\nFixture original\n');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
async function fixture(fn) { const root=mkdtempSync(path.join(os.tmpdir(),'pikins-documents-'));try{await fn(root);}finally{await closeStores(root);rmSync(root,{recursive:true,force:true});} }
const media = {put:async()=>{throw new Error('Unexpected image');},trackDraft:()=>{},releaseDraft:()=>{},retain:()=>{}};
const assistant = (text,time=2,stopReason='stop') => ({role:'assistant',content:[{type:'text',text}],timestamp:time,stopReason,api:'openai-completions',provider:'openai',model:'fixture',usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}});

 test('all text-based extensions and extensionless files are validated by content, including BOM UTF-16',()=>{
  for(const name of ['notes.md','notes.markdown','plain.txt','book.rst','data.tsv','report.log','unknown.custom','Dockerfile','.env','source.rs'])assert.equal(validateFileBytes(name,Buffer.from('Readable text\n')), 'text');
  assert.equal(textFile(Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from('Hello world','utf16le')])), 'Hello world');
  assert.throws(()=>textFile(Buffer.from([0xff,0x80])),/encoding/);assert.throws(()=>textFile(Buffer.from('binary\0payload')),/binary/);
  assert.throws(()=>validateFileBytes('fake.pdf',Buffer.from('not a PDF')),/valid PDF/);assert.throws(()=>validateFileBytes('fake.docx',Buffer.from('text')),/valid DOCX/);
  assert.throws(()=>validateFileBytes('large.txt',Buffer.alloc(1_000_001,65)),/1 MB/);
 });
 test('reference-first attachments retain originals without inserting their text and reject invalid IPC atomically',()=>fixture(async root=>{
  const files=new ChatFiles(root),reader=new Attachments(files,media),bot=randomUUID();
  const attached=await reader.data(bot,[{name:'notes.markdown',data:Buffer.from('PRIVATE_CONTENT_DO_NOT_INLINE').toString('base64')},{name:'paper.PDF',data:pdf.toString('base64')}]);
  assert.deepEqual(attached.names,['notes.markdown','paper.PDF']);assert.equal(attached.files.length,2);assert.ok(!attached.text.includes('PRIVATE_CONTENT_DO_NOT_INLINE'));
  assert.deepEqual(attachmentFiles(attached.text),attached.files);assert.deepEqual(files.read(bot,attached.files[1]),pdf);
  for(const invalid of [[{name:'x',data:'!!'}],[{name:'x',data:'a==='}],[{name:'x',data:'YQ'}],Array.from({length:17},()=>({name:'x',data:'YQ=='}))])await assert.rejects(reader.data(bot,invalid));
  const before=readdirSync(path.join(files.root,bot));await assert.rejects(reader.data(bot,[{name:'temporary.txt',data:'YQ=='},{name:'binary.exe',data:Buffer.from([0,1]).toString('base64')}]));assert.deepEqual(readdirSync(path.join(files.root,bot)),before);
  const native=path.join(root,'selection.rst');writeFileSync(native,'Native text');assert.equal((await reader.paths(bot,[native])).files[0].kind,'text');await assert.rejects(reader.paths(bot,[root]),/regular/);
 }));
 test('per-file draft removal preserves other files, images and legacy text without mutating the original draft',()=>fixture(root=>{
  const files=new ChatFiles(root),bot=randomUUID(),first=files.put(bot,'first.txt',Buffer.from('First')),second=files.put(bot,'second.md',Buffer.from('Second'));
  const legacy='<user_attachment name="legacy.txt">\nLegacy content\n</user_attachment>',images=[{type:'image',data:'image-data',mimeType:'image/png'}];
  const original={text:[legacy,fileAttachment(first),fileAttachment(second)].join('\n\n'),names:['legacy.txt',first.name,second.name,'photo.png'],files:[first,second],images};
  const next=withoutAttachmentFile(original,first.id);assert.deepEqual(next.files,[second]);assert.deepEqual(next.names,['legacy.txt',second.name,'photo.png']);assert.equal(next.images,images);assert.ok(next.text.includes(legacy));assert.deepEqual(attachmentFiles(next.text),[second]);assert.equal(original.files.length,2);assert.equal(original.names.length,4);
  files.track(bot,original.files);files.track(bot,next.files);files.release(bot,original.files);assert.equal(existsSync(files.file(bot,first.id)),false);assert.equal(files.read(bot,second).toString(),'Second');
  assert.throws(()=>withoutAttachmentFile(next,first.id),/no longer/);assert.throws(()=>withoutAttachmentFile(next,randomUUID()),/no longer/);
 }));
 test('draft removal uses file IDs rather than duplicate names and returns an empty last-file draft',()=>fixture(root=>{
  const files=new ChatFiles(root),bot=randomUUID(),first=files.put(bot,'same.txt',Buffer.from('One')),second=files.put(bot,'same.txt',Buffer.from('Two'));
  const original={text:[fileAttachment(first),fileAttachment(second)].join('\n\n'),names:[first.name,second.name],files:[first,second],images:[]};
  const next=withoutAttachmentFile(original,second.id);assert.deepEqual(next.files,[first]);assert.deepEqual(next.names,['same.txt']);assert.deepEqual(attachmentFiles(next.text),[first]);
  assert.deepEqual(withoutAttachmentFile(next,first.id),{text:'',names:[],files:[],images:[]});
 }));
 test('files are bot-scoped, immutable, checksummed and available only through current-chat references',()=>fixture(root=>{
  const files=new ChatFiles(root),bot=randomUUID(),other=randomUUID(),ref=files.put(bot,'../unsafe"name.md',Buffer.from('Original'));
  assert.equal(ref.name,'unsafe_name.md');assert.ok(validChatFile(ref));assert.throws(()=>files.get(bot,ref.id,[]),/current chat/);assert.throws(()=>files.get(other,ref.id,[ref]));
  assert.throws(()=>files.file(bot,'../../escape'));assert.throws(()=>files.put('builtin-docfoo','a.txt',Buffer.from('text')),/ordinary/);
  const view=files.viewPath(bot,ref);writeFileSync(view,'Modified view');assert.equal(files.read(bot,ref).toString(),'Original');
  writeFileSync(files.file(bot,ref.id),'Modified');assert.throws(()=>files.read(bot,ref),/changed|checksum/);
  assert.ok(!validChatFile({...ref,kind:'pdf'}));assert.ok(!validChatFile({...ref,name:'bad\nname'}));
 }));
 test('draft discard/startup cleanup removes unsent files while retained originals survive restart and clear sweeps them',()=>fixture(root=>{
  const files=new ChatFiles(root),bot=randomUUID(),draft=files.put(bot,'draft.md',Buffer.from('draft')),sent=files.put(bot,'sent.md',Buffer.from('sent'));
  files.track(bot,[draft]);files.track(bot,[draft]);files.release(bot,[draft]);assert.equal(files.read(bot,draft).toString(),'draft');files.release(bot,[draft]);assert.equal(existsSync(files.file(bot,draft.id)),false);
  files.retain(bot,[sent]);const abandoned=files.put(bot,'abandoned.txt',Buffer.from('abandoned'));const reopened=new ChatFiles(root);assert.equal(reopened.read(bot,sent).toString(),'sent');assert.equal(existsSync(files.file(bot,abandoned.id)),false);reopened.sweep(bot,[]);assert.equal(existsSync(files.file(bot,sent.id)),false);
 }));
 test('file references round-trip through message projection, edit and undo drafts without leaking original data',()=>fixture(root=>{
  const bot=randomUUID(),files=new ChatFiles(root),ref=files.put(bot,'a.md',Buffer.from('PRIVATE_CONTENT'),true),text='Inspect this\n\n'+fileAttachment(ref),user={role:'user',content:text,timestamp:1};
  const projected=toMessages([user,assistant('Answer')]);assert.deepEqual(projected[0].files,[ref]);assert.ok(!projected[0].text.includes('sha256'));assert.ok(!projected[0].text.includes('PRIVATE_CONTENT'));
  const restored=restoreQuery(user);assert.equal(restored.text,'Inspect this');assert.deepEqual(restored.attachment.files,[ref]);
  const session=SessionManager.create(root,path.join(root,'sessions',bot)),id=session.appendMessage(user);session.appendMessage(assistant('Answer'));const edited=prepareQueryEdit({sessionManager:session},id,'New query');assert.ok(edited.text.startsWith('New query'));assert.deepEqual(attachmentFiles(edited.text),[ref]);
  const output={role:'toolResult',toolName:'document_execute',toolCallId:'output',content:[{type:'text',text:'Created'}],details:{chatFiles:[ref]},isError:false,timestamp:3};
  const results=toMessages([user,output,assistant('Done',4)]);assert.equal(results.find(m=>m.role==='files').files[0].id,ref.id);assert.ok(conversationEntries(bot,results).some(entry=>entry.kind==='files'));
  assert.equal(toMessages([user,{...output,toolName:'untrusted_tool'},assistant('Done')]).some(m=>m.role==='files'),false);
  assert.equal(toMessages([user,output,assistant('Failed',4,'error')]).length,0);
 }));
 test('retired managed document skills are removed, preserving user collisions and editable copies',()=>fixture(async root=>{
  const store=new Store(root),skills=new Skills(store,root),user=await skills.save('---\nname: pdf\ndescription: User PDF instructions.\n---\nUser-owned body.');
  await skills.syncPlugin('documents',['pdf','docx','pptx','xlsx'].map(name=>({markdown:`---\nname: ${name}\ndescription: Legacy document guide.\n---\nLegacy instructions.`,files:{'references/PYTHON-WORKFLOW.md':'Legacy workflow'}})));
  const bundled=skills.list().filter(s=>s.plugin==='documents');assert.ok(bundled.some(s=>s.name==='pdf-pikins'));
  const docx=bundled.find(s=>s.name==='docx');await skills.install(docx.id,true);const copy=await skills.copy(docx.id);
  const reloaded=new Skills(new Store(root),root);await reloaded.initializeCatalogue();
  assert.deepEqual(reloaded.list().map(s=>s.id),[user.id,copy.id]);assert.equal(reloaded.resources().skills.length,0);
  for(const record of bundled)assert.equal(existsSync(path.join(skills.root,record.id)),false);
  assert.match(reloaded.document(user.id).body,/User-owned/);assert.match(reloaded.document(copy.id).body,/Legacy/);
  assert.equal(readFileSync(path.join(skills.root,copy.id,'references/PYTHON-WORKFLOW.md'),'utf8'),'Legacy workflow');
  await reloaded.initializeCatalogue();assert.equal(reloaded.list().length,2);
 }));
 test('document Python grants are explicit, separate from broad consent, bot-scoped, revocable and never persisted',()=>fixture(async root=>{
  const store=new Store(root),gate=new Approvals(store),bot=store.data.bots.find(b=>b.role==='chief').id,peer=createBot('Peer').id;store.data.bots.push({...createBot('Peer'),id:peer});
  const first=gate.request(bot,'write_file','Write');await store.flush();await gate.respond(store.data.approvals.at(-1).id,'allow-all');assert.equal(await first,true);assert.equal(canRememberAction('document_execute'),false);
  const run=gate.request(bot,'document_execute','Run',undefined,undefined,undefined,'print("FULL_CODE")');await store.flush();const item=store.data.approvals.at(-1);assert.equal(item.status,'pending');assert.equal(item.args,'print("FULL_CODE")');await assert.rejects(async ()=>await gate.respond(item.id,'allow-similar'),/individual/);await gate.respond(item.id,'allow-document-session');assert.equal(await run,true);
  assert.equal(await gate.request(bot,'document_execute','Next'),true);assert.ok(gate.permissionsFor(bot).tools.includes('document_execute'));
  for(const [id,tool] of [[peer,'document_execute'],[bot,'document_install_packages'],[bot,'marimo_execute']]){const pending=gate.request(id,tool,'Independent');await store.flush();const record=store.data.approvals.at(-1);assert.equal(record.status,'pending');if(tool!=='document_execute')await assert.rejects(async ()=>await gate.respond(record.id,'allow-document-session'),/only/);await gate.respond(record.id,'deny');assert.equal(await pending,false);}
  gate.revoke(bot,'document_execute');const revoked=gate.request(bot,'document_execute','Again');await store.flush();await gate.respond(store.data.approvals.at(-1).id,'deny');assert.equal(await revoked,false);await gate.shutdown();assert.deepEqual(new Approvals(store).permissionsFor(bot),{all:false,tools:[]});
 }));
 test('document grant rollback and cancellation cannot silently authorize Python',()=>fixture(async root=>{
  const store=new Store(root),gate=new Approvals(store),bot=store.data.activeBotId,controller=new AbortController();const cancelled=gate.request(bot,'document_execute','Cancelled',controller.signal);controller.abort();assert.equal(await cancelled,false);assert.equal(gate.permissionsFor(bot).tools.length,0);
  const pending=gate.request(bot,'document_execute','Audit');await store.flush();const id=store.data.approvals.at(-1).id,save=store.writer.commit;store.writer.commit=()=>{throw new Error('disk full');};await assert.rejects(async ()=>await gate.respond(id,'allow-document-session'),/disk full/);assert.equal(gate.permissionsFor(bot).tools.length,0);store.writer.commit=save;await gate.respond(id,'deny');await pending;await gate.shutdown();
 }));
 test('document extraction uses the injected universal runtime and bounded report files, leaving no job data',()=>fixture(async root=>{
  const files=new ChatFiles(root),bot=randomUUID(),ref=files.put(bot,'input.pdf',pdf,true),python=new PythonRuntime(root),service=new Documents(python,files,media,root);let args;
  python.run=async(value)=>{args=value;writeFileSync(value[5],JSON.stringify({text:'[Page 1]\nFixture',totalCharacters:16,nextOffset:null,warnings:[]}));return {code:0,output:''};};
  assert.equal(service.python,python);assert.equal((await service.extract(bot,ref)).text,'[Page 1]\nFixture');assert.equal(args[2],'read');assert.match(args[1],/documents\.py$/);assert.deepEqual(readdirSync(service.scratch),[]);await assert.rejects(service.extract(bot,ref,-1),/offset/);
  python.run=async()=>({code:1,output:'bad document'});await assert.rejects(service.extract(bot,ref),/bad document/);assert.deepEqual(readdirSync(service.scratch),[]);await service.shutdown();
 }));
 test('Python execution publishes only declared validated outputs, preserves originals and exports only approved workspace paths',()=>fixture(async root=>{
  const store=new Store(root),bot=store.bot(store.data.activeBotId),files=new ChatFiles(root),input=files.put(bot.id,'source.txt',Buffer.from('Original'),true),python=new PythonRuntime(root),service=new Documents(python,files,media,root);
  mkdirSync(path.dirname(python.executable),{recursive:true});writeFileSync(python.executable,'fixture');python.hasDocuments=async()=>true;
  let code='',runs=0;python.run=async(args)=>{runs++;code=readFileSync(args[1],'utf8');const outputDir=JSON.parse(/^OUTPUT_DIR = Path\((.+)\)$/m.exec(code)[1]);writeFileSync(path.join(outputDir,'result.pdf'),pdf);writeFileSync(path.join(outputDir,'not-declared.txt'),'not published');return {code:0,output:'Executed'};};
  const gate={request:async(_bot,tool,_desc,_signal,_book,_epoch,args)=>{if(tool==='document_execute')assert.equal(args,'print("Code shown")');return true;}};
  let available=[input];const tools=service.tools(bot,gate,()=>available),execute=tools.find(t=>t.name==='document_execute');const result=await execute.execute('e',{code:'print("Code shown")',inputs:[input.id],outputs:['result.pdf']});assert.equal(result.isError,undefined);assert.equal(result.details.chatFiles.length,1);const output=result.details.chatFiles[0];available.push(output);
  assert.equal(files.read(bot.id,input).toString(),'Original');assert.deepEqual(files.read(bot.id,output),pdf);assert.match(code,/INPUTS/);assert.ok(!code.includes('pip install'));assert.equal(runs,1);assert.deepEqual(readdirSync(service.scratch),[]);
  const invalid=await execute.execute('bad',{code:'print("Code shown")',outputs:['../escape.pdf']});assert.equal(invalid.isError,true);assert.equal(runs,1);
  const exportTool=tools.find(t=>t.name==='export_chat_file');assert.equal((await exportTool.execute('none',{id:output.id,path:'copy.pdf'})).isError,true);bot.workspace=path.join(root,'workspace');mkdirSync(bot.workspace);assert.equal((await exportTool.execute('outside',{id:output.id,path:'../escape.pdf'})).isError,true);assert.equal((await exportTool.execute('save',{id:output.id,path:'copy.pdf'})).isError,undefined);assert.deepEqual(readFileSync(path.join(bot.workspace,'copy.pdf')),pdf);
  await service.shutdown();
 }));
 test('document setup is consented once, coalesced, independent of Marimo and retryable after refusal',()=>fixture(async root=>{
  const python=new PythonRuntime(root),service=new Documents(python,new ChatFiles(root),media,root);let installs=0,asks=0;python.hasDocuments=async()=>false;python.installDocuments=async()=>{installs++;await new Promise(r=>setTimeout(r,15));mkdirSync(path.dirname(python.executable),{recursive:true});writeFileSync(python.executable,'fixture');};
  await assert.rejects(service.ensureReady(async()=>false),/declined/);await Promise.all([service.ensureReady(async()=>{asks++;return true;}),service.ensureReady(async()=>{asks++;return true;})]);assert.equal(asks,1);assert.equal(installs,1);await service.ensureReady(async()=>{throw new Error('Should not ask');});assert.equal(installs,1);await service.shutdown();
 }));
 test('backups include only current-chat originals/outputs and restore portable bot-scoped references',()=>fixture(async root=>{
  const store=new Store(root),bot=store.bot(store.data.activeBotId),files=new ChatFiles(root),ref=files.put(bot.id,'attached.md',Buffer.from('Current original'),true),output=files.put(bot.id,'output.pdf',pdf,true),orphan=files.put(bot.id,'orphan.txt',Buffer.from('MUST_NOT_BACK_UP'),true);
  const session=SessionManager.create(root,path.join(root,'sessions',bot.id));session.appendMessage({role:'user',content:'Read this\n\n'+fileAttachment(ref),timestamp:1});session.appendMessage({role:'toolResult',toolName:'document_execute',toolCallId:'out',content:[{type:'text',text:'Created'}],details:{chatFiles:[output]},isError:false,timestamp:2});session.appendMessage(assistant('Done',3));bot.sessionFile=session.getSessionFile();await store.save();
  const stage=path.join(root,'backup'),manifest=collectBackup(root,stage);assert.equal(manifest.files.filter(f=>f.path.startsWith('chat-files/')).length,4);assert.ok(!manifest.files.some(f=>f.path.includes(orphan.id)));const destination=path.join(root,'destination');prepareBackupContent(stage,destination);
  const restored=new ChatFiles(stage);assert.equal(restored.read(bot.id,ref).toString(),'Current original');assert.deepEqual(restored.read(bot.id,output),pdf);const manager=SessionManager.open(path.join(stage,'sessions',bot.id,'current.jsonl'));assert.equal(transcriptMessages({sessionManager:manager}).flatMap(m=>m.files??[]).length,2);
  assert.throws(()=>backupRelative(`chat-files/builtin-docfoo/${ref.id}.original`));assert.throws(()=>backupRelative(`chat-files/${bot.id}/../secret`));assert.equal(backupRelative(`chat-files/${bot.id}/${ref.id}.original`),`chat-files/${bot.id}/${ref.id}.original`);
  const corrupt=path.join(root,'corrupt');collectBackup(root,corrupt);writeFileSync(path.join(corrupt,'chat-files',bot.id,`${ref.id}.original`),'Changed');assert.throws(()=>prepareBackupContent(corrupt,destination),/checksum/);
 }));
