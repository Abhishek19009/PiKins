import type { DocfooReplay } from '../../shared/docfoo/docfoo-replay.js';
import { applyReplayFrame, replayCadence, replayLayout, replayStateAt, replayNodeInfo, replayStageDescription } from '../../shared/docfoo/docfoo-replay-scene.js';

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => { const node = document.createElement(tag); node.className = cls; node.textContent = text; return node; };
const button = (label: string, cls = 'secondary') => { const node = element('button',cls,label); node.type = 'button'; return node; };
export function mountDocfooReplay(body: HTMLElement, graph: DocfooReplay, query: string): () => void {
  const layout = replayLayout(graph), indices = new Map(graph.nodes.map((n,i) => [n.id,i]));
  const edges = graph.edges.map(e => [indices.get(e.source)!,indices.get(e.target)!] as const), visibleIds=new Set(indices.keys());
  const root = element('div','kg-replay'), title = element('p','kg-query',query), status = element('div','kg-status'); title.title = query;
  const caption = element('strong','kg-caption'), count = element('span','kg-count'); caption.setAttribute('aria-live','polite'); status.append(caption,count);
  const description = element('p','kg-description');
  const stage = element('div','kg-stage'), canvas = element('canvas','kg-canvas'); canvas.tabIndex = 0; canvas.setAttribute('role','img');
  canvas.setAttribute('aria-label',`Knowledge graph: ${graph.nodes.length} entities and ${graph.edges.length} relations. Drag to pan, scroll to zoom. Arrow keys inspect nodes; plus/minus zoom; Home fits; Space toggles replay.`);
  const detail = element('div','kg-node-detail','Drag to pan · scroll to zoom · click a node'); detail.setAttribute('aria-live','polite'); stage.append(canvas,detail);
  const controls = element('div','kg-controls'), play = button('Pause'), restart = button('Restart'), fit = button('Fit');
  play.dataset.kgControl = 'play'; restart.dataset.kgControl = 'restart'; fit.dataset.kgControl = 'fit';
  const seek = element('input','kg-seek'); seek.type = 'range'; seek.min = '0'; seek.max = String(graph.frames.length); seek.step = '1'; seek.setAttribute('aria-label','Replay stage');
  const speed = element('select','input kg-speed'); speed.setAttribute('aria-label','Replay speed'); for (const s of [.5,1,2]) speed.add(new Option(`${s}×`,String(s))); speed.value = '1';
  controls.append(play,restart,seek,speed,fit);
  const footer = element('div','kg-footer'), legend = element('div','kg-legend');
  const seedKey = element('span','kg-key kg-key-seed'), visitKey = element('span','kg-key kg-key-visited'), evidenceKey = element('span','kg-key kg-key-evidence');
  seedKey.title = 'Starting matches recorded in the replay.'; visitKey.title = 'Visits named in capped trace previews, not the full traversal.'; evidenceKey.title = 'Entities listed in selected evidence sections; not final answer citations.';
  legend.append(seedKey,visitKey,evidenceKey);
  const totals = element('div','kg-totals'), visitReport = element('span','kg-visit-report'), evidenceReport = element('span','kg-evidence-report'); totals.append(visitReport,evidenceReport);
  const guide = element('details','kg-guide'), guideTitle = element('summary','','How to read this replay'), guideText = element('div','kg-guide-text');
  for (const text of [
    'Seeds are starting matches. Recorded visits are entities named by traversal anchors, guide descent or hop previews. Dim nodes and lines provide graph context; lines are relations, not a chronological walk.',
    'Evidence context is the set of entities listed in selected evidence sections. A few visited entities can retrieve broader sections containing many other entities. Green does not mean every entity was used or cited in the final answer.',
    `Why more evidence than visits? Traversal and section previews are capped at ${graph.eventListCap} entries. Some visits or section members are absent from the snapshot. The reported traversal total is separate from the named visits shown here.`,
    'Roles overlap: blue/amber centers show starting matches/recorded visits, and a green outer ring adds evidence membership without hiding them. Counts overlap too; do not add them together. Click a node to inspect its roles and evidence-section names.'
  ]) guideText.append(element('p','',text));
  guide.append(guideTitle,guideText);
  const motionHint = element('span','kg-motion-hint'), note = element('p','kg-note');
  const notices: string[] = [];
  if (graph.omittedNodes || graph.omittedEdges) notices.push(`Focused view · ${graph.omittedNodes.toLocaleString()} entities and ${graph.omittedEdges.toLocaleString()} relations omitted.`);
  if (graph.traceTruncated) notices.push('Recorded trace truncated.');
  notices.push(`Snapshot previews are capped at ${graph.eventListCap} entries; only named visits and evidence members are shown.`);
  note.textContent = notices.join(' '); footer.append(legend,motionHint); root.append(title,status,description,stage,controls,footer,totals,guide,note); body.append(root);
  const ctx = canvas.getContext('2d'); if (!ctx) throw new Error('Graph canvas is unavailable.');
  const media = matchMedia('(prefers-reduced-motion: reduce)');
  const reduced = () => document.documentElement.dataset.animations === 'off' || media.matches;
  let disposed = false, playing = false, timer: ReturnType<typeof setTimeout> | undefined, raf = 0, width = 1, height = 1, dpr = 1, scale = 1, x = 0, y = 0, initialized = false;
  let idx = reduced() ? graph.frames.length : 0, state = replayStateAt(graph,idx), selected = -1, hovered = -1, beat = -Infinity;
  let drag: { id:number; px:number; py:number; x:number; y:number; moved:boolean } | undefined;
  let palette: Record<string,string> = {};
  const colors = () => { const css = getComputedStyle(document.documentElement); for (const key of ['canvas','border','muted','ink','link','good','attention']) palette[key] = css.getPropertyValue(`--${key}`).trim(); };
  const transform = (i: number) => ({ x:layout.points[i]!.x*scale+x,y:layout.points[i]!.y*scale+y });
  const picked = () => selected >= 0 ? selected : hovered;
  function edgePath(a:number,b:number):void {
    const p=transform(a),q=transform(b);
    if(a===b){const r=Math.max(5,layout.points[a]!.r*scale),cy=p.y-r*1.7;ctx!.moveTo(p.x+r,cy);ctx!.arc(p.x,cy,r,0,Math.PI*2);}
    else {ctx!.moveTo(p.x,p.y);ctx!.lineTo(q.x,q.y);}
  }
  function paint(now = performance.now()): void {
    if (disposed) return;
    ctx!.setTransform(dpr,0,0,dpr,0,0); ctx!.clearRect(0,0,width,height); ctx!.fillStyle = palette.canvas!; ctx!.fillRect(0,0,width,height);
    ctx!.lineWidth = 1; ctx!.strokeStyle = palette.border!; ctx!.globalAlpha = .8; ctx!.beginPath();
    for (const [a,b] of edges) edgePath(a,b); ctx!.stroke();
    ctx!.strokeStyle = palette.attention!; ctx!.globalAlpha = .36; ctx!.beginPath();
    for (const [a,b] of edges) if (state.visited.has(graph.nodes[a]!.id) && state.visited.has(graph.nodes[b]!.id)) edgePath(a,b); ctx!.stroke();
    const progress = document.hidden || reduced() || !playing ? 1 : Math.min(1,(now-beat)/180), pick = picked();
    const labels: number[] = [];
    for (let i = 0; i < graph.nodes.length; i++) {
      const node = graph.nodes[i]!, p = transform(i), r = Math.max(2,layout.points[i]!.r*scale), seed = state.seeds.has(node.id), active = state.active.has(node.id), evidence = state.evidence.has(node.id), visited = state.visited.has(node.id);
      if (p.x < -50 || p.y < -50 || p.x > width+50 || p.y > height+50) continue;
      const color = seed ? palette.link! : visited ? palette.attention! : palette.muted!;
      ctx!.globalAlpha = evidence || seed || visited || i === pick ? 1 : .4; ctx!.fillStyle = color; ctx!.beginPath(); ctx!.arc(p.x,p.y,r,0,2*Math.PI); ctx!.fill();
      if (evidence) { ctx!.globalAlpha = .95; ctx!.strokeStyle = palette.good!; ctx!.lineWidth = 2; ctx!.beginPath(); ctx!.arc(p.x,p.y,r+3,0,2*Math.PI); ctx!.stroke(); }
      if (active && playing || i === pick) { ctx!.globalAlpha = active ? .4+.6*progress : .9; ctx!.strokeStyle = i === pick ? palette.ink! : evidence ? palette.good! : color; ctx!.lineWidth = i === pick ? 2 : 1; ctx!.beginPath(); ctx!.arc(p.x,p.y,r+7+(active?(1-progress)*5:0),0,2*Math.PI); ctx!.stroke(); }
      if (i === pick || seed || active && !evidence || scale > 1.3) labels.push(i);
    }
    labels.sort((a,b) => Number(b===pick)-Number(a===pick) || graph.nodes[b]!.degree-graph.nodes[a]!.degree || a-b);
    ctx!.font = '12px Inter, Segoe UI, sans-serif'; ctx!.textBaseline = 'middle'; ctx!.lineJoin = 'round'; ctx!.globalAlpha = 1;
    const boxes: Array<{x:number;y:number;w:number;h:number}> = [];
    for (const i of labels) {
      if (boxes.length >= 60) break;
      const p = transform(i), text = (graph.nodes[i]!.name || graph.nodes[i]!.id).slice(0,52), w = ctx!.measureText(text).width+8, r = Math.max(2,layout.points[i]!.r*scale)+10;
      const candidates = [{x:p.x+r,y:p.y-9,w,h:18},{x:p.x-r-w,y:p.y-9,w,h:18},{x:p.x-w/2,y:p.y-r-18,w,h:18},{x:p.x-w/2,y:p.y+r,w,h:18}];
      const box = candidates.find(b => b.x>=4 && b.y>=4 && b.x+b.w<=width-4 && b.y+b.h<=height-45 && !boxes.some(a => b.x<a.x+a.w+4 && b.x+b.w+4>a.x && b.y<a.y+a.h+3 && b.y+b.h+3>a.y));
      if (!box) continue;
      boxes.push(box); ctx!.lineWidth = 4; ctx!.strokeStyle = palette.canvas!; ctx!.strokeText(text,box.x+4,box.y+9); ctx!.fillStyle = palette.ink!; ctx!.fillText(text,box.x+4,box.y+9);
    }
    canvas.dataset.labelCount = String(boxes.length);
    if (!graph.nodes.length) { ctx!.fillStyle = palette.muted!; ctx!.textAlign = 'center'; ctx!.fillText('This graph contains no entities.',width/2,height/2); ctx!.textAlign = 'start'; }
    canvas.dataset.paintCount = String(Number(canvas.dataset.paintCount ?? 0)+1);
    if (playing && !reduced() && progress < 1) schedulePaint();
  }
  function schedulePaint(): void {
    if(disposed)return;
    if(document.hidden){paint();return;}
    if(!raf)raf=requestAnimationFrame(now=>{raf=0;paint(now);});
  }
  function updateControls(): void {
    root.dataset.playing = String(playing); root.dataset.frame = String(idx); root.dataset.reducedMotion = String(reduced());
    caption.textContent = state.caption; count.textContent = `${idx} / ${graph.frames.length}${state.pass > 1 ? ` · pass ${state.pass}` : ''} · ${graph.nodes.length.toLocaleString()} entities · ${graph.edges.length.toLocaleString()} relations`;
    description.textContent = replayStageDescription(state.step);
    seedKey.textContent = `Seeds · ${state.seeds.size.toLocaleString()}`; visitKey.textContent = `Recorded visits · ${state.visited.size.toLocaleString()}`; evidenceKey.textContent = `Evidence context · ${state.evidence.size.toLocaleString()}`;
    visitReport.textContent = state.visitedReported ? `Traversal reported ${state.visitedTotal.toLocaleString()} reached · ${state.visited.size.toLocaleString()} named here` : 'Traversal total not recorded yet';
    evidenceReport.textContent = state.evidenceSectionsTotal === null ? 'Evidence selection not recorded yet' : `${state.evidenceSectionsTotal.toLocaleString()} selected section${state.evidenceSectionsTotal === 1 ? '' : 's'}${state.evidenceTriples === null ? '' : ` · ${state.evidenceTriples.toLocaleString()} triples (relations, not entities)`}`;
    inspect();
    seek.value = String(idx); seek.setAttribute('aria-valuetext',`${idx} of ${graph.frames.length}: ${state.caption}`); play.textContent = playing ? 'Pause' : 'Play'; play.disabled = reduced(); speed.disabled = reduced();
    motionHint.textContent = reduced() ? 'Animations off · seek to inspect stages' : '';
  }
  function seekTo(value: number, animate = false): void {
    const next=Math.max(0,Math.min(graph.frames.length,value));
    state=animate&&next===idx+1?applyReplayFrame(state,graph.frames[idx]!,graph.sections,visibleIds):replayStateAt(graph,next);
    idx=next;beat=animate?performance.now():-Infinity;updateControls();schedulePaint();
  }
  function stop(): void { playing = false; if (timer !== undefined) clearTimeout(timer); timer = undefined; }
  function tick(): void { if (disposed || !playing || reduced()) return; if (idx < graph.frames.length) seekTo(idx+1,true); if (idx >= graph.frames.length) { stop(); updateControls(); } else timer = setTimeout(tick,replayCadence(graph.frames.length)/Number(speed.value)); }
  function start(): void { if (disposed || reduced()) return; stop(); playing = true; if (idx >= graph.frames.length) seekTo(0); tick(); }
  function fitView(): void { scale = Math.min(width/layout.width,height/layout.height)*.86; x = (width-layout.width*scale)/2; y = (height-layout.height*scale)/2; schedulePaint(); }
  function zoom(factor: number, px = width/2, py = height/2): void { const next = Math.min(10,Math.max(.025,scale*factor)), ratio = next/scale; x = px-(px-x)*ratio; y = py-(py-y)*ratio; scale = next; schedulePaint(); }
  function hit(px: number, py: number): number { let found = -1, best = Infinity; for (let i = 0; i < layout.points.length; i++) { const p = transform(i), distance = Math.hypot(px-p.x,py-p.y); if (distance <= Math.max(7,layout.points[i]!.r*scale+4) && distance < best) { found = i; best = distance; } } return found; }
  function inspect(): void {
    const node = graph.nodes[picked()];
    if (!node) { detail.textContent = 'Drag to pan · scroll to zoom · click a node'; return; }
    const info = replayNodeInfo(graph,state,node.id), sections = info.sections.slice(0,3).map(title=>title.slice(0,180));
    detail.textContent = `${node.name || node.id} · ${node.type || 'Untyped'} · degree ${node.degree}\n${info.roles.join(' · ')}${sections.length ? `\nEvidence sections: ${sections.join('; ')}${info.sections.length > 3 ? ` (+${info.sections.length-3} more)` : ''}` : ''}${state.evidence.has(node.id) && !state.visited.has(node.id) ? '\nNo visit named in this trace preview; evidence membership alone does not establish a visit.' : ''}`;
  }
  play.onclick = () => { if (playing) { stop(); updateControls(); schedulePaint(); } else start(); };
  restart.onclick = () => { stop(); seekTo(0); if (!reduced()) start(); };
  seek.oninput = () => { stop(); seekTo(Number(seek.value)); };
  speed.onchange = () => { if (playing) { if (timer !== undefined) clearTimeout(timer); timer = setTimeout(tick,replayCadence(graph.frames.length)/Number(speed.value)); } };
  fit.onclick = fitView;
  canvas.onwheel = event => { event.preventDefault(); const rect = canvas.getBoundingClientRect(); zoom(Math.exp(-event.deltaY*.0015),event.clientX-rect.left,event.clientY-rect.top); };
  canvas.onpointerdown = event => { if (event.button !== 0) return; canvas.focus(); drag = {id:event.pointerId,px:event.clientX,py:event.clientY,x,y,moved:false}; canvas.setPointerCapture(event.pointerId); };
  canvas.onpointermove = event => { if (drag && event.pointerId === drag.id) { const dx = event.clientX-drag.px, dy = event.clientY-drag.py; drag.moved ||= Math.hypot(dx,dy)>3; if (drag.moved) { x = drag.x+dx; y = drag.y+dy; schedulePaint(); } } else { const rect = canvas.getBoundingClientRect(), next = hit(event.clientX-rect.left,event.clientY-rect.top); if (next !== hovered) { hovered = next; canvas.style.cursor = next >= 0 ? 'pointer' : 'grab'; inspect(); schedulePaint(); } } };
  canvas.onpointerup = event => { if (!drag || event.pointerId !== drag.id) return; if (!drag.moved) { const rect = canvas.getBoundingClientRect(); selected = hit(event.clientX-rect.left,event.clientY-rect.top); inspect(); schedulePaint(); } drag = undefined; if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId); };
  canvas.onpointercancel = canvas.onlostpointercapture = () => { drag = undefined; };
  canvas.onpointerleave = () => { hovered = -1; inspect(); schedulePaint(); };
  canvas.onkeydown = event => {
    if (event.key.startsWith('Arrow') && graph.nodes.length) { event.preventDefault(); selected = (selected+(['ArrowLeft','ArrowUp'].includes(event.key)?-1:1)+graph.nodes.length)%graph.nodes.length; inspect(); schedulePaint(); }
    else if (event.key === '+' || event.key === '=') { event.preventDefault(); zoom(1.2); }
    else if (event.key === '-') { event.preventDefault(); zoom(1/1.2); }
    else if (event.key === 'Home') { event.preventDefault(); fitView(); }
    else if (event.key === ' ') { event.preventDefault(); play.click(); }
  };
  const dialog = body.closest<HTMLElement>('.dialog');
  const trapFocus = (event: KeyboardEvent) => {
    if(event.key !== 'Tab' || !dialog) return;
    const items = [...dialog.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),summary,[tabindex="0"]')].filter(item=>item.getClientRects().length);
    const first = items[0], last = items.at(-1);
    if(event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if(!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  };
  dialog?.addEventListener('keydown',trapFocus);
  function preferences(): void { colors(); if (reduced()) { stop(); seekTo(graph.frames.length); } else updateControls(); schedulePaint(); }
  const theme = new MutationObserver(preferences); theme.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme','data-animations']}); media.addEventListener('change',preferences);
  function sizeCanvas(): void {
    if (disposed || !stage.clientWidth || !stage.clientHeight) return;
    width = stage.clientWidth; height = stage.clientHeight; dpr = Math.min(2,window.devicePixelRatio || 1); canvas.width = Math.round(width*dpr); canvas.height = Math.round(height*dpr);
    if (!initialized) { initialized = true; fitView(); if (!reduced()) start(); (reduced()?canvas:play).focus({preventScroll:true}); } else fitView(); paint();
  }
  const resize = new ResizeObserver(sizeCanvas);
  colors(); updateControls(); resize.observe(stage);
  sizeCanvas();
  return () => {
    if (disposed) return; disposed = true; stop(); root.dataset.playing = 'false'; root.dataset.disposed = 'true';
    if (raf) cancelAnimationFrame(raf); raf = 0; resize.disconnect(); theme.disconnect(); media.removeEventListener('change',preferences); dialog?.removeEventListener('keydown',trapFocus);
    if (drag && canvas.hasPointerCapture(drag.id)) canvas.releasePointerCapture(drag.id); drag = undefined;
    canvas.onwheel = canvas.onpointerdown = canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = canvas.onlostpointercapture = canvas.onpointerleave = canvas.onkeydown = null;
    play.onclick = restart.onclick = fit.onclick = null; seek.oninput = speed.onchange = null;
  };
}
