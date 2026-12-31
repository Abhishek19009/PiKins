import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,readdirSync,rmSync,existsSync,symlinkSync,createWriteStream} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {pipeline} from 'node:stream/promises';
import {DatabaseSync} from 'node:sqlite';
import yazl from 'yazl';
import {Store,closeStores,failWrites} from './profile-fixture.mjs';
import {Docfoo} from '../dist/main/docfoo/docfoo.js';
import {importRelative,DOCFOO_GRAPH_COLUMNS} from '../dist/main/docfoo/docfoo-import.js';

async function zip(file,entries){
  const archive=new yazl.ZipFile(),writing=pipeline(archive.outputStream,createWriteStream(file));
  for(const [name,content,options] of entries)name.endsWith('/')?archive.addEmptyDirectory(name,options):archive.addBuffer(Buffer.isBuffer(content)?content:Buffer.from(content),name,options);
  archive.end();await writing;return file;
}
const resource=(name='Vet Books')=>[['manifest.json',JSON.stringify({app:'docfoo',kind:'resource',name})],['content.md','# Veterinary medicine\n\n![Figure](assets/figure.png)'],['assets/figure.png','native figure bytes']];
function graph(root,scope='',version='8'){
  const file=path.join(root,'fixture.sqlite');rmSync(file,{force:true});const db=new DatabaseSync(file);
  try{db.exec(`CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT);INSERT INTO meta VALUES('schema_version','${version}');`);
    for(const [table,columns] of Object.entries(DOCFOO_GRAPH_COLUMNS))db.exec(table.endsWith('_fts')?`CREATE VIRTUAL TABLE ${table} USING fts5(tokens)`:`CREATE TABLE ${table}(${columns.split(',').map(column=>`"${column}" TEXT`).join(',')})`);
    const sources=Array.isArray(scope)?scope:[`${scope?scope+'/':''}content.md`];
    for(const [index,source] of sources.entries())db.prepare('INSERT INTO sections(title,text,source_doc,start_line,end_line) VALUES(?,?,?,?,?)').run(`Evidence ${index}`,'Graph evidence',source,1,3);
  }finally{db.close();}return readFileSync(file);
}
const graphEntries=(bytes,rel='Vet Books')=>[['manifest.json',JSON.stringify({app:'docfoo',kind:'kg',rel,name:'Vet Books'})],['graph.sqlite',bytes]];
const corpus=[['Book A/',''],['Book A/content.md','# Book A'],['Book A/assets/figure.png','figure'],['Book A/ocr_cache.jsonl','cache data'],['Book B/Volume 1/content.md','# Book B volume 1'],['Book B/Volume 2/content.md','# Book B volume 2'],['Book B/Volume 2/assets/tables/table.png','table']];
async function fixture(fn){
  const root=mkdtempSync(path.join(tmpdir(),'docfoo-import-')),library=path.join(root,'library'),store=new Store(root);
  mkdirSync(path.join(library,'resources'),{recursive:true});mkdirSync(path.join(library,'graphs'));
  Object.assign(store.data.docfoo,{executable:process.execPath,library});await store.save();
  const calls=[];let metadataError=false,queryResponse;
  const tree=(parent='')=>readdirSync(path.join(library,'resources',parent),{withFileTypes:true}).map(entry=>{const rel=[parent,entry.name].filter(Boolean).join('/');return {kind:entry.isDirectory()?'dir':/\.(md|markdown)$/i.test(entry.name)?'md':'image',rel,children:entry.isDirectory()?tree(rel):[]};});
  const built=()=>{const values=[];if(existsSync(path.join(library,'graphs/top-level.sqlite')))values.push('');const walk=(folder,scope='')=>{for(const item of readdirSync(folder,{withFileTypes:true}))if(item.isDirectory()){const rel=[scope,item.name].filter(Boolean).join('/'),dir=path.join(folder,item.name);if(existsSync(path.join(dir,'graph.sqlite')))values.push(rel);walk(dir,rel);}};walk(path.join(library,'graphs'));return values;};
  const docfoo=new Docfoo(store,()=>{},async(_config,args)=>{calls.push(args);if(metadataError)throw new Error('metadata unavailable');if(args[1]==='--status')return {built:built()};if(args[0]==='resources')return {tree:tree()};if(args[0]==='setup')return {ready:true,missing:[]};if(args[1]?.startsWith('--query=')&&queryResponse)return queryResponse;return {};});
  try{await docfoo.init();await docfoo.refresh();calls.length=0;await fn({root,library,store,docfoo,calls,metadataFails:()=>{metadataError=true;},answerWith:value=>{queryResponse=value;}});}
  finally{await docfoo.shutdown();await closeStores(root);rmSync(root,{recursive:true,force:true});}
}
const noStages=library=>assert.equal(readdirSync(library).some(name=>name.startsWith('.docfoo-import-')),false);

