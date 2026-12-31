import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,truncateSync,rmSync,symlinkSync,renameSync} from 'node:fs';
import {open} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createReadToolDefinition,DEFAULT_MAX_BYTES} from '@earendil-works/pi-coding-agent';
import {readTextPage,readBoundedFile,readEditText,scanTextFile,FILE_READ_CHUNK_BYTES} from '../dist/main/workspace/workspace-read.js';
import {workspaceTools} from '../dist/main/workspace/workspace.js';
import {WorkspaceAccess} from '../dist/main/workspace/workspace-access.js';
import {ProjectTasks} from '../dist/main/workspace/project-tasks.js';
import {searchFiles} from '../dist/main/workspace/workspace-search.js';

async function fixture(run){
  const root=mkdtempSync(path.join(tmpdir(),'pikins-paged-files-')),tasks=new ProjectTasks(),bot={id:'file-tools',workspace:root};
  const approvals={request:async()=>{throw new Error('Unexpected external approval');}},tools=workspaceTools(bot,approvals,undefined,tasks);
  const invoke=(name,args,signal)=>tools.find(tool=>tool.name===name).execute('fixture',args,signal??new AbortController().signal,()=>{});
  try{await run({root,bot,tasks,approvals,invoke});}finally{await tasks.shutdown();rmSync(root,{recursive:true,force:true});}
}
const body=result=>result.content.find(part=>part.type==='text')?.text??'';

test('bounded text pages match native Pi output and exact counts at line/byte/Unicode boundaries',()=>fixture(async({root})=>{
  const cases=[['',{}],['one',{}],['one\n',{}],['one\n',{limit:1}],['one\n',{offset:2}],['汉🙂\r\nnext\n',{offset:1,limit:1}],['汉🙂\r\nnext\n',{offset:2}],['x\n'.repeat(2000),{}],['x\n'.repeat(2001),{}],['x\n'.repeat(4000),{offset:1999,limit:8}],['a'.repeat(1000)+'\n'.repeat(2)+('b'.repeat(1000)+'\n').repeat(100),{}],['汉🙂'.repeat(100)+'\n'+('b'.repeat(700)+'\n').repeat(100),{limit:80}],['a\n'.repeat(2000)+'\n\nlast',{}],['a'.repeat(40001)+'\n'+'🙂'.repeat(3000),{}],['a'.repeat(40000)+'\n'+'汉'.repeat(4000),{}]];
  const native=createReadToolDefinition(root);
  for(const [content,args] of cases){const file=path.join(root,'source.txt');writeFileSync(file,content);
    const expected=await native.execute('native',{path:file,...args},new AbortController().signal),actual=await readTextPage(file,args);
    assert.equal(body(actual),body(expected),JSON.stringify({bytes:Buffer.byteLength(content),args}));assert.equal(actual.details.totalLines,content.split('\n').length);
  }
}));

test('large files are readable by default but only a bounded page enters model context',()=>fixture(async({root,invoke})=>{
  const source=Array.from({length:100000},(_,i)=>`LINE_${i+1}`).join('\n');writeFileSync(path.join(root,'large.txt'),source);
  const first=await invoke('read_file',{path:'large.txt'});assert.equal(first.details.failed,undefined);assert.equal(first.details.totalLines,100000);
  assert.match(body(first),/Showing lines 1-2000 of 100000.*offset=2001/);assert.ok(Buffer.byteLength(body(first))<DEFAULT_MAX_BYTES+200);
  const tail=await invoke('read_file',{path:'large.txt',offset:99999,limit:2});assert.equal(body(tail),'LINE_99999\nLINE_100000');
}));

test('a giant single line gets an actionable notice without a giant line buffer',()=>fixture(async({root})=>{
  const file=path.join(root,'line.txt');writeFileSync(file,'汉🙂'.repeat(300000)+'\nend');
  let largest=0;await scanTextFile(file,line=>{largest=Math.max(largest,Buffer.byteLength(line.prefix));});assert.ok(largest<=DEFAULT_MAX_BYTES+1);
  const result=await readTextPage(file,{});assert.match(body(result),/Line 1.*exceeds 50.0KB limit/);assert.equal(result.details.totalLines,2);assert.ok(body(result).length<300);
}));

test('chunked text reading never requests an input buffer larger than the fixed chunk budget',()=>fixture(async({root})=>{
  const file=path.join(root,'stream.txt');writeFileSync(file,('hello\n').repeat(200000));
  const handle=await open(file,'r'),proto=Object.getPrototypeOf(handle),original=proto.read,sizes=[];
  proto.read=function(buffer,...args){sizes.push(buffer.length);return original.call(this,buffer,...args);};
  try{await readTextPage(file,{limit:3});assert.ok(sizes.length>20);assert.ok(sizes.every(size=>size<=FILE_READ_CHUNK_BYTES));}
  finally{proto.read=original;await handle.close();}
}));

