import type { DocfooReplay, ReplayFrame } from './docfoo-replay.js';

export interface GraphPoint { x: number; y: number; r: number; }
export interface GraphLayout { points: GraphPoint[]; width: number; height: number; }
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
export function replayLayout(graph: Pick<DocfooReplay, 'nodes' | 'edges'>): GraphLayout {
  const n = graph.nodes.length;
  if (!n) return { points: [], width: 200, height: 200 };
  const order = graph.nodes.map((_, i) => i).sort((a,b) => compare(graph.nodes[a]!.id,graph.nodes[b]!.id));
  const rank = new Map(order.map((i,k) => [i,k])), index = new Map(graph.nodes.map((node,i) => [node.id,i]));
  const neighbors = Array.from({length:n}, () => new Set<number>());
  for (const edge of graph.edges) { const a = index.get(edge.source), b = index.get(edge.target); if (a !== undefined && b !== undefined && a !== b) { neighbors[a]!.add(b); neighbors[b]!.add(a); } }
  const labels = order.reduce((a,i,k) => { a[i] = k; return a; }, new Array<number>(n));
  for (let sweep = 0; sweep < 8; sweep++) {
    let changed = false;
    for (const i of order) {
      const votes = new Map<number,number>();
      for (const j of neighbors[i]!) votes.set(labels[j]!, (votes.get(labels[j]!) ?? 0) + 1);
      let best = labels[i]!, weight = 0;
      for (const [label,total] of votes) if (total > weight || total === weight && label < best) { best = label; weight = total; }
      if (best !== labels[i]) { labels[i] = best; changed = true; }
    }
    if (!changed) break;
  }
  const groups = new Map<number,number[]>();
  for (const i of order) { const group = groups.get(labels[i]!) ?? []; group.push(i); groups.set(labels[i]!,group); }
  const clusters = [...groups.values()].sort((a,b) => b.length-a.length || rank.get(a[0]!)!-rank.get(b[0]!)!);
  const points = new Array<GraphPoint>(n), extents: number[] = [];
  for (const group of clusters) {
    group.sort((a,b) => neighbors[b]!.size-neighbors[a]!.size || rank.get(a)!-rank.get(b)!);
    const hub = group[0]!; points[hub] = { x:0, y:0, r:Math.min(10,4+Math.sqrt(graph.nodes[hub]!.degree)) };
    let cursor = 1, radius = 30, ring = 0;
    while (cursor < group.length) {
      const slots = Math.min(group.length-cursor, Math.floor(2*Math.PI*radius/22));
      for (let k = 0; k < slots; k++) { const i = group[cursor++]!, angle = -Math.PI/2 + k*2*Math.PI/slots + ring*2.399963; points[i] = { x:Math.cos(angle)*radius,y:Math.sin(angle)*radius,r:Math.min(7,3+Math.sqrt(neighbors[i]!.size)) }; }
      ring++; radius += 28;
    }
    extents.push(Math.max(24,radius));
  }
  const columns = Math.ceil(Math.sqrt(clusters.length)), rows = Math.ceil(clusters.length/columns), cell = 2*Math.max(...extents)+40;
  clusters.forEach((group,k) => { const x = (k%columns+.5)*cell, y = (Math.floor(k/columns)+.5)*cell; for (const i of group) { points[i]!.x += x; points[i]!.y += y; } });
  return { points, width:columns*cell, height:rows*cell };
}

