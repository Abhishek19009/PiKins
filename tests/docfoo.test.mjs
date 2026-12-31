import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { spawnOwnedProcess } from '../dist/main/runtime/owned-process.js';
import { pathToFileURL } from 'node:url';
import { Store, createBot, closeStores, profileText, writeProfile, settleProfiles, blockWrites, unblockWrites } from './profile-fixture.mjs';
import { Docfoo, invokeDocfoo, docfooResource, docfooResult, docfooScanError } from '../dist/main/docfoo/docfoo.js';
import { DOCFOO_ID, docfooScope, assertOrdinaryBot } from '../dist/shared/docfoo/docfoo.js';
import { Collaboration } from '../dist/main/agents/collaboration.js';
import { Scheduler } from '../dist/main/agents/scheduler.js';
import { engineGateway } from '../dist/main/integrations/telegram/engine-gateway.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jMZkAAAAASUVORK5CYII=', 'base64');
async function fixture(fn) {
  const root = mkdtempSync(path.join(tmpdir(), 'pikins-docfoo-'));
  const store = new Store(root), library = path.join(root, 'library');
  mkdirSync(path.join(library, 'resources', 'paper', 'assets'), { recursive: true });
  writeFileSync(path.join(library, 'resources', 'paper', 'content.md'), '# Attention\n\nEquation $x^2$.\n\n![Crop](assets/f.png)\n\n| A | B |\n|---|---|\n| 1 | 2 |');
  writeFileSync(path.join(library, 'resources', 'paper', 'assets', 'f.png'), png);
  Object.assign(store.data.docfoo, { executable: process.execPath, library }); await store.save();
  let handler = async (_config, args) => {
    if (args[0] === 'kg' && args[1] === '--status') return { built: ['', 'paper', 'other'] };
    if (args[0] === 'model') return { key: 'provider/model' };
    if (args[0] === 'setup') return { ready: true, missing: [] };
    if (args[0] === 'kg' && args[1].startsWith('--query=')) return { scope: args.includes('--scope') ? args.at(-1) : '', answer_markdown: `Grounded answer for ${args[1].slice(8)} [paper/content.md:1-3]\n![Crop](paper/assets/f.png)`, citations: [{ file: 'paper/content.md', line_start: 1, line_end: 3 }], figures: [{ path: 'paper/assets/f.png', abs_path: 'C:/untrusted/ignored.png' }], model: 'provider/model' };
    return { message: 'done' };
  };
  const docfoo = new Docfoo(store, () => {}, (...args) => handler(...args));
  try { await docfoo.refresh(); await fn({ root, store, library, docfoo, setHandler: value => { handler = value; } }); }
  finally { await docfoo.shutdown(); await closeStores(root);rmSync(root, { recursive: true, force: true }); }
}

test('built-in DocFoo is permanent, fixed, uniquely reserved, and never becomes Chief', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pikins-docfoo-id-'));
  try {
    const store = new Store(root), bot = store.bot(DOCFOO_ID);
    assert.equal(bot.handle, 'docfoo'); assert.equal(store.data.bots.filter(b => b.role === 'chief').length, 1);
    Object.assign(bot, { name: 'Edited', role: 'chief', workspace: root, modelKey: 'bad', instructions: 'Tools please' }); await store.save();
    assert.equal(bot.name, 'DocFoo'); assert.equal(bot.role, 'bot'); assert.equal(bot.workspace, null); assert.equal(bot.modelKey, null);
    assert.throws(() => assertOrdinaryBot(bot.id), /locked/);
    await assert.rejects(async () => new Scheduler(store, async () => '', () => {}).add({ botId: DOCFOO_ID, name: 'bad', prompt: 'bad', schedule: { kind: 'interval', minutes: 5 } }), /locked/);
    store.data.bots = store.data.bots.filter(b => b.id !== DOCFOO_ID); await store.save();
    assert.equal(store.data.bots.filter(b => b.id === DOCFOO_ID).length, 1);
    const legacy = createBot('Previous DocFoo'); legacy.handle = 'docfoo'; store.data.bots.push(legacy); store.data.botHandles[legacy.id] = 'docfoo'; await store.save();
    assert.equal(legacy.handle, 'docfoo-2'); assert.equal(store.bot(DOCFOO_ID).handle, 'docfoo'); assert.match(store.data.docfoo.migrationNotice, /docfoo-2/);
    assert.equal(new Store(root).bot(DOCFOO_ID).sessionFile, null);
  } finally { await closeStores(root);rmSync(root, { recursive: true, force: true }); }
});