test('flat exported collection imports without model calls, preserves figures and persists using the ZIP name',()=>fixture(async({root,library,store,docfoo,calls})=>{
  const input=await zip(path.join(root,'Vet Books.zip'),resource('Different manifest label'));
  assert.equal(await docfoo.importArchive(input,'resource'),'Vet Books');
  assert.match(readFileSync(path.join(library,'resources/Vet Books/content.md'),'utf8'),/Veterinary/);
  assert.equal(readFileSync(path.join(library,'resources/Vet Books/assets/figure.png'),'utf8'),'native figure bytes');
  assert.equal(existsSync(path.join(library,'resources/Vet Books/manifest.json')),false);
  assert.equal(store.data.docfoo.scope,null);assert.equal(store.data.docfoo.collections['Vet Books'].needsPreparation,true);
  assert.deepEqual(docfoo.snapshot().collections.find(item=>item.scope==='Vet Books'),{scope:'Vet Books',name:'Vet Books',documents:1,searchable:false,needsPreparation:true});
  assert.equal(calls.some(args=>args[0]==='scan'||args.includes('--index')||args[0]==='model'),false);
  assert.match(docfoo.snapshot().work.message,/one graph for the whole collection.*no model calls/);
  assert.equal(new Store(root).data.docfoo.collections['Vet Books'].name,'Vet Books');noStages(library);
}));

for(const wrapped of [false,true])test(`recursive collection ${wrapped?'with':'without'} an enclosing folder imports as ONE collection with all book folders intact`,()=>fixture(async({root,library,store,docfoo})=>{
  const entries=wrapped?[['Vet Books/',''],...corpus.map(([name,bytes])=>[`Vet Books/${name}`,bytes])]:corpus;
  const input=await zip(path.join(root,wrapped?'arbitrary-download-name.zip':'Vet Books.zip'),entries);
  assert.equal(await docfoo.importArchive(input,'resource'),'Vet Books');
  for(const [name,bytes] of corpus)if(!name.endsWith('/'))assert.equal(readFileSync(path.join(library,'resources/Vet Books',name),'utf8'),bytes);
  assert.equal(existsSync(path.join(library,'resources/Vet Books/Vet Books')),false);
  assert.equal(store.data.docfoo.scope,null);
  assert.deepEqual(docfoo.snapshot().collections.filter(item=>item.scope!=='').map(item=>[item.scope,item.documents]),[['Vet Books',3]]);
  assert.deepEqual(docfoo.snapshot().graphs,[]);noStages(library);
}));

test('implicit ZIP folders and late explicit directory entries work; OS metadata does not become the collection wrapper',()=>fixture(async({root,library,docfoo})=>{
  const input=await zip(path.join(root,'download.zip'),[['Vet Books/A/content.md','# A'],['Vet Books/B/content.md','# B'],['Vet Books/',''],['Vet Books/A/',''],['__MACOSX/._Vet Books','metadata'],['.DS_Store','metadata']]);
  assert.equal(await docfoo.importArchive(input,'resource'),'Vet Books');
  assert.equal(existsSync(path.join(library,'resources/Vet Books/A/content.md')),true);assert.equal(existsSync(path.join(library,'resources/Vet Books/.DS_Store')),false);
}));

