export const MARIMO_VERSION = '0.25.1';
export const NOTEBOOK_MAX_BYTES = 2 * 1024 * 1024;
export const MARIMO_CATEGORIES=['developer tools','notebooks','data science'] as const;
export function marimoMatches(query:string,category=''):boolean {
  const search=query.trim().toLowerCase();
  return (!category||MARIMO_CATEGORIES.some(value=>value===category.toLowerCase()))&&(!search||'marimo reactive python notebooks jupyter alternative interactive data science'.includes(search));
}
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export const validNotebookId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
export function notebookLink(id: string): string {
  if (!validNotebookId(id)) throw new Error('Invalid notebook ID.');
  return `pikins-marimo://notebook/${id}`;
}
export function notebookIdFromLink(value: string): string | null {
  try {
    const url = new URL(value), id = url.pathname.slice(1);
    return url.protocol === 'pikins-marimo:' && url.hostname === 'notebook' && !url.username && !url.password && !url.port && !url.search && !url.hash && validNotebookId(id) ? id : null;
  } catch { return null; }
}
export interface NotebookInfo { id: string; name: string; createdAt: number; updatedAt: number; creatorId?: string; revision: string; }
export interface NotebookDocument extends NotebookInfo { content: string; link: string; live: boolean; }
export interface NotebookDiagnostic {
  severity: 'error' | 'warning'; category: 'validation' | 'breaking' | 'formatting' | 'runtime' | 'wasm';
  message: string; code?: string; rule?: string; line?: number; column?: number;
}
export interface NotebookValidation {
  passed: boolean; executed: false; errorCount: number; warningCount: number;
  diagnostics: NotebookDiagnostic[]; summary: string;
}
export interface NotebookWriteResult extends NotebookDocument { validation: NotebookValidation; }
export interface NotebookCheckResult extends NotebookValidation { id: string; revision: string; cached: boolean; }
export interface MarimoView {
  installed: boolean; installing: boolean; phase: string; error?: string; version: string;
  pythonDirectory: string; activeNotebookId: string | null; activeNotebookName: string | null;
  activeRequestId: string | null; executionBotIds: string[]; libraryRevision: number;
}