test('queries require explicit graph selection; changes pin only subsequent submissions', () => fixture(async ({ docfoo, setHandler, store }) => {
  await assert.rejects(docfoo.query('No graph selected'), /Select an available/);
  await docfoo.selectGraph('paper'); let release, began; const gate = new Promise(resolve => { release = resolve; }), started = new Promise(resolve => { began = resolve; });
  const calls = []; let active = 0, peak = 0;
  setHandler(async (_config, args) => {
    active++; peak = Math.max(peak, active); calls.push(args); if (calls.length === 1) { began(); await gate; }
    active--; return { scope: args.at(-1), answer_markdown: 'Grounded answer.', model: 'm' };
  });
  const first = docfoo.query('First'); await started;
  const second = docfoo.query('Second'); await docfoo.selectGraph('other'); const third = docfoo.query('Third');await store.flush();
  assert.equal(calls.length, 1); assert.deepEqual(store.data.docfoo.queries.map(q => q.scope), ['paper', 'paper', 'other']);
  release(); await Promise.all([first, second, third]); assert.equal(peak, 1);
  assert.deepEqual(calls.map(args => args.at(-1)), ['paper', 'paper', 'other']); assert.equal(docfoo.busy, false);
  await assert.rejects(async () => await docfoo.selectGraph('not-built'), /dropdown/);
}));

test('unready dropdown selections persist without model calls and become usable after indexing', () => fixture(async ({ docfoo, store, library, root, setHandler }) => {
  const scope=await docfoo.createCollection('Unready');
  writeFileSync(path.join(library,'resources',scope,'content.md'),'# Waiting for indexing');
  const built=new Set(['paper','other']),calls=[];let sourcePresent=true;
  setHandler(async (_config,args) => {
    calls.push(args);
    if(args[1]==='--status')return {built:[...built]};
    if(args[0]==='resources')return {tree:sourcePresent?[{kind:'dir',rel:scope,children:[{kind:'md',rel:`${scope}/content.md`}]}]:[]};
    if(args[0]==='model')return {key:'provider/model'};
    if(args[0]==='setup')return {ready:true,missing:[]};
    if(args[1]==='--index'){built.add(scope);return {};}
    if(args[1]?.startsWith('--query='))return {scope,answer_markdown:'Ready answer',model:'m'};
    throw new Error('Unexpected command');
  });
  await docfoo.refresh();await docfoo.selectGraph(scope);
  assert.equal(store.data.docfoo.scope,scope);assert.equal(new Store(root).data.docfoo.scope,scope);
  await docfoo.refresh();assert.equal(store.data.docfoo.scope,scope);
  await assert.rejects(docfoo.query('Not ready'),/prepare/);
  await assert.rejects(docfoo.selectGraph('missing'),/dropdown/);
  assert.equal(store.data.docfoo.scope,scope);assert.equal(store.data.docfoo.queries.length,0);
  assert.ok(calls.every(args=>args[1]!=='--index'&&!args[1]?.startsWith('--query=')));
  await docfoo.prepareCollection(scope);
  assert.equal(store.data.docfoo.scope,scope);assert.equal(store.data.docfoo.collections[scope].needsPreparation,false);
  assert.equal(await docfoo.query('Now ready'),'Ready answer');
  assert.equal(calls.filter(args=>args[1]==='--index').length,1);
  built.delete(scope);sourcePresent=false;rmSync(path.join(library,'resources',scope),{recursive:true});await docfoo.refresh();
  assert.equal(store.data.docfoo.scope,null);assert.equal(new Store(root).data.docfoo.scope,null);
  await assert.rejects(docfoo.query('Removed collection'),/No fallback/);
}));