test('duplicate collections become separate copies, including case-insensitive collisions',()=>fixture(async({root,library,docfoo})=>{
  const input=await zip(path.join(root,'Vet Books.zip'),resource());await docfoo.importArchive(input,'resource');
  assert.equal(await docfoo.importArchive(input,'resource'),'Vet Books (2)');
  assert.equal(await docfoo.importArchive(await zip(path.join(root,'vet books.zip'),resource()),'resource'),'vet books (3)');
  assert.match(readFileSync(path.join(library,'resources/Vet Books/content.md'),'utf8'),/Veterinary/);
}));

for(const wrapped of [false,true])test(`one aggregate graph ${wrapped?'with':'without'} a wrapper uses the collection name and leaves graph-relative book paths unchanged`,()=>fixture(async({root,library,store,docfoo})=>{
  const sources=['Book A/content.md','Book B/Volume 1/content.md','Book B/Volume 2/content.md'],bytes=graph(root,sources);
  const entries=wrapped?[['Vet Books/',''],['Vet Books/graph.sqlite',bytes],['Vet Books/graph.sqlite-wal',Buffer.alloc(0)],['Vet Books/graph.sqlite-shm',Buffer.alloc(32768,7)]]:[['graph.sqlite',bytes]];
  const input=await zip(path.join(root,wrapped?'download_kg.zip':'Vet Books.zip'),entries);
  assert.equal(await docfoo.importArchive(input,'kg'),'Vet Books');assert.equal(store.data.docfoo.scope,'Vet Books');
  assert.deepEqual(docfoo.snapshot().graphs,['Vet Books']);assert.equal(docfoo.snapshot().collections.find(item=>item.scope==='Vet Books').searchable,true);
  const file=path.join(library,'graphs/Vet Books/graph.sqlite'),db=new DatabaseSync(file,{readOnly:true});
  try{assert.deepEqual(db.prepare('SELECT source_doc FROM sections ORDER BY title').all().map(row=>row.source_doc),sources);}finally{db.close();}
  assert.deepEqual(readdirSync(path.dirname(file)),['graph.sqlite']);
  assert.match(docfoo.snapshot().work.message,/single graph covers the whole collection/);
  await assert.rejects(docfoo.importArchive(input,'kg'),/already exists/);assert.deepEqual(readFileSync(file),bytes);noStages(library);
}));

test('manifest graph exports are still accepted, but ZIP name rather than manifest rel chooses the collection',()=>fixture(async({root,store,docfoo})=>{
  await docfoo.importArchive(await zip(path.join(root,'Vet Books.zip'),graphEntries(graph(root,'Book A'),'Old folder')),'kg');
  assert.equal(store.data.docfoo.scope,'Vet Books');assert.equal(store.data.docfoo.collections['Vet Books'].name,'Vet Books');
}));

for(const graphFirst of [false,true])test(`collection + aggregate graph pair attach to the same scope, ${graphFirst?'graph':'collection'} imported first`,()=>fixture(async({root,library,store,docfoo})=>{
  const collection=await zip(path.join(root,'corpus.zip'),[['Vet Books/',''],...corpus.map(([name,bytes])=>[`Vet Books/${name}`,bytes])]);
  const aggregate=await zip(path.join(root,'aggregate.zip'),[['Vet Books/graph.sqlite',graph(root,['Book A/content.md','Book B/Volume 1/content.md'])]]);
  for(const [file,kind] of graphFirst?[[aggregate,'kg'],[collection,'resource']]:[[collection,'resource'],[aggregate,'kg']])assert.equal(await docfoo.importArchive(file,kind),'Vet Books');
  assert.equal(store.data.docfoo.scope,'Vet Books');assert.equal(store.data.docfoo.collections['Vet Books'].needsPreparation,false);
  assert.equal(docfoo.snapshot().collections.find(item=>item.scope==='Vet Books').documents,3);
  assert.equal(existsSync(path.join(library,'resources/Vet Books (2)')),false);
  assert.deepEqual(docfoo.snapshot().graphs,['Vet Books']);
}));

