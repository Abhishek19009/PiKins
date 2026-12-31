export const SUBAGENT_PROGRESS = 'pikins.subagent-progress';
export const MAX_SUBAGENT_ACTIONS = 64;
export type SubagentState = 'running' | 'completed' | 'failed' | 'stopped';
export type SubagentActionState = 'running' | 'completed' | 'failed' | 'stopped';
export interface SubagentAction {
  id: string;
  tool: string;
  label: string;
  detail: string;
  state: SubagentActionState;
  startedAt: number;
  finishedAt?: number;
  error?: string;
}
export interface SubagentProgress {
  id: string;
  agent: 'explore' | 'work';
  task: string;
  state: SubagentState;
  startedAt: number;
  finishedAt?: number;
  actions: SubagentAction[];
  omittedActions: number;
  error?: string;
}
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const states = new Set(['running', 'completed', 'failed', 'stopped']);
const keys = (value: Record<string, unknown>, allowed: string[]) => Object.keys(value).every(key => allowed.includes(key));
const string = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max;
const time = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
export function subagentProgress(value: unknown): SubagentProgress | undefined {
  const v = object(value);
  if (!keys(v, ['id', 'agent', 'task', 'state', 'startedAt', 'finishedAt', 'actions', 'omittedActions', 'error']) || !string(v.id, 300) || !v.id || !['explore', 'work'].includes(String(v.agent)) || !string(v.task, 8000) || !states.has(String(v.state)) || !time(v.startedAt) || v.finishedAt !== undefined && !time(v.finishedAt) || v.error !== undefined && !string(v.error, 500) || !Array.isArray(v.actions) || v.actions.length > MAX_SUBAGENT_ACTIONS || !Number.isInteger(v.omittedActions) || Number(v.omittedActions) < 0) return;
  const ids = new Set<string>();
  for (const raw of v.actions) {
    const a = object(raw);
    if (!keys(a, ['id', 'tool', 'label', 'detail', 'state', 'startedAt', 'finishedAt', 'error']) || !string(a.id, 300) || !a.id || ids.has(a.id) || !string(a.tool, 80) || !string(a.label, 80) || !string(a.detail, 1000) || !states.has(String(a.state)) || !time(a.startedAt) || a.finishedAt !== undefined && !time(a.finishedAt) || a.error !== undefined && !string(a.error, 500)) return;
    ids.add(a.id);
  }
  return v as unknown as SubagentProgress;
}
export function startSubagent(id: string, agent: 'explore' | 'work', task: string, now = Date.now()): SubagentProgress {
  return { id, agent, task: task.length > 8000 ? task.slice(0, 7960) + '\n[Task truncated for display.]' : task, state: 'running', startedAt: now, actions: [], omittedActions: 0 };
}
export function describeSubagentAction(tool: string, args: unknown): Pick<SubagentAction, 'tool' | 'label' | 'detail'> {
  const p = object(args), labels: Record<string, string> = { workspace_info: 'Inspect workspace', list_files: 'List files', read_file: 'Read file', search_files: 'Search files', write_file: 'Write file', edit_file: 'Edit file', delete_file: 'Delete file', run_shell: 'Run command', run_project_task: 'Run project task' };
  const detail = tool === 'run_shell' ? String(p.command ?? '') : tool === 'run_project_task' ? `${p.manager ?? ''} ${p.manager === 'git' ? '' : 'run '}${p.script ?? ''}` : tool === 'search_files' ? `${p.query ?? ''}${p.path ? ` · ${p.path}` : ''}` : String(p.path ?? (tool === 'list_files' ? '.' : ''));
  return { tool: tool.slice(0, 80), label: labels[tool] ?? tool.slice(0, 80), detail: detail.slice(0, 1000) };
}
export function finishSubagent(progress: SubagentProgress, state: Exclude<SubagentState, 'running'>, error?: string, now = Date.now()): SubagentProgress {
  return { ...progress, state, finishedAt: now, ...(error ? { error: error.slice(0, 500) } : {}), actions: progress.actions.map(action => action.state === 'running' ? { ...action, state: state === 'completed' ? 'completed' : state, finishedAt: now } : { ...action }) };
}
export function mapSubagentText(progress: SubagentProgress, map: (value: string) => string): SubagentProgress {
  return { ...progress, task: map(progress.task).slice(0, 8000), ...(progress.error ? { error: map(progress.error).slice(0, 500) } : {}), actions: progress.actions.map(action => ({ ...action, label: map(action.label).slice(0, 80), detail: map(action.detail).slice(0, 1000), ...(action.error ? { error: map(action.error).slice(0, 500) } : {}) })) };
}
export function subagentCurrentAction(progress: SubagentProgress): string {
  const action = [...progress.actions].reverse().find(action => action.state === 'running');
  return action ? `${action.label}${action.detail ? ` · ${action.detail}` : ''}` : progress.state === 'running' ? (progress.actions.length ? 'Processing results…' : 'Starting delegated task…') : progress.state === 'completed' ? `Task completed · ${progress.actions.length + progress.omittedActions} action${progress.actions.length + progress.omittedActions === 1 ? '' : 's'}` : progress.error ?? (progress.state === 'stopped' ? 'Work was stopped. Completed actions are not undone.' : 'The delegated task failed.');
}
