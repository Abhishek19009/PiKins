import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { Store, createBot, closeStores, profileText, writeProfile, settleProfiles, blockWrites, unblockWrites } from './profile-fixture.mjs';
import { Docfoo } from '../dist/main/docfoo/docfoo.js';
import { DocfooReplays } from '../dist/main/docfoo/docfoo-replays.js';
import { parseDocfooReplay, REPLAY_CAPABILITY, REPLAY_LIMITS } from '../dist/shared/docfoo/docfoo-replay.js';
import { replayLayout, replayStateAt, applyReplayFrame, initialReplayState, replayCadence, replayNodeInfo, replayStageDescription } from '../dist/shared/docfoo/docfoo-replay-scene.js';
import { replayFixture } from './fixtures/docfoo-replay.mjs';

async function fixture(fn) {
  const root = mkdtempSync(path.join(os.tmpdir(),'pikins-replay-')), store = new Store(root), library = path.join(root,'library');
  mkdirSync(path.join(library,'resources/paper'),{recursive:true}); writeFileSync(path.join(library,'resources/paper/content.md'),'Evidence');
  Object.assign(store.data.docfoo,{executable:process.execPath,library}); await store.save();
  let supported = true, replay = replayFixture(); const calls = [];
  const execute = async (_config,args) => {
    calls.push(args);
    if (args[1] === '--status') return {built:['paper'],capabilities:supported?[REPLAY_CAPABILITY]:[]};
    if (args[0] === 'model') return {key:'offline/model'};
    if (args[0] === 'setup') return {ready:true,missing:[]};
    if (args[0] === 'resources') return {tree:[]};
    if (args[1]?.startsWith('--query=')) return {scope:'paper',answer_markdown:'Grounded answer.',model:'offline/model',...(args.includes('--snapshot')?{replay}: {})};
    throw new Error('Unexpected fixture operation.');
  };
  const docfoo = new Docfoo(store,()=>{},execute);
  try { await docfoo.refresh(); await docfoo.selectGraph('paper'); await fn({root,store,docfoo,calls,setSupported:v=>{supported=v;},setReplay:v=>{replay=v;}}); }
  finally { await docfoo.shutdown(); await closeStores(root);rmSync(root,{recursive:true,force:true}); }
}

test('genuine snapshots are lazy, original, query-bound and survive restart without the library',()=>fixture(async({root,store,docfoo,calls})=>{
  assert.equal(await docfoo.query('Question'),'Grounded answer.');
  const query = store.data.docfoo.queries[0], file = path.join(root,'docfoo-replays',`${query.id}.json`);
  assert.ok(calls.find(c=>c.includes('--snapshot'))); assert.ok(existsSync(file));
  assert.equal(query.replay.nodes,9); assert.equal(query.result.replay,undefined);
  assert.ok(!profileText(store.file).includes('fixture-original-build'));
  assert.deepEqual(docfoo.replay(query.id),replayFixture());
  rmSync(path.join(root,'library'),{recursive:true,force:true});
  const reopened = new Docfoo(new Store(root),()=>{});
  try { assert.deepEqual(reopened.replay(query.id),replayFixture()); } finally { await reopened.shutdown(); }
  assert.throws(()=>docfoo.replay('../escape'),/unavailable/);
  writeFileSync(file,readFileSync(file,'utf8').replace('Attention','Corrupted'));
  assert.throws(()=>docfoo.replay(query.id),/corrupt/); assert.equal(query.status,'done');
}));

test('capability detection leaves old CLIs and old answers working without a fake replay',()=>fixture(async({docfoo,store,calls,setSupported})=>{
  setSupported(false); await docfoo.refresh(); await docfoo.query('Legacy');
  assert.equal(docfoo.snapshot().replaySupported,false);
  assert.ok(calls.filter(c=>c[1]?.startsWith('--query=')).every(c=>!c.includes('--snapshot')));
  assert.equal(store.data.docfoo.queries[0].replay,undefined);
  assert.throws(()=>docfoo.replay(store.data.docfoo.queries[0].id),/No recorded/);
}));

