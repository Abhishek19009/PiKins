import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync, existsSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Marimo, emptyNotebook, packageSpecifications, notebookSource } from '../dist/main/integrations/marimo/marimo.js';
import { Store, createBot, closeStores, profileText, writeProfile, settleProfiles, blockWrites, unblockWrites } from './profile-fixture.mjs';
import { Skills } from '../dist/main/skills/skills.js';
import { Approvals } from '../dist/main/security/approvals.js';
import { marimoSkills } from '../dist/main/integrations/marimo/marimo-skills.js';
import { notebookLink, notebookIdFromLink, NOTEBOOK_MAX_BYTES, marimoMatches } from '../dist/shared/integrations/marimo/marimo.js';
import { canRememberAction } from '../dist/shared/security/permissions.js';
import { collectBackup, prepareBackupContent } from '../dist/main/backup/backup-content.js';
import { PythonRuntime, pythonAssetPath, pythonEnvironment, startPythonProcess } from '../dist/main/runtime/python-runtime.js';
import { MarimoRuntime, NotebookValidationError, notebookValidation, parseLintResult, parseExecutionEvents } from '../dist/main/integrations/marimo/marimo-runtime.js';
import { taskEnvironment } from '../dist/main/workspace/workspace.js';
const delay = ms => new Promise(resolve => setTimeout(resolve,ms));
async function fixture(fn) {
 const root=mkdtempSync(path.join(os.tmpdir(),'pikins-marimo-unit-')),store=new Store(root),skills=new Skills(store,root),approvals=new Approvals(store),service=new Marimo(store,skills,approvals,root,()=>{});
 service.python.installMarimo=async()=>{};service.python.hasMarimo=async()=>true;service.runtime.check=async()=> notebookValidation();
 try { await service.install(); await fn({root,store,skills,approvals,service,bot:store.data.bots[0]}); } finally { await service.shutdown(); await approvals.shutdown(); await closeStores(root);rmSync(root,{recursive:true,force:true}); }
}
test('durable links allow exact registered notebook IDs, never local URLs, tokens or arbitrary paths',()=>{
 const id='12345678-1234-1234-1234-123456789abc',link=notebookLink(id);assert.equal(notebookIdFromLink(link),id);
 for(const value of [link+'?token=secret',link+'#x',link+'/extra',link.replace('notebook/','user@notebook/'),link.replace(id,'../pikins.json'),'file:///notebook.py','http://localhost:2718','javascript:alert(1)'])assert.equal(notebookIdFromLink(value),null);
 assert.throws(()=>notebookLink('../../secret'));
});
test('Marimo shares the catalogue query/category filters without requiring Composio',()=>{
 assert.equal(marimoMatches('marimo'),true);assert.equal(marimoMatches('python','developer tools'),true);assert.equal(marimoMatches('jupyter'),true);assert.equal(marimoMatches('gmail'),false);assert.equal(marimoMatches('marimo','email'),false);
});
test('installation skips costly bytecode compilation and verifies metadata without importing notebook/runtime code',async()=>{
 const root=mkdtempSync(path.join(os.tmpdir(),'pikins-python-install-'));try{
  const python=new PythonRuntime(root);mkdirSync(path.dirname(python.executable),{recursive:true});writeFileSync(python.executable,'fixture');let args;
  python.run=async value=>{args=value;return {code:0,output:'0.25.1\n'};};assert.equal(await python.hasMarimo(),true);assert.match(args.join(' '),/importlib.metadata/);assert.doesNotMatch(args.join(' '),/import marimo/);
  python.hasMarimo=async()=>true;await python.installMarimo(new AbortController().signal,()=>{});assert.ok(args.includes('--no-compile'));assert.ok(args.includes('marimo[recommended]==0.25.1'));assert.equal(readFileSync(path.join(root,'python','constraints.txt'),'utf8'),'marimo==0.25.1\n');
 }finally{await closeStores(root);rmSync(root,{recursive:true,force:true});}
});
test('source and explicit package specs are bounded and cannot inject pip flags, URLs or downgrade Marimo',()=>{
 assert.equal(notebookSource(emptyNotebook()),emptyNotebook());
 for(const source of ['print(1)',emptyNotebook()+'\0',emptyNotebook()+'x'.repeat(NOTEBOOK_MAX_BYTES)])assert.throws(()=>notebookSource(source));
 assert.deepEqual(packageSpecifications(['numpy>=1.26,<3','pandas','numpy>=1.26,<3']),['numpy>=1.26,<3','pandas']);
 for(const specs of [[],['--target=C:/'],['./file.whl'],['name @ https://evil/x'],['marimo==1'],['MARIMO[recommended]'],['numpy; python_version>"3"'],['a\nb']])assert.throws(()=>packageSpecifications(specs));
 assert.equal(canRememberAction('write_file'),true);assert.equal(canRememberAction('marimo_execute'),false);assert.equal(canRememberAction('marimo_install_packages'),false);
});
test('packaged helpers resolve outside ASAR while development helpers stay untouched',()=>{
 assert.equal(pythonAssetPath('C:\\app\\resources\\app.asar\\dist\\main\\python\\marimo-launch.py'),'C:\\app\\resources\\app.asar.unpacked\\dist\\main\\python\\marimo-launch.py');
 assert.equal(pythonAssetPath('/app/resources/app.asar/dist/main/python/marimo-launch.py'),'/app/resources/app.asar.unpacked/dist/main/python/marimo-launch.py');
 assert.equal(pythonAssetPath('/dev/dist/main/python/marimo-launch.py'),'/dev/dist/main/python/marimo-launch.py');
});
test('one environment strips app credentials and unmanaged Python/pip configuration',()=>{
 const env=pythonEnvironment({PATH:'system-path',OPENAI_API_KEY:'secret',COMPOSIO_API_KEY:'secret',MARIMO_TOKEN:'secret',PYTHONPATH:'evil',PIP_INDEX_URL:'https://secret@evil',VIRTUAL_ENV:'other',SystemRoot:'C:/Windows',TEMP:'tmp'},'shared');
 assert.equal(env.OPENAI_API_KEY,undefined);assert.equal(env.PIP_INDEX_URL,undefined);assert.equal(env.MARIMO_TOKEN,undefined);assert.equal(env.PYTHONPATH,undefined);assert.equal(env.VIRTUAL_ENV,'shared');assert.equal(env.PYTHONNOUSERSITE,'1');assert.match(env.PATH,/shared/);
});
test('approved project scripts prefer the same universal Python without forwarding provider secrets',async()=>{
 const root=mkdtempSync(path.join(os.tmpdir(),'pikins-shared-python-'));try{const python=new PythonRuntime(root);mkdirSync(path.dirname(python.executable),{recursive:true});writeFileSync(python.executable,'fixture');const env=taskEnvironment({PATH:'global',OPENAI_API_KEY:'secret',MY_SETTING:'kept'},python);assert.equal(env.VIRTUAL_ENV,python.directory);assert.ok(env.PATH.startsWith(path.dirname(python.executable)));assert.equal(env.OPENAI_API_KEY,undefined);assert.equal(env.MY_SETTING,'kept');}finally{await closeStores(root);rmSync(root,{recursive:true,force:true});}
});
test('child tasks cap logs and cancellation terminates the owned process',async()=>{
 const result=await startPythonProcess(process.execPath,['-e','process.stdout.write("x".repeat(60000))'],process.env,{timeoutMs:5000}).done;assert.equal(result.code,0);assert.equal(result.output.length,50000);
 const controller=new AbortController(),task=startPythonProcess(process.execPath,['-e','setInterval(()=>{},1000)'],process.env,{signal:controller.signal});controller.abort();await assert.rejects(task.done,/cancelled/);assert.notEqual(task.child.exitCode===null&&task.child.signalCode===null,true);
});
test('SSE execution requires confirmed completion and reports actual kernel failures',()=>{
 assert.equal(parseExecutionEvents('event: stdout\ndata: {"data":"hello\\n"}\n\nevent: done\ndata: {"success":true,"output":{"data":"result"}}\n\n'),'hello\nresult');
 assert.throws(()=>parseExecutionEvents('event: stdout\ndata: {"data":"partial"}\n\n'),/unknown/);
 assert.throws(()=>parseExecutionEvents('event: stderr\ndata: {"data":"NameError"}\n\nevent: done\ndata: {"success":false}\n\n'),/NameError/);
});
const lintResult=(issues=[],errored=false,code=0)=>({code,output:JSON.stringify({issues,summary:{total_files:1,errored}})});
const formattingWarning={type:'diagnostic',severity:'formatting',code:'MF007',name:'markdown-indentation',message:'Markdown cell should be dedented for better readability',line:183,column:1,filename:'C:/private/pending-source.py'};
test('structured static lint distinguishes non-blocking formatting warnings, runtime warnings, and failures',()=>{
 const clean=parseLintResult(lintResult());assert.equal(clean.passed,true);assert.equal(clean.executed,false);assert.equal(clean.warningCount,0);assert.match(clean.summary,/runtime is unverified/);
 const warning=parseLintResult(lintResult([formattingWarning]));assert.equal(warning.passed,true);assert.equal(warning.errorCount,0);assert.equal(warning.warningCount,1);assert.equal(warning.diagnostics[0].rule,'markdown-indentation');assert.equal(warning.diagnostics[0].line,183);assert.match(warning.summary,/non-blocking formatting/);assert.match(warning.summary,/Do not rewrite/);assert.ok(!JSON.stringify(warning).includes('private'));
 const runtime=parseLintResult(lintResult([{...formattingWarning,severity:'runtime',code:'MR001'}]));assert.equal(runtime.passed,true);assert.match(runtime.summary,/Review runtime\/compatibility/);assert.doesNotMatch(runtime.summary,/cosmetic/);
 const breaking=parseLintResult(lintResult([{...formattingWarning,severity:'breaking',code:'MB001'}],true,1));assert.equal(breaking.passed,false);assert.equal(breaking.errorCount,1);
 const fileError=parseLintResult(lintResult([{type:'error',error:'Invalid notebook',filename:'private'}],true,1));assert.equal(fileError.passed,false);assert.match(fileError.diagnostics[0].message,/Invalid notebook/);
 for(const invalid of [{code:0,output:''},{code:0,output:'null'},{code:0,output:'{"issues":[],"summary":{"errored":false,"total_files":0}}'},lintResult([null]),lintResult([{...formattingWarning,severity:'unexpected'}]),lintResult([{...formattingWarning,severity:['breaking']}]),lintResult([],true),lintResult([],false,1)])assert.equal(parseLintResult(invalid).passed,false);
});
test('runtime requests JSON lint without executing cells and reports AST failures structurally',async()=>{
 const calls=[],python={configDirectory:'config',run:async args=>{calls.push(args);return args.includes('check')?lintResult([formattingWarning]):{code:0,output:''};}};
 const runtime=new MarimoRuntime(python),report=await runtime.check('notebook.py');assert.equal(report.passed,true);assert.equal(calls.length,2);assert.ok(calls[0].includes('validate'));assert.ok(calls[1].includes('--format'));assert.ok(calls[1].includes('json'));assert.ok(!calls.flat().includes('edit'));
 calls.length=0;python.run=async args=>{calls.push(args);return {code:1,output:'SyntaxError: invalid source'};};const failed=await runtime.check('notebook.py');assert.equal(failed.passed,false);assert.match(failed.diagnostics[0].message,/SyntaxError/);assert.equal(calls.length,1);
});
test('writes return lint warnings once, and unchanged source/config reuse validation without another process',()=>fixture(async({service,root})=>{
 let checks=0;const report=parseLintResult(lintResult([formattingWarning]));service.runtime.check=async()=>{checks++;return report;};
 const saved=await service.write({name:'Warning is not failure',content:emptyNotebook()});assert.equal(saved.validation.passed,true);assert.equal(saved.validation.warningCount,1);assert.equal(checks,1);assert.equal(service.read(saved.id).content,emptyNotebook());
 saved.validation.diagnostics[0].message='mutated by caller';const cached=await service.check(saved.id);assert.equal(cached.cached,true);assert.equal(cached.revision,saved.revision);assert.equal(checks,1);assert.notEqual(cached.diagnostics[0].message,'mutated by caller');
 const file=path.join(root,'marimo','notebooks',saved.id,'notebook.py');writeFileSync(file,emptyNotebook().replace('New notebook','External edit'));assert.equal((await service.check(saved.id)).cached,false);assert.equal(checks,2);assert.equal((await service.check(saved.id)).cached,true);assert.equal(checks,2);
 mkdirSync(service.python.configDirectory,{recursive:true});writeFileSync(path.join(service.python.configDirectory,'.marimo.toml'),'[formatting]\nline_length = 90');assert.equal((await service.check(saved.id)).cached,false);assert.equal(checks,3);
 const signal=AbortSignal.abort();await assert.rejects(service.check(saved.id,signal));assert.equal(checks,3);
}));
test('failed validation never replaces saved content or creates a notebook, and bot failures stay structured',()=>fixture(async({service,store,bot,approvals,root})=>{
 const saved=await service.write({name:'Keep this'});const invalid=parseLintResult(lintResult([{...formattingWarning,severity:'breaking',code:'MB001'}],true,1));service.runtime.check=async()=>invalid;
 await assert.rejects(service.write({id:saved.id,content:emptyNotebook().replace('New notebook','Invalid'),revision:saved.revision}),NotebookValidationError);assert.equal(service.read(saved.id).content,saved.content);
 await assert.rejects(service.write({name:'Never saved',content:emptyNotebook()}),NotebookValidationError);assert.equal(service.list().length,1);
 const tool=service.tools(bot).find(t=>t.name==='marimo_write'),pending=tool.execute('fail',{name:'Bad',content:emptyNotebook()},new AbortController().signal);await delay(20);await approvals.respond(store.data.approvals.find(a=>a.status==='pending').id,'allow');const result=await pending,receipt=JSON.parse(result.content[0].text);assert.equal(result.isError,true);assert.equal(receipt.saved,false);assert.equal(receipt.validation.errorCount,1);assert.equal(service.list().length,1);
 const check=await service.tools(bot).find(t=>t.name==='marimo_check').execute('check',{id:saved.id});assert.equal(JSON.parse(check.content[0].text).passed,true);assert.equal(check.isError,undefined);
 writeFileSync(path.join(root,'marimo','notebooks',saved.id,'notebook.py'),emptyNotebook().replace('New notebook','Broken externally'));const failed=await service.tools(bot).find(t=>t.name==='marimo_check').execute('failed-check',{id:saved.id});assert.equal(failed.isError,true);assert.equal(JSON.parse(failed.content[0].text).errorCount,1);
}));
test('source edits during lint are not cached or reported as a checked current revision',()=>fixture(async({service,root})=>{
 const saved=await service.write({name:'External writer'}),file=path.join(root,'marimo','notebooks',saved.id,'notebook.py');writeFileSync(file,emptyNotebook().replace('New notebook','Before check'));
 service.runtime.check=async()=>{writeFileSync(file,emptyNotebook().replace('New notebook','Changed during check'));return notebookValidation();};await assert.rejects(service.check(saved.id),/changed during validation/);
}));
test('shared files persist independently of chat and uninstall; stale/live replacements are rejected',()=>fixture(async({service,root,store,skills})=>{
 const first=await service.write({name:'Team analysis',content:emptyNotebook()});assert.equal(first.live,false);assert.equal(notebookIdFromLink(first.link),first.id);
 const next=await service.write({id:first.id,content:emptyNotebook().replace('New notebook','Changed'),revision:first.revision});assert.notEqual(next.revision,first.revision);
 await assert.rejects(service.write({id:first.id,content:emptyNotebook(),revision:first.revision}),/changed/);
 let stopped=0;service.runtime.start=async()=>({origin:'http://127.0.0.1:1',editorUrl:'private-url',execute:async()=> 'ok',stop:async()=>{stopped++;}});
 await service.open(first.id,'first-request');await assert.rejects(service.write({id:first.id,content:emptyNotebook(),revision:next.revision}),/live/);
 await service.close(first.id,'stale-request');assert.equal(service.read(first.id).live,true);
 await service.uninstall();assert.equal(stopped,1);assert.equal(service.installed,false);assert.ok(service.read(first.id).content.includes('Changed'));assert.equal(skills.list().filter(s=>s.plugin==='marimo'&&s.installed).length,0);
 const reloaded=new Marimo(store,skills,new Approvals(store),root,()=>{});assert.equal(reloaded.list()[0].id,first.id);await reloaded.shutdown();
}));
test('restoring reuses the same runtime and switching never silently terminates it',()=>fixture(async({service})=>{
 const a=await service.write({name:'A'}),b=await service.write({name:'B'});let started=0,stopped=0;
 service.runtime.start=async()=>{started++;return {origin:'local',editorUrl:'private',execute:async()=> 'ok',stop:async()=>{stopped++;}};};
 const first=service.open(a.id,'a'),second=service.open(b.id,'b');await assert.rejects(second,/Terminate/);const server=await first;assert.equal(await service.open(a.id,'restored'),server);assert.equal(started,1);assert.equal(stopped,0);assert.equal(service.snapshot().activeNotebookId,a.id);
 await service.close(a.id,'restored');assert.equal(service.snapshot().activeNotebookId,a.id);await service.close(a.id,'a');assert.equal(stopped,1);await service.open(b.id,'b');assert.equal(started,2);await service.close(a.id,'a');assert.equal(service.snapshot().activeNotebookId,b.id);
}));
test('a catalogue repair failure while a notebook is open cannot break the app snapshot or overwrite originals',()=>fixture(async({service,root})=>{
 const saved=await service.write({name:'Still visible'});service.runtime.start=async()=>({origin:'local',editorUrl:'private',execute:async()=> 'ok',stop:async()=>{}});await service.open(saved.id,'request');
 const file=path.join(root,'marimo','catalogue.json');writeFileSync(file,'corrupt original');await assert.rejects(service.install(),/repair/i);
 const status=service.snapshot();assert.equal(status.activeNotebookName,'Still visible');assert.equal(status.installed,false);assert.match(status.error,/Original/);assert.equal(readFileSync(file,'utf8'),'corrupt original');await service.close();
}));