test('small edit/image reads stay allocation-bounded when a checked file grows before the read',()=>fixture(async({root})=>{
  const file=path.join(root,'growing.txt');writeFileSync(file,'before');let checks=0;
  const handle=await open(file,'r'),proto=Object.getPrototypeOf(handle),original=proto.read,sizes=[];
  proto.read=function(buffer,...args){sizes.push(buffer.length);return original.call(this,buffer,...args);};
  try{await assert.rejects(readBoundedFile(file,200000,{validate(){if(++checks===2)truncateSync(file,32*1024*1024);}}),/grew|changed/);assert.ok(sizes.every(size=>size<=200001));}
  finally{proto.read=original;await handle.close();}
}));

test('changed files and swapped final links fail rather than returning a mixed or unauthorized page',()=>fixture(async({root})=>{
  const file=path.join(root,'change.txt');writeFileSync(file,'before\nafter');let changed=false;
  await assert.rejects(scanTextFile(file,()=>{if(!changed){changed=true;writeFileSync(file,'REPLACEMENT');}}),/changed/);
  writeFileSync(file,'original');const other=path.join(root,'other.txt');writeFileSync(other,'different');let checks=0;
  await assert.rejects(readBoundedFile(file,200000,{validate(){if(++checks===2){renameSync(file,path.join(root,'old.txt'));renameSync(other,file);}}}),/changed/);
}));

test('binary, nonregular, oversized edit inputs and beyond-EOF offsets are rejected',()=>fixture(async({root,invoke})=>{
  writeFileSync(path.join(root,'binary'),Buffer.from([1,0,2]));writeFileSync(path.join(root,'large-edit.txt'),'x'.repeat(200001));
  assert.match(body(await invoke('read_file',{path:'binary'})),/not UTF-8/);assert.match(body(await invoke('read_file',{path:'.'})),/regular file/);
  await assert.rejects(readEditText(path.join(root,'large-edit.txt')),/too large/);
  writeFileSync(path.join(root,'short.txt'),'a\nb');assert.match(body(await invoke('read_file',{path:'short.txt',offset:3})),/beyond end.*2 lines total/);
}));

test('streaming scans yield to cancellation without returning partial content as complete',()=>fixture(async({root})=>{
  const file=path.join(root,'cancel.txt');writeFileSync(file,('data\n').repeat(200000));const controller=new AbortController();
  const reading=readTextPage(file,{}, {signal:controller.signal});setImmediate(()=>controller.abort());await assert.rejects(reading,/abort/i);
}));

test('Pi image reads retain attachments/model-awareness and bounded input policies',()=>fixture(async({root,invoke})=>{
  const png=readFileSync(new URL('../build/icon.png',import.meta.url));writeFileSync(path.join(root,'pixel.png'),png);
  const image=await invoke('read_file',{path:'pixel.png'});assert.equal(image.details?.failed,undefined);assert.ok(image.content.some(part=>part.type==='image'));assert.match(body(image),/Read image file/);
  const oversized=Buffer.from(png);oversized.writeUInt32BE(100000,16);writeFileSync(path.join(root,'oversized.png'),oversized);
  assert.match(body(await invoke('read_file',{path:'oversized.png'})),/dimensions.*large/);
  const big=path.join(root,'large.png');writeFileSync(big,png);truncateSync(big,10000001);assert.match(body(await invoke('read_file',{path:'large.png'})),/too large/);
}));

test('list_files uses native sorting, dotfiles, directory suffixes and configurable bounded output',()=>fixture(async({root,invoke})=>{
  writeFileSync(path.join(root,'z.txt'),'');writeFileSync(path.join(root,'.hidden'),'');mkdirSync(path.join(root,'folder'));
  const result=await invoke('list_files',{});assert.equal(body(result),'.hidden\nfolder/\nz.txt');
  assert.match(body(await invoke('list_files',{limit:1})),/\.hidden.*entries limit/s);
}));

test('native search finds large files and supports regex, literal compatibility, case, glob and context',()=>fixture(async({root,invoke})=>{
  writeFileSync(path.join(root,'large.ts'),'prefix\n'+'padding\n'.repeat(40000)+'TARGET_42\nafter');writeFileSync(path.join(root,'other.txt'),'target_17\na.b\naxb');
  const large=await invoke('search_files',{pattern:'TARGET_[0-9]+',glob:'*.ts',context:1});assert.equal(large.details.failed,undefined);assert.match(body(large),/large.ts:40002: TARGET_42/);assert.match(body(large),/large.ts-40003- after/);
  const insensitive=await invoke('search_files',{pattern:'TARGET_\\d+',ignoreCase:true});assert.match(body(insensitive),/other.txt:1: target_17/);
  const legacy=await invoke('search_files',{query:'a.b'});assert.match(body(legacy),/other.txt:2: a.b/);assert.doesNotMatch(body(legacy),/axb/);
  const regex=await invoke('search_files',{pattern:'a.b'});assert.match(body(regex),/other.txt:3: axb/);
}));

test('normal Windows CRLF matches are not mislabelled as truncated',()=>fixture(async({root,invoke})=>{
  writeFileSync(path.join(root,'windows.txt'),'TARGET\r\nnext\r\n');
  const result=await invoke('search_files',{query:'TARGET'});assert.equal(result.details.failed,undefined);assert.equal(body(result),'windows.txt:1: TARGET');
}));