test('one question uses the aggregate collection graph and its citation opens the original nested book',()=>fixture(async({root,docfoo,calls,answerWith})=>{
  await docfoo.importArchive(await zip(path.join(root,'Vet Books.zip'),corpus),'resource');
  await docfoo.importArchive(await zip(path.join(root,'prepared.zip'),[['Vet Books/graph.sqlite',graph(root,['Book A/content.md','Book B/Volume 1/content.md'])]]),'kg');
  answerWith({scope:'Vet Books',answer_markdown:'From the imported books.',model:'offline',citations:[{file:'Vet Books/Book A/content.md',line_start:1,line_end:1}]});
  assert.equal(await docfoo.query('What do these books say?'),'From the imported books.');
  const query=docfoo.messages().find(item=>item.role==='assistant'),source=await docfoo.source(query.docfooQueryId,0);
  assert.equal(source.file,'Vet Books/Book A/content.md');assert.equal(source.markdown,'# Book A');
  const request=calls.find(args=>args[1]?.startsWith('--query='));assert.equal(request[request.indexOf('--scope')+1],'Vet Books');
  assert.equal(calls.some(args=>args[0]==='scan'||args.includes('--index')),false);
}));

test('adding a collection dirties an existing all-documents graph without switching it',()=>fixture(async({root,library,store,docfoo})=>{
  writeFileSync(path.join(library,'graphs/top-level.sqlite'),graph(root));await docfoo.refresh();await docfoo.selectGraph('');
  await docfoo.importArchive(await zip(path.join(root,'Vet Books.zip'),resource()),'resource');
  assert.equal(store.data.docfoo.scope,'');assert.equal(store.data.docfoo.collections[''].needsPreparation,true);
}));

test('WAL-backed graph imports include committed WAL data in one standalone database',()=>fixture(async({root,library,docfoo})=>{
  graph(root);const source=path.join(root,'fixture.sqlite'),db=new DatabaseSync(source);let input;
  try{db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; INSERT INTO source_hashes(doc,hash) VALUES('Book A/content.md','committed-only-in-WAL');");
    assert.ok(readFileSync(source+'-wal').length>32);
    input=await zip(path.join(root,'Vet Books.zip'),[['graph.sqlite',readFileSync(source)],['graph.sqlite-wal',readFileSync(source+'-wal')],['graph.sqlite-shm',Buffer.alloc(32768,9)]]);
  }finally{db.close();}
  await docfoo.importArchive(input,'kg');const published=path.join(library,'graphs/Vet Books/graph.sqlite'),snapshot=new DatabaseSync(published,{readOnly:true});
  try{assert.equal(snapshot.prepare('SELECT hash FROM source_hashes').get().hash,'committed-only-in-WAL');assert.equal(snapshot.prepare('PRAGMA quick_check').get().quick_check,'ok');}finally{snapshot.close();}
  assert.deepEqual(readdirSync(path.dirname(published)),['graph.sqlite']);
}));

test('wrong kinds, empty/no-Markdown archives, multiple graphs, incompatible databases and unsafe source paths never install',()=>fixture(async({root,library,docfoo,store})=>{
  const inputs=[
    [resource(),'kg'],[graphEntries(graph(root)),'resource'],
    [[['manifest.json','{}'],['content.md','text']],'resource'],
    [[['manifest.json',JSON.stringify({app:'docfoo',kind:'resource'})]],'resource'],
    [[['book.pdf','PDF only']],'resource'],[[['Empty/','']],'resource'],
    [[['graph.json','{}']],'kg'],[[['A/graph.sqlite',graph(root)],['B/graph.sqlite',graph(root)]],'kg'],
    [[['graph.sqlite',Buffer.from('not sqlite')]],'kg'],[graphEntries(graph(root,'','7')),'kg'],
    [graphEntries(graph(root,'../Different')),'kg'],
    [[['graph.sqlite',graph(root)],['graph.sqlite-wal','invalid WAL']],'kg'],
    [[['graph.sqlite',graph(root)],['graph.sqlite-journal','unfinished journal']],'kg'],
  ];
  for(const [entries,kind] of inputs){await assert.rejects(docfoo.importArchive(await zip(path.join(root,'bad.zip'),entries),kind));assert.equal(store.data.docfoo.scope,null);assert.deepEqual(readdirSync(path.join(library,'resources')),[]);noStages(library);}
}));