test('failed notebook termination remains owned and retryable rather than allowing a new server',()=>fixture(async({service})=>{
 const saved=await service.write({name:'Must terminate'});let attempts=0;
 service.runtime.start=async()=>({origin:'local',editorUrl:'private',execute:async()=> 'ok',stop:async()=>{if(++attempts===1)throw new Error('termination failed');}});
 await service.open(saved.id,'request');await assert.rejects(service.close(),/termination failed/);assert.equal(service.busy,true);assert.equal(service.installed,false);
 await assert.rejects(service.open(saved.id,'new request'),/termination could not be verified/);await service.close();assert.equal(attempts,2);assert.equal(service.busy,false);
}));

test('bot notebook writes use existing approval and do not inherit other bot grants',()=>fixture(async({service,approvals,store,bot})=>{
 const tool=service.tools(bot).find(t=>t.name==='marimo_write');const pending=tool.execute('write',{name:'Approved',content:emptyNotebook()},new AbortController().signal);await delay(20);
 const approval=store.data.approvals.find(a=>a.status==='pending');assert.equal(approval.tool,'write_file');await approvals.respond(approval.id,'deny');const denied=await pending;assert.equal(denied.isError,true);assert.equal(service.list().length,0);
 const create=tool.execute('write2',{name:'Approved',content:emptyNotebook()},new AbortController().signal);await delay(20);await approvals.respond(store.data.approvals.find(a=>a.status==='pending').id,'allow-similar');const result=await create,receipt=JSON.parse(result.content[0].text);assert.equal(result.isError,undefined);assert.equal(receipt.saved,true);assert.equal(receipt.validation.passed,true);assert.equal(receipt.validation.executed,false);assert.equal(Object.hasOwn(receipt,'content'),false);assert.equal(service.list().length,1);
}));
test('live pairing approvals are individually scoped and closing cancels outstanding execution',()=>fixture(async({service,approvals,store,bot})=>{
 const notebook=await service.write({name:'Live'});let executed=0,stopped=0;
 service.runtime.start=async()=>({origin:'http://127.0.0.1:1',editorUrl:'private-token-url',execute:async()=>{executed++;return 'ok';},stop:async()=>{stopped++;}});await service.open(notebook.id,'request');
 const tool=service.tools(bot).find(t=>t.name==='marimo_execute'),run=tool.execute('x',{id:notebook.id,code:'print(1)'},new AbortController().signal);await delay(20);
 const approval=store.data.approvals.find(a=>a.status==='pending');assert.equal(approval.notebookId,notebook.id);assert.equal(approval.tool,'marimo_execute');await assert.rejects(async ()=>await approvals.respond(approval.id,'allow-all'),/individual/);
 await service.close(notebook.id,'request');assert.equal((await run).isError,true);assert.equal(executed,0);assert.equal(stopped,1);
 assert.ok(!JSON.stringify(service.snapshot()).includes('private-token'));
}));
test('live execution grant lasts through restore, can be revoked, and never survives termination',()=>fixture(async({service,approvals,store,bot})=>{
 const notebook=await service.write({name:'Trusted'});let executed=0;service.runtime.start=async()=>({origin:'local',editorUrl:'private',execute:async()=>{executed++;return 'ok';},stop:async()=>{}});await service.open(notebook.id,'kernel-one');
 const tool=service.tools(bot).find(t=>t.name==='marimo_execute'),call=()=>tool.execute('run',{id:notebook.id,code:'print(1)'},new AbortController().signal);
 const first=call();await delay(20);await approvals.respond(store.data.approvals.find(a=>a.status==='pending').id,'allow-notebook');assert.equal((await first).isError,undefined);assert.deepEqual(service.snapshot().executionBotIds,[bot.id]);
 await service.open(notebook.id,'restored-view');assert.equal((await call()).isError,undefined);assert.equal(executed,2);assert.equal(store.data.approvals.at(-1).status,'approved');
 assert.throws(()=>service.revokeExecution(notebook.id,'restored-view',bot.id),/changed/);service.revokeExecution(notebook.id,'kernel-one',bot.id);const next=call();await delay(20);const pending=store.data.approvals.find(a=>a.status==='pending');assert.ok(pending);await approvals.respond(pending.id,'allow-notebook');await next;
 await service.close(notebook.id,'kernel-one');assert.deepEqual(service.snapshot().executionBotIds,[]);await service.open(notebook.id,'kernel-two');const afterRestart=call();await delay(20);assert.equal(store.data.approvals.at(-1).status,'pending');await service.close(notebook.id,'kernel-two');assert.equal((await afterRestart).isError,true);
}));
test('managed skills keep originals read-only, preserve name collisions, and copy references',()=>fixture(async({skills,root})=>{
 assert.equal(skills.list().filter(s=>s.plugin==='marimo').length,3);
 const managed=skills.list().find(s=>s.name==='marimo-notebook');await assert.rejects(async ()=>await skills.save(skills.document(managed.id).markdown,managed.id,managed.revision),/managed/);await assert.rejects(async ()=>await skills.install(managed.id,false),/plugin/);await assert.rejects(async ()=>await skills.delete(managed.id),/managed/);
 const file=skills.resources().skills.find(s=>s.name==='marimo-notebook').filePath,reference=path.join(path.dirname(file),'references','SQL.md');assert.match((await skills.readTool().execute('read',{path:reference})).content[0].text,/DuckDB/);
 await assert.rejects(skills.readTool().execute('read',{path:path.join(root,'pikins.json')}),/Only installed/);
 const copy=await skills.copy(managed.id);assert.equal(copy.plugin,undefined);assert.equal(copy.installed,false);assert.equal(copy.files.length,13);await skills.install(copy.id,true);
 const copyFile=skills.resources().skills.find(s=>s.name===copy.name).filePath;assert.match((await skills.readTool().execute('read',{path:path.join(path.dirname(copyFile),'references','SQL.md')})).content[0].text,/SQL/);
 await skills.disablePlugin('marimo');await assert.rejects(skills.readTool().execute('read',{path:reference}),/Only installed/);assert.match((await skills.readTool().execute('read',{path:copyFile})).content[0].text,/Marimo/);
}));
test('updated managed instructions include UI and snapshot contracts while editable copies stay untouched',()=>fixture(async({skills})=>{
 const original=skills.list().find(s=>s.name==='marimo-notebook'),copy=await skills.copy(original.id),before=skills.document(copy.id).markdown;
 const pair=skills.list().find(s=>s.name==='marimo-pair');assert.match(skills.document(original.id).body,/ALREADY runs static/);assert.match(skills.document(original.id).body,/Never read a UI element/);assert.match(skills.document(original.id).body,/mo\.Html/);assert.match(skills.document(pair.id).body,/graph_errors/);assert.match(skills.document(pair.id).body,/NEW approved request/);
 const updated=marimoSkills().map(entry=>({...entry,markdown:entry.markdown+'\nReviewed update\n'}));await skills.syncPlugin('marimo',updated,true);assert.match(skills.document(original.id).body,/Reviewed update/);assert.equal(skills.document(copy.id).markdown,before);
}));
test('installed skill supporting files cannot escape through symlinks',()=>fixture(async({skills,root})=>{
 const original=skills.list().find(s=>s.name==='marimo-notebook'),file=skills.resources().skills.find(s=>s.name===original.name).filePath,target=path.join(path.dirname(file),'references','SQL.md'),outside=path.join(root,'outside.md');writeFileSync(outside,'PRIVATE');rmSync(target);
 try{symlinkSync(outside,target,'file');}catch(error){if(error.code==='EPERM')return;throw error;}
 await assert.rejects(skills.readTool().execute('r',{path:target}),/links/);
}));
test('plugin install aliases user-owned conflicting names without overwriting user instructions',async()=>{
 const root=mkdtempSync(path.join(os.tmpdir(),'pikins-marimo-skills-'));try{const store=new Store(root),skills=new Skills(store,root),user=await skills.save('---\nname: marimo-pair\ndescription: User skill.\n---\nUser instructions');await skills.syncPlugin('marimo',marimoSkills(),true);assert.equal(skills.document(user.id).body,'User instructions');assert.ok(skills.list().some(s=>s.plugin==='marimo'&&s.name==='marimo-pair-pikins'));await skills.syncPlugin('marimo',marimoSkills(),true);assert.equal(skills.list().length,4);}finally{await closeStores(root);rmSync(root,{recursive:true,force:true});}
});
test('Koofr excludes notebook library, venv and managed originals; editable skill references round trip',()=>fixture(async({service,skills,root})=>{
 await service.write({name:'Not backed up'});const original=skills.list().find(s=>s.name==='marimo-notebook'),copy=await skills.copy(original.id);await skills.install(copy.id,true);
 const backup=path.join(root,'backup-fixture'),manifest=collectBackup(root,backup);assert.ok(!manifest.files.some(file=>file.path.startsWith('marimo/')||file.path.startsWith('python/')||file.path.startsWith(`skills/${original.id}/`)));
 const data=JSON.parse(readFileSync(path.join(backup,'pikins.json'),'utf8'));assert.equal(data.marimo,undefined);assert.ok(data.skills.some(s=>s.id===copy.id));assert.ok(manifest.files.some(file=>file.path===`skills/${copy.id}/references/SQL.md`));prepareBackupContent(backup,path.join(root,'destination'));assert.ok(existsSync(path.join(backup,'skills',copy.id,'references','SQL.md')));
}));
