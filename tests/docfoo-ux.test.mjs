import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Marked} from 'marked';
import {collectionFolder} from '../dist/main/docfoo/docfoo.js';
import {docfooProgress,docfooProgressText} from '../dist/main/docfoo/docfoo-progress.js';
import {texText,sourceRanges} from '../dist/renderer/docfoo/docfoo-markdown.js';
import {docfooPopupAction} from '../dist/renderer/docfoo/docfoo-comment-popover.js';
import {docfooErrorSummary,docfooWorkSummary,docfooStudyStatus} from '../dist/shared/docfoo/docfoo-ux.js';

test('space feedback is concise without mutating the complete diagnostic',()=>{
  const error="Error invoking remote method 'app:action': Error: MissingSessionID\n"+'diagnostic '.repeat(100)+'ERROR_END';
  const work={status:'failed',phase:'reading',message:error};
  assert.equal(docfooErrorSummary(error),'MissingSessionID');assert.equal(docfooWorkSummary(work),'MissingSessionID');assert.equal(work.message,error);
  assert.ok(docfooErrorSummary('x'.repeat(1000)).length<=120);assert.equal(docfooErrorSummary('Error: \n'),'DocFoo could not finish this action.');
  assert.equal(docfooWorkSummary({status:'done',phase:'imported',importKind:'kg',message:'verbose graph help'}),'Graph imported and in use.');
  assert.equal(docfooWorkSummary({status:'done',phase:'imported',importKind:'resource',message:'verbose ZIP help'}),'Collection imported.');
  assert.equal(docfooWorkSummary({status:'done',phase:'ready',message:'verbose next steps'}),'Ready for questions.');
  assert.equal(docfooWorkSummary({status:'running',phase:'reading',detail:'Reading · page 2 of 4 · 8 regions',message:'longer description'}),'Reading · page 2 of 4 · 8 regions');
  assert.equal(docfooWorkSummary({status:'queued',phase:'preparing',message:'waiting'}),'Indexing collection · queued');
  assert.equal(docfooWorkSummary({status:'cancelled',phase:'importing',importKind:'resource',message:'stopped'}),'Import stopped.');
});

test('study status reserves visible space for activity and warnings, not idle guidance',()=>{
  const idle={loading:false,working:false,running:0,queued:0,failed:0};
  assert.deepEqual(docfooStudyStatus(idle),{text:'',kind:'idle'});
  assert.deepEqual(docfooStudyStatus({...idle,loading:true}),{text:'Loading study tools…',kind:'busy'});
  assert.deepEqual(docfooStudyStatus({...idle,working:true}),{text:'Updating comments…',kind:'busy'});
  assert.deepEqual(docfooStudyStatus({...idle,running:3,queued:2}),{text:'Responding · 3 active · 2 queued',kind:'busy'});
  assert.deepEqual(docfooStudyStatus({...idle,queued:2}),{text:'Queued · 2',kind:'busy'});
  assert.deepEqual(docfooStudyStatus({...idle,failed:1}),{text:'1 failed · send to retry',kind:'warning'});
  assert.deepEqual(docfooStudyStatus({...idle,warning:'No prepared parent graph'}),{text:'No prepared parent graph',kind:'warning'});
  assert.deepEqual(docfooStudyStatus({...idle,warning:'Selected graph needs preparation',working:true}),{text:'Selected graph needs preparation',kind:'warning'});
});

test('DocFoo collections use a distinct library icon and retain the accessible button label',()=>{
  const html=readFileSync(new URL('../src/renderer/index.html',import.meta.url),'utf8');
  const button=html.match(/<button id="docfoo-browse"[^]*?<\/button>/)[0];
  const workspace=html.match(/<button id="open-workspace"[^]*?<\/button>/)[0];
  assert.match(button,/data-icon="document-library"/);
  assert.match(button,/aria-label="Browse DocFoo collections"/);
  assert.match(button,/title="Browse DocFoo collections"/);
  assert.notEqual(button.match(/<svg[^]*?<\/svg>/)[0],workspace.match(/<svg[^]*?<\/svg>/)[0]);
});