test('invalid replay never discards a successful answer; clear removes only unlinked artifacts',()=>fixture(async({root,docfoo,store,setReplay})=>{
  setReplay({...replayFixture(),scope:'another-graph'}); await docfoo.query('Bad replay');
  const bad = store.data.docfoo.queries[0]; assert.equal(bad.status,'done'); assert.ok(bad.replayError); assert.equal(bad.replay,undefined);
  setReplay(replayFixture()); await docfoo.query('Direct'); await docfoo.query('Caller');
  const [direct,linked] = store.data.docfoo.queries.slice(-2);
  store.data.handoffs.push({id:'fixture',docfooQueryId:linked.id}); await store.save(); await docfoo.clear();
  assert.equal(existsSync(path.join(root,'docfoo-replays',`${direct.id}.json`)),false);
  assert.equal(existsSync(path.join(root,'docfoo-replays',`${linked.id}.json`)),true);
  assert.equal(store.data.docfoo.queries[0].hidden,true); assert.deepEqual(docfoo.messages(),[]);
  store.data.handoffs = []; await docfoo.clear(); assert.equal(existsSync(path.join(root,'docfoo-replays',`${linked.id}.json`)),false);
}));

test('replay parser bounds identities, references, trace structure and portable scope',()=>{
  const valid = replayFixture(); assert.deepEqual(parseDocfooReplay(valid,'paper'),valid);
  for (const alter of [g=>{g.nodes.push(g.nodes[0]);},g=>{g.edges[0].source='missing';},g=>{g.totalNodes++;},g=>{g.frames[1].seq=1;},g=>{g.frames[0].data.list=Array(65).fill('x');},g=>{g.frames[0].data.value={a:{b:{c:{d:{e:{f:{g:{h:{i:{j:'too-deep'}}}}}}}}}};},g=>{g.nodes=Array(1001).fill(g.nodes[0]);},g=>{g.frames=Array(502).fill(g.frames[0]);},g=>{g.sections[0].ids.push('missing');}]) {
    const bad = structuredClone(valid); alter(bad); assert.throws(()=>parseDocfooReplay(bad,'paper'));
  }
  assert.throws(()=>parseDocfooReplay({...valid,scope:'../escape'},'../escape'));
  const long = structuredClone(valid), title='Heading '.repeat(400); long.sections[0].title=title; long.nodes[0].id='Entity'.repeat(220); long.edges.forEach(e=>{if(e.source==='entity-0')e.source=long.nodes[0].id;}); long.sections[0].ids[0]=long.nodes[0].id; assert.equal(parseDocfooReplay(long,'paper').sections[0].title,title);
  const unknown = structuredClone(valid); unknown.frames[0].step='futureStage'; assert.equal(parseDocfooReplay(unknown,'paper').frames[0].step,'futureStage');
});

test('artifact operations reject links and recover only unreferenced app-owned files',async ()=>{
  const root = mkdtempSync(path.join(os.tmpdir(),'pikins-replay-files-'));
  try {
    const files = new DocfooReplays(root), id = randomUUID(), query = {id,scope:'paper',replay:files.write(id,'paper',replayFixture())};
    const orphan = randomUUID(); files.write(orphan,'paper',replayFixture()); files.sweep([query]);
    assert.ok(existsSync(path.join(root,'docfoo-replays',`${id}.json`))); assert.ok(!existsSync(path.join(root,'docfoo-replays',`${orphan}.json`)));
    const source = path.join(root,'outside.json'); writeFileSync(source,readFileSync(path.join(root,'docfoo-replays',`${id}.json`)));
    rmSync(path.join(root,'docfoo-replays',`${id}.json`));
    try { symlinkSync(source,path.join(root,'docfoo-replays',`${id}.json`)); assert.throws(()=>files.read(query),/Unsafe/); } catch (e) { if (e.code !== 'EPERM') throw e; }
    rmSync(path.join(root,'docfoo-replays',`${id}.json`),{force:true}); assert.throws(()=>files.read(query),/original graph replay file is unavailable/);
    assert.throws(()=>files.write('../escape','paper',replayFixture()));
    assert.ok(REPLAY_LIMITS.bytes < 16*1024*1024);
  } finally { await closeStores(root);rmSync(root,{recursive:true,force:true}); }
});

test('layout is stable, finite, input-order independent and does not mutate graph data',()=>{
  const graph = replayFixture(), before = JSON.stringify(graph), a = replayLayout(graph), b = replayLayout(graph);
  assert.deepEqual(a,b); assert.equal(JSON.stringify(graph),before);
  assert.ok(a.points.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y)&&p.r>0));
  const reordered = {...graph,nodes:[...graph.nodes].reverse(),edges:[...graph.edges].reverse()}, c = replayLayout(reordered);
  const positions = new Map(graph.nodes.map((n,i)=>[n.id,a.points[i]])); reordered.nodes.forEach((n,i)=>assert.deepEqual(c.points[i],positions.get(n.id)));
  assert.equal(replayLayout({nodes:[],edges:[]}).points.length,0);
});