test('search/find honor local ignore rules while keeping explicit direct-file reads available',()=>fixture(async({root,invoke})=>{
  writeFileSync(path.join(root,'.gitignore'),'ignored.txt\n');writeFileSync(path.join(root,'.ignore'),'also.txt\n');
  for(const file of ['ignored.txt','also.txt','visible.txt','.dot.txt'])writeFileSync(path.join(root,file),'NEEDLE');
  const search=await invoke('search_files',{query:'NEEDLE'});assert.equal(search.details.failed,undefined);assert.match(body(search),/visible.txt/);assert.match(body(search),/\.dot.txt/);assert.doesNotMatch(body(search),/ignored.txt|also.txt/);
  const files=await invoke('find_files',{pattern:'*.txt'});assert.equal(files.details.failed,undefined);assert.match(body(files),/visible.txt/);assert.doesNotMatch(body(files),/ignored.txt|also.txt/);
  assert.equal(body(await invoke('read_file',{path:'ignored.txt'})),'NEEDLE');
}));

test('long matching lines and output quotas produce explicit notices with verified cleanup',()=>fixture(async({root,invoke,tasks})=>{
  writeFileSync(path.join(root,'long.txt'),'NEEDLE'+'x'.repeat(100000)+'\n'+'NEEDLE\n'.repeat(200));
  const result=await invoke('search_files',{query:'NEEDLE',limit:2});assert.equal(result.details.failed,undefined);assert.match(body(result),/truncated/);assert.match(body(result),/matches limit reached/);assert.ok(Buffer.byteLength(body(result))<DEFAULT_MAX_BYTES+300);assert.equal(tasks.busy,false);
  const files=await invoke('find_files',{pattern:'*.txt',limit:1});assert.match(body(files),/results limit reached/);assert.equal(tasks.busy,false);
}));

test('changed native match text cannot be published as a verified file hit',()=>fixture(async({root,bot,approvals})=>{
  const file=path.join(root,'changed.txt');writeFileSync(file,'current text');
  const tasks={async runSearch(_args,options){options.onStdout(`${file}\0`+'1:OLD_SECRET\n');return 'Exit 0:\n';}};
  await assert.rejects(searchFiles(new WorkspaceAccess(bot,approvals),tasks,process.env,{query:'SECRET'}),/destination changed/);
}));

test('invalid regex, invalid bounds and cancelled searches fail without unsafe fallback',()=>fixture(async({root,invoke,tasks})=>{
  writeFileSync(path.join(root,'data.txt'),'text');assert.equal((await invoke('search_files',{pattern:'['})).details.failed,true);
  assert.equal((await invoke('search_files',{pattern:'a',query:'b'})).details.failed,true);assert.equal((await invoke('search_files',{query:'text',limit:0})).details.failed,true);
  const controller=new AbortController();controller.abort();assert.equal((await invoke('search_files',{query:'text'},controller.signal)).details.failed,true);assert.equal(tasks.busy,false);
}));

test('Stop during an actual native search verifies cleanup and releases the shared owner',()=>fixture(async({root,invoke,tasks})=>{
  writeFileSync(path.join(root,'stop.txt'),'match\n');const controller=new AbortController(),original=tasks.runSearch.bind(tasks);
  tasks.runSearch=(args,options)=>{const pending=original(args,options);queueMicrotask(()=>controller.abort());return pending;};
  const result=await invoke('search_files',{query:'match'},controller.signal);assert.equal(result.details.failed,true);assert.equal(tasks.busy,false);
}));

test('a failed termination cannot turn output-limit cancellation into a successful search',()=>fixture(async({root,bot,approvals})=>{
  const file=path.join(root,'hit.txt');writeFileSync(file,'match');const access=new WorkspaceAccess(bot,approvals);
  const tasks={async runSearch(_args,options){options.onStdout(`${file}\0`+'1:match\n');throw new Error('Project process termination could not be verified.');}};
  await assert.rejects(searchFiles(access,tasks,process.env,{query:'match',limit:1}),/termination could not be verified/);
}));

test('search cannot expose out-of-root child results or silently follow outside links',()=>fixture(async({root,bot,approvals,invoke})=>{
  const outside=mkdtempSync(path.join(tmpdir(),'pikins-outside-search-'));
  try{writeFileSync(path.join(outside,'private.txt'),'SECRET');try{symlinkSync(outside,path.join(root,'link'),'junction');}catch(error){if(error.code!=='EPERM')throw error;}
    assert.equal(body(await invoke('search_files',{query:'SECRET'})),'No matches.');
    const access=new WorkspaceAccess(bot,approvals),tasks={async runSearch(_args,options){options.onStdout(`${path.join(outside,'private.txt')}\0`+'1:SECRET\n');return 'Exit 0:\n';}};
    await assert.rejects(searchFiles(access,tasks,process.env,{query:'SECRET'}),/destination changed/);
  }finally{rmSync(outside,{recursive:true,force:true});}
}));