test('path traversal, aliases, links, file/directory clashes, CRC corruption and quota abuse remain rejected',()=>fixture(async({root,docfoo,library})=>{
  for(const name of ['../escape','/absolute','a\\b','C:evil','assets/CON','assets/figure.','assets//x','assets/x\u0000'])assert.throws(()=>importRelative(name));
  for(const extra of [[['CONTENT.md','duplicate']],[['assets/link','link',{mode:0o120777}]],[['assets/CON','reserved']],[['assets/figure.png/file','file-parent']],[['assets/',''],['ASSETS/other.png','case alias']],[['content.md/','dir-file clash']]])await assert.rejects(docfoo.importArchive(await zip(path.join(root,'bad.zip'),[...resource(),...extra]),'resource'));
  const traversal=await zip(path.join(root,'traversal.zip'),[['safe/xx/content.md','# No']]);writeFileSync(traversal,Buffer.from(readFileSync(traversal).toString('latin1').replaceAll('safe/xx/content.md','safe/../content.md'),'latin1'));
  await assert.rejects(docfoo.importArchive(traversal,'resource'));
  const corrupt=await zip(path.join(root,'crc.zip'),[['content.md','UNIQUE_CORRUPT_MARKER',{compress:false}]]);
  const bytes=readFileSync(corrupt);bytes[bytes.indexOf('UNIQUE_CORRUPT_MARKER')]^=1;writeFileSync(corrupt,bytes);await assert.rejects(docfoo.importArchive(corrupt,'resource'),/corrupt/);
  const quota=await zip(path.join(root,'quota.zip'),resource()),raw=readFileSync(quota),central=raw.indexOf(Buffer.from('504b0102','hex'));raw.writeUInt32LE(513*1024*1024,central+24);writeFileSync(quota,raw);await assert.rejects(docfoo.importArchive(quota,'resource'),/expansion/);
  assert.deepEqual(readdirSync(path.join(library,'resources')),[]);noStages(library);
}));

test('destination links cannot redirect collection writes outside the library',()=>fixture(async({root,library,docfoo})=>{
  rmSync(path.join(library,'resources'),{recursive:true});const outside=path.join(root,'outside');mkdirSync(outside);
  try{symlinkSync(outside,path.join(library,'resources'),'junction');}catch(error){if(error.code==='EPERM')return;throw error;}
  await assert.rejects(docfoo.importArchive(await zip(path.join(root,'Vet Books.zip'),resource()),'resource'),/link/);assert.deepEqual(readdirSync(outside),[]);
}));

test('stopping an import waits for worker cleanup and leaves selections and existing files untouched',()=>fixture(async({root,library,docfoo,store})=>{
  const input=await zip(path.join(root,'Vet Books.zip'),resource()),pending=docfoo.importArchive(input,'resource');
  await assert.rejects(docfoo.importArchive(input,'resource'),/finish/);docfoo.cancel();await assert.rejects(pending,/stopped|aborted/);
  assert.equal(docfoo.busy,false);assert.equal(store.data.docfoo.scope,null);assert.deepEqual(readdirSync(path.join(library,'resources')),[]);noStages(library);
}));

test('profile failure rolls back the new corpus, while inventory failure retains a saved import',()=>fixture(async({root,library,store,docfoo,metadataFails})=>{
  const input=await zip(path.join(root,'Vet Books.zip'),corpus),repair=failWrites(store);
  try{await assert.rejects(docfoo.importArchive(input,'resource'),/denied/);}finally{repair();}
  assert.deepEqual(readdirSync(path.join(library,'resources')),[]);assert.equal(store.data.docfoo.collections['Vet Books'],undefined);noStages(library);
  metadataFails();assert.equal(await docfoo.importArchive(input,'resource'),'Vet Books');
  assert.equal(existsSync(path.join(library,'resources/Vet Books/Book A/content.md')),true);assert.match(docfoo.snapshot().error,/Imported successfully/);assert.equal(docfoo.snapshot().work.status,'done');
}));