test('failed immediate graph selection rolls back the active and persisted scope', () => fixture(async ({ docfoo, store, root }) => {
  await docfoo.selectGraph('paper');blockWrites(store.file);
  try{
    await assert.rejects(docfoo.selectGraph('other'),/profile write denied/);
    assert.equal(store.data.docfoo.scope,'paper');assert.equal(new Store(root).data.docfoo.scope,'paper');
  }finally{unblockWrites(store.file);}
  await docfoo.selectGraph('other');assert.equal(store.data.docfoo.scope,'other');assert.equal(new Store(root).data.docfoo.scope,'other');
}));

test('query, scan, index and setup share a single queue, and queued cancellation never invokes CLI', () => fixture(async ({ docfoo, setHandler, library }) => {
  await docfoo.selectGraph('paper'); let release, began;
  const gate = new Promise(resolve => { release = resolve; }), started = new Promise(resolve => { began = resolve; }), calls = [];
  setHandler(async (_config, args) => { calls.push(args); if (calls.length === 1) { began(); await gate; } return args[0] === 'kg' && args[1].startsWith('--query=') ? { scope: 'paper', answer_markdown: 'Done', model: 'm' } : {}; });
  const query = docfoo.query('First'); await started;
  const controller = new AbortController(), cancelled = docfoo.query('Do not launch', controller.signal); controller.abort();
  const outcome = cancelled.catch(error => error); const index = docfoo.index('paper'), scan = docfoo.scan(path.join(library, 'resources/paper/assets/f.png'), 'paper/new');
  assert.equal(calls.length, 1); release(); await Promise.all([query, index, scan]); assert.match((await outcome).message, /stopped/);
  assert.deepEqual(calls.map(args => args[1]), ['--query=First', '--index', path.join(library, 'resources/paper/assets/f.png')]);
  assert.equal(docfoo.messages().some(message=>message.text.includes('stopped')),true);
}));

test('completed query IDs stay exact across identical answers, queues and different graphs',()=>fixture(async({docfoo,store})=>{
  await docfoo.selectGraph('paper');const ids=[];
  await Promise.all([docfoo.query('Same',undefined,undefined,undefined,id=>ids.push(id)),docfoo.query('Same',undefined,undefined,undefined,id=>ids.push(id))]);
  assert.deepEqual(ids,store.data.docfoo.queries.map(record=>record.id));assert.equal(new Set(ids).size,2);
  const controller=new AbortController();controller.abort();let completed=false;
  await assert.rejects(docfoo.query('Stopped',controller.signal,undefined,undefined,()=>{completed=true;}),/stopped/);assert.equal(completed,false);
}));

test('Telegram figure delivery uses the exact result and original library, never a latest-result or path guess',()=>fixture(async({docfoo,store,library,setHandler})=>{
  mkdirSync(path.join(library,'resources','other','assets'),{recursive:true});writeFileSync(path.join(library,'resources','other','assets','g.png'),png);
  setHandler(async(_config,args)=>{const scope=args.at(-1),figure=scope==='paper'?'paper/assets/f.png':'other/assets/g.png';return {scope,answer_markdown:'Same answer',figures:[{path:figure}],model:'fixture'};});
  const tasks=[],engine={docfoo,isBusy:id=>{assert.equal(id,DOCFOO_ID);return docfoo.busy;},observeTasks:()=>()=>{},collaboration:{
    task:(botId,signal)=>{const task={botId,root:{id:'task-'+tasks.length},controller:{signal}};tasks.push(task);return task;},finish:()=>{},
  },run:(id,text,images,task)=>{assert.equal(id,DOCFOO_ID);assert.equal(images,undefined);return docfoo.query(text,task.controller.signal,undefined,undefined,queryId=>{task.docfooQueryId=queryId;});}};
  const gateway=engineGateway(engine,store),signal=new AbortController().signal;
  await docfoo.selectGraph('paper');const first=gateway.begin('First',[],signal,'docfoo');await docfoo.selectGraph('other');const second=gateway.begin('Second',[],signal,'docfoo');
  const [a,b]=await Promise.all([first.result,second.result]);assert.notEqual(a.docfoo.queryId,b.docfoo.queryId);assert.deepEqual(a.docfoo.figures.map(figure=>figure.path),['paper/assets/f.png']);assert.deepEqual(b.docfoo.figures.map(figure=>figure.path),['other/assets/g.png']);
  store.data.docfoo.library=path.join(library,'not-the-recorded-library');
  assert.deepEqual(gateway.readDocfooFigure(a.docfoo.queryId,'paper/assets/f.png'),{name:'f.png',bytes:png});
  assert.throws(()=>gateway.readDocfooFigure(a.docfoo.queryId,'other/assets/g.png'),/not referenced/);assert.throws(()=>gateway.readDocfooFigure(a.docfoo.queryId,'../secret.png'),/not referenced/);assert.throws(()=>gateway.readDocfooFigure('unknown','paper/assets/f.png'),/unavailable/);
  assert.equal(store.data.handoffs.length,0);assert.equal(store.bot(DOCFOO_ID).sessionFile,null);
}));

