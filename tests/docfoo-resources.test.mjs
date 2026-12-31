import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Store,closeStores} from './profile-fixture.mjs';
import {Docfoo,docfooResult} from '../dist/main/docfoo/docfoo.js';
import {docfooMarkdownReferences,readDocfooDocument,readDocfooImage,resolveDocfooReference} from '../dist/main/docfoo/docfoo-resources.js';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jMZkAAAAASUVORK5CYII=','base64');
const svg='<?xml version="1.0"?>\n<!-- diagram -->\n<svg xmlns="http://www.w3.org/2000/svg" width="400" height="180" viewBox="0 0 400 180"><rect width="400" height="180" fill="red"/></svg>';
const file=(root,rel,data)=>{const target=path.join(root,rel);mkdirSync(path.dirname(target),{recursive:true});writeFileSync(target,data);};
async function fixture(run){
  const root=mkdtempSync(path.join(tmpdir(),'pikins-docfoo-resources-')),library=path.join(root,'library'),resources=path.join(library,'resources');
  mkdirSync(resources,{recursive:true});
  try{await run({root,library,resources});}finally{await closeStores(root);rmSync(root,{recursive:true,force:true});}
}

test('Markdown token discovery supports reference images, encoded names, nested parentheses and titles, not code or HTML',()=>fixture(({library,resources})=>{
  file(resources,'Book/assets/diagram (cpu).svg',svg);file(resources,'Book/assets/photo.png',png);
  const markdown='# CPU\n\n![Diagram][cpu]\n\n[cpu]: <assets/diagram%20(cpu).svg> "CPU data path"\n\n![Photo](assets/photo.png "title")\n\n[Map][map]\n\n[map]: ../Map.md#course-map\n\n`![Not an image](missing.png)`\n\n```md\n[not a link](secret.md)\n```\n\n<img src="secret.svg">';
  file(resources,'Book/content.md',markdown);
  const document=readDocfooDocument(library,'Book/content.md');
  assert.equal(document.markdown,markdown);
  assert.deepEqual(document.figures.map(({path,href})=>({path,href})),[{path:'Book/assets/diagram (cpu).svg',href:'assets/diagram%20(cpu).svg'},{path:'Book/assets/photo.png',href:'assets/photo.png'}]);
  assert.deepEqual(docfooMarkdownReferences(markdown).map(({kind,href})=>({kind,href})),[{kind:'image',href:'assets/diagram%20(cpu).svg'},{kind:'image',href:'assets/photo.png'},{kind:'link',href:'../Map.md#course-map'}]);
}));

test('SVGs are display-only image data; raster validation and byte limits remain enforced',()=>fixture(({library,resources})=>{
  file(resources,'diagram.svg',svg);file(resources,'photo.png',png);
  assert.deepEqual(readDocfooImage(library,'diagram.svg'),{data:Buffer.from(svg).toString('base64'),mimeType:'image/svg+xml'});
  assert.equal(readDocfooImage(library,'photo.png').mimeType,'image/png');
  file(resources,'disguised.png',svg);assert.throws(()=>readDocfooImage(library,'disguised.png'),/valid PNG/);
  for(const bad of ['<html>Not SVG</html>','<svg/>','<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///secret">]><svg xmlns="http://www.w3.org/2000/svg">&x;</svg>']){
    file(resources,'bad.svg',bad);assert.throws(()=>readDocfooImage(library,'bad.svg'),/valid SVG/);
  }
  file(resources,'huge.svg','x'.repeat(10*1024*1024+1));assert.throws(()=>readDocfooImage(library,'huge.svg'),/10 MB/);
  assert.equal(docfooResult({scope:'Book',answer_markdown:'Diagram',figures:[{path:'Book/cpu.svg'},{path:'Book/run.exe'}]},'Book').figures[0].path,'Book/cpu.svg');
}));

test('relative and legacy root-relative references resolve within resources including encoded fragments',()=>fixture(({library,resources})=>{
  file(resources,'Book/content.md','# Source');file(resources,'Course Map.markdown','# Course map');file(resources,'Book/assets/photo.png',png);
  assert.deepEqual(resolveDocfooReference(library,'Book/content.md','../Course%20Map.markdown#course%2Dmap'),{path:'Course Map.markdown',fragment:'course-map'});
  assert.deepEqual(resolveDocfooReference(library,'Book/content.md','Book/assets/photo.png'),{path:'Book/assets/photo.png',fragment:undefined});
  assert.equal(resolveDocfooReference(library,'Book/content.md','#heading').path,'Book/content.md');
  for(const href of ['../../outside.md','%2e%2e/%2e%2e/outside.md','/Course%20Map.markdown','file:///secret.md','https://example.com/a.md','//server/a.md','%2f%2fserver/a.md','C%3A/secret.md','%5csecret.md','bad%00.md','broken%zz.md','missing.md'])assert.throws(()=>resolveDocfooReference(library,'Book/content.md',href),undefined,href);
}));