export interface ReplayState {
  seeds: Set<string>; anchors: Set<string>; visited: Set<string>; active: Set<string>; evidence: Set<string>;
  evidenceSections: Set<string>; evidenceSectionsTotal: number | null; evidenceTriples: number | null;
  caption: string; step: string; pass: number; visitedTotal: number; visitedReported: boolean; finished: boolean;
}
const strings = (v: unknown): string[] => Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : [];
const objects = (v: unknown): Record<string,unknown>[] => Array.isArray(v) ? v.filter((o): o is Record<string,unknown> => !!o && typeof o === 'object' && !Array.isArray(o)) : [];
const number = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : 0;
export const initialReplayState = (): ReplayState => ({ seeds:new Set(),anchors:new Set(),visited:new Set(),active:new Set(),evidence:new Set(),evidenceSections:new Set(),evidenceSectionsTotal:null,evidenceTriples:null,caption:'Ready to replay',step:'ready',pass:0,visitedTotal:0,visitedReported:false,finished:false });
export function applyReplayFrame(previous: ReplayState, frame: ReplayFrame, sections: DocfooReplay['sections'], visibleIds?: ReadonlySet<string>): ReplayState {
  const base = frame.pass && frame.pass !== previous.pass ? initialReplayState() : previous;
  const state = { ...base, seeds:new Set(base.seeds),anchors:new Set(base.anchors),visited:new Set(base.visited),active:new Set<string>(),evidence:new Set(base.evidence),evidenceSections:new Set(base.evidenceSections),pass:frame.pass || base.pass,step:frame.step };
  const visible = (ids:string[]) => visibleIds ? ids.filter(id=>visibleIds.has(id)) : ids;
  const data = frame.data, focus = (ids: string[]) => { state.active = new Set(visible(ids)); };
  const evidence = (titles: string[], total: unknown) => {
    state.evidenceSections = new Set(titles); state.evidenceSectionsTotal = typeof total === 'number' ? number(total) : titles.length; state.evidenceTriples = null;
    state.evidence = new Set(visible(sections.filter(s => state.evidenceSections.has(s.title)).flatMap(s => s.ids))); focus([...state.evidence]);
  };
  switch (frame.step) {
    case 'depth': state.caption = data.depth === 'deep' ? 'Deep retrieval' : 'Focused retrieval'; break;
    case 'bm25': focus(objects(data.entityHits).map(h => String(h.id))); state.caption = 'Finding lexical matches'; break;
    case 'gate': state.caption = data.fired ? 'Broadening weak matches' : 'Checking retrieval confidence'; break;
    case 'concepts': state.caption = data.used ? 'Routing through relevant concepts' : 'Checking concept routes'; break;
    case 'expansion': focus(strings(data.entities)); state.caption = data.escalated ? 'Expanding query terms' : 'Keeping the original matches'; break;
    case 'expansionFailed': state.caption = 'Term expansion unavailable; using indexed matches'; break;
    case 'elevation': state.caption = 'Connecting expanded matches'; break;
    case 'seeds': state.seeds = new Set(visible(strings(data.ids))); state.anchors = new Set(visible(strings(data.anchors))); focus([...state.seeds]); for (const id of state.anchors) state.visited.add(id); state.caption = `${strings(data.ids).length} recorded seed ID${strings(data.ids).length === 1 ? '' : 's'}`; break;
    case 'votes': state.caption = 'Choosing topic guides'; break;
    case 'descent': focus(strings(data.pickedOrder)); for (const id of state.active) state.visited.add(id); state.caption = 'Following topic guides'; break;
    case 'hop': focus(strings(data.added)); for (const id of state.active) state.visited.add(id); state.visitedTotal = number(data.visitedSoFar); state.visitedReported = typeof data.visitedSoFar === 'number'; state.caption = `Hop ${number(data.hop)} · ${state.visitedReported ? `${state.visitedTotal} entities reached` : `${state.visited.size} named visits`}`; break;
    case 'traversal': state.visitedTotal = number(data.visitedCount); state.visitedReported = typeof data.visitedCount === 'number'; state.caption = `Traversal complete · ${state.visitedReported ? `${state.visitedTotal} entities reached` : 'total not recorded'}`; break;
    case 'scored': state.caption = 'Ranking evidence sections'; break;
    case 'delivered': evidence(strings(data.tierOrder),data.tierTotal); state.caption = `${state.evidenceSectionsTotal} evidence section${state.evidenceSectionsTotal === 1 ? '' : 's'} selected`; break;
    case 'reorder': evidence(objects(data.finalOrder).map(s => String(s.section)),data.finalTotal); state.caption = 'Ordering the final evidence'; break;
    case 'evidenceSummary': state.evidenceSectionsTotal = number(data.sections); state.evidenceTriples = number(data.triples); state.caption = `${number(data.sections)} sections · ${number(data.triples)} evidence triples`; break;
    case 'synthesis': state.caption = data.phase === 'start' ? 'Writing the grounded answer' : 'Answer written'; break;
    case 'done': state.finished = true; state.caption = 'Query complete'; break;
    case 'truncated': state.caption = 'Recorded trace truncated'; break;
    default: state.caption = frame.step.replace(/([A-Z])/g,' $1').replace(/^./,s => s.toUpperCase());
  }
  return state;
}
export function replayStateAt(graph: Pick<DocfooReplay,'nodes'|'frames'|'sections'>, count: number): ReplayState {
  const visibleIds=new Set(graph.nodes.map(node=>node.id));
  return graph.frames.slice(0,Math.max(0,Math.min(graph.frames.length,Math.floor(count) || 0))).reduce((state,frame) => applyReplayFrame(state,frame,graph.sections,visibleIds),initialReplayState());
}
export function replayNodeInfo(graph: Pick<DocfooReplay,'sections'>, state: ReplayState, id: string): { roles: string[]; sections: string[] } {
  const roles: string[] = [];
  if (state.seeds.has(id)) roles.push('Starting match');
  if (state.anchors.has(id)) roles.push('Traversal anchor');
  if (state.visited.has(id)) roles.push('Recorded visit');
  if (state.evidence.has(id)) roles.push('Evidence context');
  if (!roles.length) roles.push('Graph context');
  return { roles, sections: state.evidence.has(id) ? graph.sections.filter(section => state.evidenceSections.has(section.title) && section.ids.includes(id)).map(section => section.title) : [] };
}
export function replayStageDescription(step: string): string {
  switch (step) {
    case 'ready': return 'Replay the recorded retrieval stages. This is not a live search or a map of answer citations.';
    case 'seeds': return 'Blue entities are starting matches. Traversal anchors also count as recorded visits.';
    case 'descent': case 'hop': case 'traversal': return 'Amber centers mark visits named in the trace. The reported traversal total can be larger than these capped previews.';
    case 'scored': return 'Retrieved sections are ranked as context for the answer; sections can contain several entities and relations.';
    case 'delivered': case 'reorder': case 'evidenceSummary': return 'Green rings mark entities in selected evidence sections. They are context for synthesis, not necessarily final answer citations.';
    case 'synthesis': case 'done': return 'The answer is synthesized from selected evidence context. Use the answer’s source citations to see what it actually cites.';
    case 'truncated': return 'The recorded trace ends here. Missing stages and visits cannot be reconstructed from this replay.';
    default: return 'Inspect the recorded retrieval stage; dim entities and lines provide graph context.';
  }
}
export const replayCadence = (frames: number): number => Math.min(380,Math.max(45,15000/Math.max(1,frames)));