test('normal collaboration returns DocFoo evidence without truncation and records rich provenance', () => fixture(async ({ docfoo, store, setHandler }) => {
  await docfoo.selectGraph('paper'); const caller = store.data.bots.find(b => b.role === 'chief'), answer = 'Grounded '.repeat(2000);
  setHandler(async () => ({ scope: 'paper', answer_markdown: answer, citations: [], figures: [], model: 'm' }));
  let collaboration;
  collaboration = new Collaboration(store, async (task, question) => {
    try { assert.equal(task.botId, DOCFOO_ID); return await docfoo.query(question, task.controller.signal, caller.id, task.exchangeId); }
    finally { collaboration.finish(task); }
  }, () => {}, () => {});
  const task = collaboration.task(caller.id); collaboration.begin(task);
  try {
    const response = await collaboration.request(caller.id, '@docfoo', 'Specific data?');
    assert.equal(response.answer, answer); assert.equal(response.exchange.toId, DOCFOO_ID); assert.ok(response.exchange.docfooQueryId);
    assert.equal(store.data.activeBotId, caller.id); assert.equal(store.bot(DOCFOO_ID).sessionFile, null);
    assert.equal(store.data.docfoo.queries[0].fromId, caller.id); assert.equal(docfoo.messages()[1].docfooQueryId, response.exchange.docfooQueryId);
    await docfoo.clear(); assert.equal(docfoo.messages().length, 0); assert.equal(store.data.handoffs[0].answer, answer); assert.ok(store.data.docfoo.queries[0].result);
  } finally { collaboration.finish(task); collaboration.shutdown(); }
}));

