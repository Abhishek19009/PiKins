export const MEMORY_LIMIT = 100;
export const MEMORY_TEXT_LIMIT = 500;
export const MEMORY_PENDING_LIMIT = 512_000;
export interface MemoryRecord {
  id: string; text: string; category: 'preference' | 'fact';
  strength: 'explicit' | 'repeated'; sources: string[]; updatedAt: number;
}
export interface MemoryEvidence { id: string; userId: string; text: string; at: number; context?: string; }
export interface MemoryBatch { id: string; compactionId: string; evidence: MemoryEvidence[]; }
export interface MemoryChange { at: number; added: string[]; removed: string[]; }
export interface MemoryLearning {
  enabled: boolean; revision: number; records: MemoryRecord[]; pending: MemoryBatch[];
  capturedThrough?: string; compactionId?: string; seenInputs?: string[];
  error?: string; retryAt?: number; changes: MemoryChange[];
  usage: { input: number; output: number; cost: number };
}
export function newMemoryLearning(enabled = true): MemoryLearning {
  return { enabled, revision: 0, records: [], pending: [], changes: [], usage: { input: 0, output: 0, cost: 0 } };
}
const bounded = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const time = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
export function validMemoryLearning(input: unknown): input is MemoryLearning {
  if (!input || typeof input !== 'object') return false;
  const v = input as MemoryLearning;
  if (typeof v.enabled !== 'boolean' || !Number.isSafeInteger(v.revision) || v.revision < 0 ||
      !Array.isArray(v.records) || v.records.length > MEMORY_LIMIT || !Array.isArray(v.pending) || v.pending.length > 2000 ||
      !Array.isArray(v.changes) || v.changes.length > 20 || !v.usage || !time(v.usage.input) || !time(v.usage.output) || !time(v.usage.cost)) return false;
  if (v.records.some(r => !r || !bounded(r.id, 100) || !bounded(r.text, MEMORY_TEXT_LIMIT) || !['preference','fact'].includes(r.category) ||
      !['explicit','repeated'].includes(r.strength) || !time(r.updatedAt) || !Array.isArray(r.sources) || r.sources.length > 12 || r.sources.some(id => !bounded(id,100))) ||
      new Set(v.records.map(r => r.id)).size !== v.records.length) return false;
  let bytes = 0;
  for (const batch of v.pending) {
    if (!batch || !bounded(batch.id,100) || !bounded(batch.compactionId,100) || !Array.isArray(batch.evidence) || !batch.evidence.length || batch.evidence.length > 100) return false;
    for (const e of batch.evidence) {
      if (!e || !bounded(e.id,100) || !bounded(e.userId,100) || !bounded(e.text,4000) || !time(e.at) || e.context !== undefined && (typeof e.context !== 'string' || e.context.length > 1000)) return false;
      bytes += e.text.length + (e.context?.length ?? 0);
    }
  }
  if (bytes > MEMORY_PENDING_LIMIT || new Set(v.pending.map(b => b.id)).size !== v.pending.length ||
      v.seenInputs !== undefined && (!Array.isArray(v.seenInputs) || v.seenInputs.length > 50_000 || v.seenInputs.some(id => !bounded(id,100)))) return false;
  if (v.changes.some(c => !c || !time(c.at) || !Array.isArray(c.added) || !Array.isArray(c.removed) || c.added.length > MEMORY_LIMIT || c.removed.length > MEMORY_LIMIT || [...c.added,...c.removed].some(t => !bounded(t,MEMORY_TEXT_LIMIT)))) return false;
  return (['capturedThrough','compactionId'] as const).every(k => v[k] === undefined || bounded(v[k],100)) &&
    (v.error === undefined || typeof v.error === 'string' && v.error.length <= 1000) && (v.retryAt === undefined || time(v.retryAt));
}

export function configureMemoryLearning(bot: { memoryLearning?: MemoryLearning }, enabled: boolean): void {
  const state = bot.memoryLearning ??= newMemoryLearning();
  if (state.enabled === enabled) return;
  state.enabled = enabled; state.revision++; state.pending = [];
  delete state.error; delete state.retryAt;
}
export function editSavedMemory(bot: { memory: string[]; memoryLearning?: MemoryLearning }, memory: string[]): void {
  bot.memory = memory;
  if (!bot.memoryLearning) return;
  const state = bot.memoryLearning;
  state.revision++; state.pending = [];
  const at=Date.now();
  state.records = memory.map<MemoryRecord>(text=>state.records.find(record=>record.text===text) ??
    {id:crypto.randomUUID(),text,category:'preference',strength:'explicit',sources:[],updatedAt:at}).slice(0,MEMORY_LIMIT);
  delete state.error; delete state.retryAt;
}
