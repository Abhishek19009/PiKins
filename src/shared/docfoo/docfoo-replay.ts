import { docfooScope } from './docfoo.js';

export const REPLAY_CAPABILITY = 'kg.query.snapshot.v1';
export const REPLAY_SCHEMA = 'docfoo.kg.replay/1';
export const REPLAY_LIMITS = { nodes: 1000, edges: 4000, frames: 501, lists: 64, bytes: 4 * 1024 * 1024 } as const;
export const replayQueryId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id);
export interface ReplayNode { id: string; name: string; type: string; degree: number; }
export interface ReplayEdge { source: string; target: string; rel: string; }
export interface ReplayFrame { type: 'stage'; pass: number; seq: number; step: string; data: Record<string, unknown>; }
export interface DocfooReplay {
  schema: typeof REPLAY_SCHEMA; scope: string; buildUid: string;
  totalNodes: number; totalEdges: number; omittedNodes: number; omittedEdges: number;
  nodes: ReplayNode[]; edges: ReplayEdge[]; sections: Array<{ title: string; ids: string[] }>;
  frames: ReplayFrame[]; traceTruncated: boolean; eventListCap: number;
}
export interface DocfooReplayRef { version: 1; nodes: number; edges: number; frames: number; bytes: number; sha256: string; }
export interface DocfooReplayArtifact { format: 'pikins-docfoo-replay'; version: 1; queryId: string; replay: DocfooReplay; }
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max = 12000): v is string => typeof v === 'string' && v.length <= max && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(v);
const count = (v: unknown, max = Number.MAX_SAFE_INTEGER): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max;
function invalid(): never { throw new Error('Invalid or oversized DocFoo graph replay.'); }
function stageData(v: unknown, depth = 0): void {
  if (depth > 8) invalid();
  if (v === null || typeof v === 'boolean' || typeof v === 'number' && Number.isFinite(v) || text(v, 12000)) return;
  if (Array.isArray(v) && v.length <= REPLAY_LIMITS.lists) { for (const item of v) stageData(item, depth + 1); return; }
  if (record(v) && Object.keys(v).length <= 64) { for (const [key, item] of Object.entries(v)) { if (!text(key, 80) || ['__proto__', 'constructor', 'prototype'].includes(key)) invalid(); stageData(item, depth + 1); } return; }
  invalid();
}
export function parseDocfooReplay(raw: unknown, scope: string): DocfooReplay {
  if (!record(raw) || raw.schema !== REPLAY_SCHEMA || raw.scope !== scope || docfooScope(raw.scope) !== scope || !text(raw.buildUid, 200) || typeof raw.traceTruncated !== 'boolean' || raw.eventListCap !== 64) invalid();
  if (!Array.isArray(raw.nodes) || raw.nodes.length > REPLAY_LIMITS.nodes || !Array.isArray(raw.edges) || raw.edges.length > REPLAY_LIMITS.edges || !Array.isArray(raw.frames) || !raw.frames.length || raw.frames.length > REPLAY_LIMITS.frames || !Array.isArray(raw.sections) || raw.sections.length > 64) invalid();
  const ids = new Set<string>();
  const nodes: ReplayNode[] = raw.nodes.map(n => {
    if (!record(n) || !text(n.id) || !n.id || ids.has(n.id) || !text(n.name, 400) || !text(n.type, 160) || !count(n.degree)) invalid();
    ids.add(n.id); return { id: n.id, name: n.name, type: n.type, degree: n.degree };
  });
  const edges: ReplayEdge[] = raw.edges.map(e => {
    if (!record(e) || !text(e.source) || !ids.has(e.source) || !text(e.target) || !ids.has(e.target) || !text(e.rel, 400)) invalid();
    return { source: e.source, target: e.target, rel: e.rel };
  });
  const sections = raw.sections.map(s => {
    if (!record(s) || !text(s.title, 12000) || !Array.isArray(s.ids) || s.ids.length > 64 || s.ids.some(id => !text(id) || !ids.has(id))) invalid();
    return { title: s.title, ids: s.ids as string[] };
  });
  let seq = 0;
  const frames: ReplayFrame[] = raw.frames.map(f => {
    if (!record(f) || f.type !== 'stage' || !count(f.pass, 255) || f.pass < 1 || !count(f.seq) || f.seq <= seq || !text(f.step, 80) || !/^[a-zA-Z][a-zA-Z0-9]*$/.test(f.step) || !record(f.data)) invalid();
    stageData(f.data); seq = f.seq;
    return { type: 'stage', pass: f.pass, seq: f.seq, step: f.step, data: f.data };
  });
  for (const field of ['totalNodes', 'totalEdges', 'omittedNodes', 'omittedEdges'] as const) if (!count(raw[field])) invalid();
  if (raw.totalNodes !== nodes.length + Number(raw.omittedNodes) || raw.totalEdges !== edges.length + Number(raw.omittedEdges)) invalid();
  const replay: DocfooReplay = { schema: REPLAY_SCHEMA, scope, buildUid: raw.buildUid, totalNodes: Number(raw.totalNodes), totalEdges: Number(raw.totalEdges), omittedNodes: Number(raw.omittedNodes), omittedEdges: Number(raw.omittedEdges), nodes, edges, sections, frames, traceTruncated: raw.traceTruncated, eventListCap: 64 };
  if (new TextEncoder().encode(JSON.stringify(replay)).length > REPLAY_LIMITS.bytes) invalid();
  return replay;
}
export function validReplayRef(raw: unknown): raw is DocfooReplayRef {
  return record(raw) && raw.version === 1 && count(raw.nodes, REPLAY_LIMITS.nodes) && count(raw.edges, REPLAY_LIMITS.edges) && count(raw.frames, REPLAY_LIMITS.frames) && raw.frames > 0 && count(raw.bytes, REPLAY_LIMITS.bytes) && raw.bytes > 0 && typeof raw.sha256 === 'string' && /^[a-f0-9]{64}$/.test(raw.sha256);
}
export function parseReplayArtifact(raw: unknown, queryId: string, scope: string): DocfooReplayArtifact {
  if (!replayQueryId(queryId) || !record(raw) || raw.format !== 'pikins-docfoo-replay' || raw.version !== 1 || raw.queryId !== queryId) invalid();
  return { format: 'pikins-docfoo-replay', version: 1, queryId, replay: parseDocfooReplay(raw.replay, scope) };
}