test('source/image access is bound to recorded results, ignores abs_path, and confines symlinks', () => fixture(async ({ docfoo, library, root }) => {
  await docfoo.selectGraph('paper'); await docfoo.query('Evidence');
  const id = docfoo.messages()[1].docfooQueryId, source = await docfoo.source(id, 0), evidence=docfoo.evidence(id);
  const figureUrl=pathToFileURL(path.join(library,'resources','paper','assets','f.png')).href;
  assert.equal(evidence.figures[0].url,figureUrl);assert.equal(evidence.figures[0].absolutePath,path.join(library,'resources','paper','assets','f.png'));
  assert.match(evidence.citations[0].url,/#L1-L3$/);assert.ok(evidence.citations[0].absolutePath.endsWith('content.md'));assert.equal(docfoo.messages()[1].docfooQueryId,id);
  const caller='evidence-caller';assert.throws(()=>docfoo.figureForBot(caller,figureUrl),/not a DocFoo figure/);
  const stored=Reflect.get(docfoo,'store');stored.data.handoffs.push({id:'evidence',fromId:caller,toId:DOCFOO_ID,status:'done',docfooQueryId:id});
  assert.equal(docfoo.figureForBot(caller,figureUrl).bytes.toString('base64'),png.toString('base64'));
  assert.throws(()=>docfoo.figureForBot('different-bot',figureUrl),/not a DocFoo figure/);
  assert.throws(()=>docfoo.figureForBot(caller,pathToFileURL(path.join(root,'pikins.json')).href),/not a DocFoo figure/);
  assert.equal(docfoo.folder('paper'),path.join(library,'resources','paper'));assert.throws(()=>docfoo.folder('../escape'));
  assert.match(source.markdown, /Attention/); assert.equal(source.figures[0].path, 'paper/assets/f.png');
  assert.equal(docfoo.image(id, source.figures[0].path, 0).mimeType, 'image/png');
  assert.equal(docfoo.image(id, 'paper/assets/f.png').data, png.toString('base64'));
  assert.throws(() => docfoo.image(id, '../secret.png'), /not referenced/);
  await assert.rejects(async () => await docfoo.source('unknown', 0), /unavailable/); await assert.rejects(async () => await docfoo.source(id, 99), /Unknown/);
  for (const rel of ['../secret', 'C:/secret', '\\server\\secret', '/secret', 'file:///secret', 'paper/../../secret']) assert.throws(() => docfooResource(library, rel));
  try { symlinkSync(root, path.join(library, 'resources', 'escape'), 'junction'); assert.throws(() => docfooResource(library, 'escape/pikins.sqlite'), /outside/); } catch (error) { if (error.code !== 'EPERM') throw error; }
  const corrupt = path.join(library, 'resources/paper/assets/f.png'); writeFileSync(corrupt, '<svg onload="bad()"/>'); assert.throws(() => docfoo.image(id, 'paper/assets/f.png'), /valid PNG/);
}));

test('collections browse local folders without CLI calls, graph changes or model queries',()=>fixture(async({docfoo,store,library,setHandler})=>{
  mkdirSync(path.join(library,'resources','Library','book'),{recursive:true});writeFileSync(path.join(library,'resources','Library','book','content.md'),'# Scanned document');
  const graphs=docfoo.snapshot().graphs,calls=[];
  setHandler(async(_config,args)=>{calls.push(args);throw new Error('Browsing must not start the CLI.');});
  const listing=await docfoo.library();assert.equal(listing.updating,false);assert.deepEqual(calls,[]);
  assert.deepEqual(docfoo.snapshot().graphs,graphs);
  assert.deepEqual(listing.tree,[{kind:'folder',path:'Library',name:'Library',children:[{kind:'folder',path:'Library/book',name:'book',children:[{kind:'document',path:'Library/book/content.md',name:'content.md'}]}]},{kind:'folder',path:'paper',name:'paper',children:[{kind:'document',path:'paper/content.md',name:'content.md'}]}]);
  assert.equal((await docfoo.document('Library/book/content.md')).markdown,'# Scanned document');assert.equal((await docfoo.document('paper/content.md')).figures[0].path,'paper/assets/f.png');assert.equal(docfoo.documentImage('paper/content.md','paper/assets/f.png').data,png.toString('base64'));
  assert.equal(store.data.docfoo.scope,null);assert.equal(store.data.docfoo.queries.length,0);assert.equal(docfoo.folder(''),path.join(library,'resources'));
  assert.throws(()=>docfoo.figureForBot('another-bot',pathToFileURL(path.join(library,'resources','paper','assets','f.png')).href),/not a DocFoo figure/);
}));

test('browser omits assets/unsafe links and enforces viewer/image caps',()=>fixture(async({docfoo,library,root})=>{
  assert.deepEqual((await docfoo.library()).tree,[{kind:'folder',path:'paper',name:'paper',children:[{kind:'document',path:'paper/content.md',name:'content.md'}]}]);
  for(const rel of ['../secret.md','file:///secret.md','C:/secret.md','paper/assets/f.png'])await assert.rejects(async ()=>await docfoo.document(rel));
  writeFileSync(path.join(library,'resources','paper','assets','unreferenced.png'),png);assert.throws(()=>docfoo.documentImage('paper/content.md','paper/assets/unreferenced.png'),/not referenced/);assert.throws(()=>docfoo.documentImage('paper/content.md','../secret.png'));
  writeFileSync(path.join(library,'resources','paper','huge.md'),'x'.repeat(2*1024*1024+1));await assert.rejects(async ()=>await docfoo.document('paper/huge.md'),/2 MB/);
  try{symlinkSync(root,path.join(library,'resources','escape'),'junction');await assert.rejects(async ()=>await docfoo.document('escape/secret.md'));assert.ok(!(await docfoo.library()).tree.some(item=>item.path==='escape'));}catch(error){if(error.code!=='EPERM')throw error;}
  writeFileSync(path.join(library,'resources','paper','assets','f.png'),'<svg onload="bad()"/>');assert.throws(()=>docfoo.documentImage('paper/content.md','paper/assets/f.png'),/valid PNG/);
}));

test('collections read fresh local files during scanning without joining its queue or starting a subprocess',()=>fixture(async({docfoo,library,setHandler})=>{
  await docfoo.library();
  let release,started;const gate=new Promise(resolve=>{release=resolve;}),begin=new Promise(resolve=>{started=resolve;});let calls=0;
  setHandler(async()=>{calls++;started();await gate;return {};});const work=docfoo.scan(path.join(library,'resources/paper/assets/f.png'),'paper/new');await begin;
  try{writeFileSync(path.join(library,'resources/paper/during-scan.md'),'# Newly available');const listing=await docfoo.library();assert.equal(listing.updating,true);assert.ok(listing.tree[0].children.some(item=>item.path==='paper/during-scan.md'));assert.equal(calls,1);}finally{release();await work;}
}));

test('interrupted query records persist without replay and unavailable graphs never silently fall back', () => fixture(async ({ docfoo, store, root, setHandler }) => {
  await docfoo.selectGraph('paper'); await docfoo.query('Saved');
  store.data.docfoo.queries.push({ id: 'interrupted', query: 'Do not replay', library: store.data.docfoo.library, scope: 'paper', createdAt: Date.now(), status: 'running' }); await store.save();
  const reopened = new Store(root); assert.equal(reopened.data.docfoo.queries.at(-1).status, 'interrupted'); assert.equal(reopened.data.docfoo.queries[0].result.answer, store.data.docfoo.queries[0].result.answer);
  await docfoo.shutdown();await store.close();docfoo=new Docfoo(reopened,()=>{},docfoo.execute);store=reopened;
  const calls=[];
  setHandler(async (_config, args) => {calls.push(args);return args[0] === 'kg' ? { built: ['other'] } : args[0] === 'model' ? { key: 'm' } : args[0] === 'resources' ? {tree:[]} : { ready: true, missing: [] };});
  await docfoo.refresh();assert.equal(store.data.docfoo.scope,null);assert.deepEqual(docfoo.snapshot().graphs,['other']);
  assert.equal(new Store(root).data.docfoo.scope,null);assert.deepEqual(store.data.docfoo.queries.map(record=>record.scope),['paper','paper']);
  await assert.rejects(docfoo.query('Missing selected KG'), /No fallback/);
  assert.equal(store.data.docfoo.queries.length,2);assert.ok(calls.every(args=>!args[1]?.startsWith('--query=')));await docfoo.shutdown();
}));

test('black-box process contract uses argument arrays, UTF-8 stdout JSON, separate progress, and abort', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'docfoo-protocol-'));
  try {
    const file = path.join(root, 'fake.cjs'); writeFileSync(file, `const a=process.argv.slice(2); console.error('index progress — not JSON'); if(a.includes('WAIT')){const c=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});console.error('DESCENDANT='+c.pid);setInterval(()=>{},1000);} else if(a.includes('BADJSON'))console.log('not JSON');else console.log(JSON.stringify({ok:!a.includes('ERROR'),schema:'docfoo.cli/1',command:a.includes('ERROR')?'kg':a.includes('WRONG')?'kg.status':'kg.query',data:{args:a,text:'知識'},error:{message:'Provider rejected request'}}));`);
    const config = { executable: process.execPath, library: root }, signal = new AbortController().signal, progress = [], commands = [];
    const start = (exe, args, options) => { assert.equal(options.shell, false); assert.equal(options.env.PI_CODING_AGENT_DIR, undefined); assert.equal(options.env.DOCFOO_AGENT_DIR, path.join(root, '.agent')); commands.push(args); return spawnOwnedProcess(exe, [file, ...args], options.env, options.cwd); };
    const query = 'a "quoted" query & $(not a shell command)';
    const result = await invokeDocfoo(config, ['kg', '--query', query], { signal, command: 'kg.query', progress: text => progress.push(text) }, start);
    assert.equal(result.text, '知識'); assert.equal(result.args.at(-1), query); assert.equal(commands.length, 1); assert.ok(progress.some(text => text.includes('progress')));
    await assert.rejects(invokeDocfoo(config, ['ERROR'], { signal, command: 'kg.query', progress: () => {} }, start), /Provider rejected/);
    await assert.rejects(invokeDocfoo(config, ['BADJSON'], { signal, command: 'kg.query', progress: () => {} }, start), /did not return JSON/);
    await assert.rejects(invokeDocfoo(config, ['WRONG'], { signal, command: 'kg.query', progress: () => {} }, start), /Unsupported/);
    const controller = new AbortController(); let descendant = 0, began; const ready = new Promise(resolve => { began = resolve; });
    const waiting = invokeDocfoo(config, ['WAIT'], { signal: controller.signal, command: 'kg.query', progress: text => { const found = /DESCENDANT=(\d+)/.exec(text); if(found){descendant=Number(found[1]);began();} } }, start);
    const outcome = waiting.catch(error => error); const timer = setTimeout(() => controller.abort(), 5000);
    try { await Promise.race([ready, outcome.then(() => { throw new Error('Fake CLI exited before its child started.'); })]); controller.abort(); assert.match((await outcome).message, /stopped/);
      let alive = true; for(let i=0;i<50&&alive;i++){try{process.kill(descendant,0);await new Promise(resolve=>setTimeout(resolve,20));}catch{alive=false;}}
      assert.equal(alive,false,'DocFoo cancellation left a descendant running');
    } finally { clearTimeout(timer);controller.abort();await outcome; }
  } finally { await closeStores(root);rmSync(root, { recursive: true, force: true }); }
});