test('collection folders are readable, portable and never opaque UUIDs',()=>{
  for(const name of ['Library','Recipes','School notes','My research'])assert.equal(collectionFolder(name),name);
  for(const name of ['../escape','C:\\unsafe','日本語','CON','PRN.txt','.','a/b','My: docs']){
    const folder=collectionFolder(name);assert.ok(folder);assert.ok(!/[<>:"/\\|?*]/.test(folder));assert.ok(!/^(?:con|prn|aux|nul)(?:\.|$)/i.test(folder));assert.ok(!/[ .]$/.test(folder));assert.ok(folder!=='.'&&folder!=='..');
  }
});

test('released OCR/index events expose pages, batch ranges, totals and real builder phases',()=>{
  let value=docfooProgress('scan: 12 page(s), 2 cached');assert.equal(value.total,12);assert.equal(value.cached,2);
  value=docfooProgress('  rendered 4/12',value);assert.match(docfooProgressText(value),/Rendering · page 4 of 12/);
  value=docfooProgress('  layout p4: 8 regions, 2 figures (cached)',value);assert.equal(value.regions,8);
  value=docfooProgress('  OCR batch pages 4-6',value);assert.match(docfooProgressText(value),/page 4–6 of 12/);
  value=docfooProgress('  p6 OCR ok (2400 chars)',value);assert.equal(value.through,undefined);assert.equal(value.characters,2400);
  value=docfooProgress('  analyzing p6: 2 asset(s)',value);assert.match(value.stage,/Analyzing/);
  assert.equal(docfooProgress('400 provider error, page 8 is not progress',value),undefined);
  value=docfooProgress('indexing 3 document(s), 24 section(s)…',value);assert.equal(value.kind,'index');assert.equal(value.total,24);assert.equal(value.documents,3);
  value=docfooProgress('sync: +1 ~2 -0 =4',value);assert.equal(value.changed,2);
  value=docfooProgress('[5/24] Topic — 8 entities, 3 relations',value);assert.match(docfooProgressText(value),/section 5 of 24 · Topic · 8 entities · 3 relations/);
  for(const phase of ['Indexing with Muse Spark','Everything already indexed — refreshing structure','Grouping topics','Measuring the lexical noise floor']){value=docfooProgress(phase,value);assert.equal(value.stage,phase);}
});

test('multi-document OCR events preserve filename attribution without mixing page totals or stripping KG section counters',()=>{
  let first=docfooProgress('[first.pdf] scan: 12 page(s), 0 cached');assert.equal(first.document,'first.pdf');
  let second=docfooProgress('[second.pdf] scan: 4 page(s), 0 cached',first);assert.equal(second.total,4);assert.equal(second.document,'second.pdf');
  const unknown=docfooProgress('[first.pdf] layout p2: 8 regions, 1 figures',second);assert.equal(unknown.total,undefined);
  first=docfooProgress('[first.pdf] OCR batch pages 2-3',first);assert.match(docfooProgressText(first),/^first.pdf · Reading text · page 2–3 of 12/);
  const index=docfooProgress('[2/9] Topic — 3 entities, 1 relations',second);assert.equal(index.document,undefined);assert.equal(index.total,9);assert.equal(index.current,2);
});

test('OCR text-mode TeX supports nested, escaped and standard emphasis without executing HTML',()=>{
  for(const [text,tag,body] of [[String.raw`\textbf{Bold}`,'strong','Bold'],[String.raw`\\textbf\{Bold\}`,'strong','Bold'],[String.raw`\textit{Italic}`,'em','Italic'],[String.raw`\underline{Underlined}`,'u','Underlined'],[String.raw`\texttt{x < y}`,'code','x < y']])assert.deepEqual(texText(text),{raw:text,body,tag});
  assert.equal(texText(String.raw`\textbf{Nested \textit{emphasis}}`).body,String.raw`Nested \textit{emphasis}`);
  assert.equal(texText(String.raw`\input{arbitrary.tex}`),undefined);assert.equal(texText(String.raw`\textbf{unfinished`),undefined);
});

test('source block positions keep 1-based line citations without changing Markdown semantics',()=>{
  const content='# Source\n\nParagraph with \\[14, 31\\] inline references.\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n```py\nx = 1\n```\n';
  const tokens=new Marked({gfm:true,breaks:false}).lexer(content),ranges=sourceRanges(content,tokens);
  assert.equal(ranges[tokens.findIndex(token=>token.type==='paragraph')].start,3);
  assert.deepEqual(ranges[tokens.findIndex(token=>token.type==='table')],{start:5,end:7});
  assert.deepEqual(ranges[tokens.findIndex(token=>token.type==='code')],{start:9,end:11});
});

test('annotation popup icons keep accessible names without visible button text',()=>{
  const previous=globalThis.document;
  globalThis.document={createElement:tag=>({tagName:tag.toUpperCase(),attributes:new Map(),setAttribute(name,value){this.attributes.set(name,value);}})};
  try{
    for(const [kind,label] of [['edit','Edit note'],['delete','Delete comment'],['attach','Attach note images'],['close','Close study comment popup']]){
      const button=docfooPopupAction(kind,label);
      assert.equal(button.tagName,'BUTTON');assert.equal(button.type,'button');assert.equal(button.textContent,'');
      assert.equal(button.attributes.get('aria-label'),label);assert.equal(button.title,label);
      assert.match(button.className,/head-icon/);assert.match(button.innerHTML,/aria-hidden="true"/);assert.match(button.innerHTML,/<svg[^]*<path d="[^"]+"/);
    }
  }finally{if(previous===undefined)delete globalThis.document;else globalThis.document=previous;}
});