test('evidence context can exceed recorded visits without inventing visits or answer citations', () => {
  const graph = replayFixture(); graph.frames = [
    { type: 'stage', pass: 1, seq: 1, step: 'seeds', data: { ids: ['entity-0'], anchors: ['entity-0'] } },
    { type: 'stage', pass: 1, seq: 2, step: 'traversal', data: { visitedCount: 100 } },
    { type: 'stage', pass: 1, seq: 3, step: 'delivered', data: { tierOrder: ['Evidence'], tierTotal: 1 } },
    { type: 'stage', pass: 1, seq: 4, step: 'evidenceSummary', data: { sections: 1, triples: 8 } },
  ];
  const state = replayStateAt(graph, 4);
  assert.equal(state.visited.size, 1); assert.equal(state.visitedTotal, 100); assert.equal(state.visitedReported, true);
  assert.equal(state.evidence.size, 4); assert.equal(state.evidenceSectionsTotal, 1); assert.equal(state.evidenceTriples, 8);
  assert.deepEqual(replayNodeInfo(graph, state, 'entity-0'), { roles: ['Starting match', 'Traversal anchor', 'Recorded visit', 'Evidence context'], sections: ['Evidence'] });
  assert.deepEqual(replayNodeInfo(graph, state, 'entity-3'), { roles: ['Evidence context'], sections: ['Evidence'] });
  assert.deepEqual(replayNodeInfo(graph, state, 'entity-8'), { roles: ['Graph context'], sections: [] });
  assert.match(replayStageDescription('evidenceSummary'), /not necessarily final answer citations/);
  assert.match(replayStageDescription('traversal'), /capped previews/);
});

test('final reordering drops context roles and new passes reset per-pass visits/counts', () => {
  const graph = replayFixture(), before = replayStateAt(graph, graph.frames.length);
  const dropped = applyReplayFrame(before, { pass: 1, step: 'reorder', data: { finalOrder: [], finalTotal: 0 } }, graph.sections);
  assert.equal(dropped.evidence.size, 0); assert.equal(dropped.evidenceSections.size, 0); assert.equal(dropped.evidenceSectionsTotal, 0); assert.equal(dropped.evidenceTriples, null);
  assert.deepEqual(replayNodeInfo(graph, dropped, 'entity-3').sections, []);
  const next = applyReplayFrame(before, { pass: 2, step: 'seeds', data: { ids: ['entity-5'], anchors: ['entity-5'] } }, graph.sections);
  assert.equal(next.pass, 2); assert.deepEqual([...next.visited], ['entity-5']); assert.equal(next.visitedReported, false); assert.equal(next.evidence.size, 0); assert.equal(next.evidenceTriples, null);
  assert.equal(before.pass, 1); assert.ok(before.evidence.size > 0);
});

test('seek/restart reproduce stage states, actual hop/evidence ids, and tolerate future events',()=>{
  const graph = replayFixture(), neutral = replayStateAt(graph,0), seeds = replayStateAt(graph,4), hop = replayStateAt(graph,7), final = replayStateAt(graph,graph.frames.length);
  assert.equal(neutral.visited.size,0); assert.ok(seeds.seeds.has('entity-0')); assert.ok(hop.visited.has('entity-3')); assert.equal(hop.visitedTotal,4);
  assert.ok(final.evidence.has('entity-2')); assert.equal(final.finished,true); assert.deepEqual(replayStateAt(graph,4),seeds); assert.equal(seeds.visited.size,1);
  assert.equal(applyReplayFrame(initialReplayState(),{step:'futureStage',data:{}},[]).caption,'Future Stage');
  const bounded = {...graph,frames:Array.from({length:500},(_,i)=>({type:'stage',pass:1,seq:i+1,step:'hop',data:{hop:i,added:Array.from({length:64},(_,j)=>`omitted-${i}-${j}`),visitedSoFar:(i+1)*64}}))};
  const omitted=replayStateAt(bounded,500); assert.equal(omitted.visited.size,0);assert.equal(omitted.visitedTotal,32000);
  assert.equal(replayCadence(1),380); assert.ok(replayCadence(500)>=45);
});