test('actual scan error messages are returned intact except for configured credentials', async()=>{
  const root=mkdtempSync(path.join(tmpdir(),'docfoo-error-redaction-'));
  try{
    const file=path.join(root,'error.cjs'),secret='private-provider-key-0123456789';
    writeFileSync(file,`console.log(JSON.stringify({ok:true,schema:'docfoo.cli/1',command:'scan',data:{partial:true,cancelled:false,failedPage:1,message:'HTTP 400 MissingSessionID\\nProvider rejected credential '+process.env.FIXTURE_KEY+'\\nEND_OF_ACTUAL_ERROR'}}));`);
    const start=(exe,args,options)=>spawn(exe,[file,...args],options);
    const data=await invokeDocfoo({executable:process.execPath,library:root,env:{FIXTURE_KEY:secret},secrets:[secret]},['scan','fixture.pdf'],{signal:new AbortController().signal,command:'scan',progress:()=>{}},start);
    const error=docfooScanError(data);assert.ok(error.message.includes('MissingSessionID'));assert.ok(error.message.includes('END_OF_ACTUAL_ERROR'));assert.ok(error.message.includes('[redacted]'));assert.ok(!error.message.includes(secret));
  }finally{await closeStores(root);rmSync(root,{recursive:true,force:true});}
});

