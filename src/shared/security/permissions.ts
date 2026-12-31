export type ApprovalDecision = 'allow' | 'allow-similar' | 'allow-all' | 'allow-notebook' | 'allow-document-session' | 'deny';
export interface SessionPermissions { all: boolean; tools: string[]; }
const REMEMBERABLE = new Set(['click', 'type', 'key_press', 'screenshot', 'write_file', 'run_shell', 'run_project_task', 'outside_workspace_read', 'outside_workspace_list', 'outside_workspace_write', 'save_memory', 'create_routine']);
export function canRememberAction(tool: string): boolean { return REMEMBERABLE.has(tool); }
export function approvalDecision(value: unknown): value is ApprovalDecision {
  return typeof value === 'string' && ['allow', 'allow-similar', 'allow-all', 'allow-notebook', 'allow-document-session', 'deny'].includes(value);
}