test('document link navigation validates real links, follows Markdown chains and keeps images in the original library',()=>fixture(async({root,library,resources})=>{
  file(resources,'Book/content.md','# Source\n\n[Map][map]\n\n[map]: ../Course%20Map.markdown#course-map\n\n[Diagram](assets/cpu.svg)\n\n[PDF](notes.pdf)\n\n[Unsafe](run.cmd)\n\n`[Fake](secret.md)`');
  file(resources,'Course Map.markdown','# Course map\n\n[Back](Book/content.md#source)\n\n![CPU][cpu]\n\n[cpu]: Book/assets/cpu.svg');
  file(resources,'Book/assets/cpu.svg',svg);file(resources,'Book/notes.pdf','%PDF-1.7');file(resources,'Book/run.cmd','echo unsafe');file(resources,'Book/secret.md','secret');
  const store=new Store(root);Object.assign(store.data.docfoo,{executable:process.execPath,library});
  const docfoo=new Docfoo(store,()=>{},async()=>{throw new Error('Navigation must not call a model or the CLI.');});
  try{
    const source=await docfoo.document('Book/content.md'),map=await docfoo.documentLink(source.studyId,'../Course%20Map.markdown#course-map');
    store.data.docfoo.queries.push({id:'recorded-source',query:'Evidence',library,scope:'',status:'done',createdAt:Date.now(),result:{answer:'![CPU](Book/assets/cpu.svg)',citations:[{file:'Book/content.md',line_start:1,line_end:1}],figures:[{path:'Book/assets/cpu.svg'}],model:'fixture'}});
    const cited=await docfoo.source('recorded-source',0);
    assert.equal(cited.studyId,source.studyId);assert.equal(docfoo.image('recorded-source','Book/assets/cpu.svg').mimeType,'image/svg+xml');
    assert.equal(map.kind,'document');assert.equal(map.document.file,'Course Map.markdown');assert.equal(map.fragment,'course-map');assert.ok(map.document.studyId);
    assert.equal((await docfoo.documentLink(map.document.studyId,'Book/content.md#source')).document.studyId,source.studyId);
    assert.equal((await docfoo.documentLink(source.studyId,'assets/cpu.svg')).mimeType,'image/svg+xml');
    assert.equal((await docfoo.documentLink(source.studyId,'notes.pdf')).file,path.join(resources,'Book/notes.pdf'));
    await assert.rejects(docfoo.documentLink(source.studyId,'run.cmd'),/file type/);
    await assert.rejects(docfoo.documentLink(source.studyId,'secret.md'),/not referenced/);
    await assert.rejects(docfoo.documentLink('unknown','notes.pdf'),/unavailable/);
    store.data.docfoo.library=path.join(root,'different-library');
    const pinned=await docfoo.documentLink(source.studyId,'../Course%20Map.markdown#course-map');
    assert.equal(pinned.document.markdown,map.document.markdown);
    assert.equal(docfoo.documentImage(pinned.document.file,'Book/assets/cpu.svg',pinned.document.studyId).mimeType,'image/svg+xml');
    assert.throws(()=>docfoo.documentImage('Book/content.md','Book/assets/cpu.svg',pinned.document.studyId),/does not match/);
    assert.equal(store.data.docfoo.scope,null);assert.equal(store.data.docfoo.queries.length,1);
    file(resources,'Book/content.md','# Changed');await assert.rejects(docfoo.documentLink(source.studyId,'notes.pdf'),/not referenced/);
  }finally{await docfoo.shutdown();}
}));

test('referenced links and images cannot escape through symlinks or encoded traversal',()=>fixture(async({root,library,resources})=>{
  file(root,'outside/secret.md','# Private');
  try{symlinkSync(path.join(root,'outside'),path.join(resources,'escape'),'junction');}catch(error){if(error.code==='EPERM')return;throw error;}
  file(resources,'Book/content.md','[Escape](../escape/secret.md)\n\n[Traversal](%2e%2e/%2e%2e/outside/secret.md)\n\n![Escape](../escape/secret.md)');
  assert.deepEqual(readDocfooDocument(library,'Book/content.md').figures,[]);
  const store=new Store(root);Object.assign(store.data.docfoo,{executable:process.execPath,library});const docfoo=new Docfoo(store,()=>{});
  try{const source=await docfoo.document('Book/content.md');for(const href of ['../escape/secret.md','%2e%2e/%2e%2e/outside/secret.md'])await assert.rejects(docfoo.documentLink(source.studyId,href),/outside/);}finally{await docfoo.shutdown();}
}));