test('scopes and returned graph identities are strictly checked', () => {
  assert.equal(docfooScope(' paper/ml/ '), 'paper/ml'); assert.equal(docfooScope(''), '');
  for (const scope of ['../x', 'paper\\x', 'C:x', '/x', 'x//y', 'x/./y', '\u0000']) assert.throws(() => docfooScope(scope));
  assert.throws(() => docfooResult({ scope: 'other', answer_markdown: 'Wrong KG' }, 'paper'), /invalid graph/);
  const result=docfooResult({scope:'paper',answer_markdown:'bad citation',citations:[{file:'other/content.md',line_start:1,line_end:2}],figures:[{path:'other/assets/f.png'}]},'paper');assert.equal(result.citations.length,0);assert.equal(result.figures.length,0);
});

test('query text cannot become CLI flags; scan destinations do not silently change', () => fixture(async ({docfoo,setHandler,library}) => {
  await docfoo.selectGraph('paper');const calls=[];
  setHandler(async(_config,args)=>{calls.push(args);return {scope:'paper',answer_markdown:'Literal query only',model:'m'};});
  await docfoo.query('--index --scope other');
  assert.equal(calls[0][1],'--query=--index --scope other');assert.deepEqual(calls[0].slice(-2),['--scope','paper']);
  assert.throws(()=>docfoo.scan(path.join(library,'resources/paper/assets/f.png'),'日本語'),/silent path renaming/);
}));
