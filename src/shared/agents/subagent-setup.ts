import type { ModelInfo } from '../contracts/ipc.js';
import { THINKING_LEVELS } from './bot-selection.js';

export const SUBAGENT_KINDS = ['explore', 'work'] as const;
export type SubagentKind = typeof SUBAGENT_KINDS[number];
export interface SubagentSelection { modelKey: string; thinking: string; }
export type SubagentSettings = Record<SubagentKind, SubagentSelection>;
export const SUBAGENT_SETUP = 'pikins.subagent-setup';
export const SUBAGENT_SETUP_DESCRIPTION = 'Subagents help distribute a task into smaller components when working on a complex goal. Please configure the model and thinking level.';
export interface SubagentSetup {
  id: string; botId: string; createdAt: number; finishedAt?: number;
  status: 'pending' | 'saved' | 'cancelled' | 'interrupted';
  phase: 'workspace' | 'models'; mode: 'configure' | 'run' | 'retry';
  defaults: SubagentSettings;
  partialChanges?: boolean;
  rootId?: string; taskId?: string;
}
const object = (v: unknown): Record<string, unknown> | undefined => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
const only = (v: object, fields: string[]) => Object.keys(v).every(key => fields.includes(key));
export function parseSubagentSettings(raw: unknown, allowBlank = false): SubagentSettings | undefined {
  const value = object(raw); if (!value || !only(value, [...SUBAGENT_KINDS])) return;
  const result = {} as SubagentSettings;
  for (const kind of SUBAGENT_KINDS) {
    const row = object(value[kind]);
    if (!row || !only(row, ['modelKey', 'thinking']) || typeof row.modelKey !== 'string' || row.modelKey.length > 1000 || (!allowBlank && !row.modelKey.trim()) || typeof row.thinking !== 'string' || !(THINKING_LEVELS as readonly string[]).includes(row.thinking) && !(allowBlank && row.thinking === '')) return;
    result[kind] = { modelKey: row.modelKey, thinking: row.thinking };
  }
  return result;
}
export function validateSubagentSettings(raw: unknown, models: readonly ModelInfo[]): SubagentSettings {
  const settings = parseSubagentSettings(raw);
  if (!settings) throw new Error('Choose a model and thinking level for both Explore and Work.');
  for (const kind of SUBAGENT_KINDS) {
    const model = models.find(m => m.key === settings[kind].modelKey);
    if (!model) throw new Error(`${kind === 'explore' ? 'Explore' : 'Work'}: choose an available model. Reconnect its provider if needed.`);
    if (!(model.levels ?? ['off']).includes(settings[kind].thinking)) throw new Error(`${kind === 'explore' ? 'Explore' : 'Work'}: choose a thinking level supported by that model.`);
  }
  return settings;
}
export function parseSubagentSetup(raw: unknown, historical = false): SubagentSetup | undefined {
  const v = object(raw); if (!v || !only(v, ['id', 'botId', 'createdAt', 'finishedAt', 'status', 'phase', 'mode', 'defaults', 'partialChanges', 'rootId', 'taskId'])) return;
  const defaults = parseSubagentSettings(v.defaults, true);
  if (!defaults || typeof v.id !== 'string' || !v.id || v.id.length > 200 || typeof v.botId !== 'string' || !v.botId || v.botId.length > 200 || !Number.isSafeInteger(v.createdAt) || v.finishedAt !== undefined && !Number.isSafeInteger(v.finishedAt) || !['pending','saved','cancelled','interrupted'].includes(String(v.status)) || !['workspace','models'].includes(String(v.phase)) || !['configure','run','retry'].includes(String(v.mode)) || v.partialChanges !== undefined && typeof v.partialChanges !== 'boolean') return;
  for (const key of ['rootId', 'taskId']) if (v[key] !== undefined && (typeof v[key] !== 'string' || (v[key] as string).length > 200)) return;
  return { ...(v as unknown as SubagentSetup), defaults, status: historical && v.status === 'pending' ? 'interrupted' : v.status as SubagentSetup['status'] };
}
