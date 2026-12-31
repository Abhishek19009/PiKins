import type { DocfooWork } from './docfoo.js';

export function docfooErrorSummary(message: string): string {
  const clean = message.replace(/^Error invoking remote method ['"]app:action['"]:\s*(?:Error:\s*)?/i, '').replace(/^Error:\s*/i, '');
  const line = clean.split(/\r?\n/).find(value => value.trim())?.trim() || 'DocFoo could not finish this action.';
  return line.length > 120 ? `${line.slice(0, 117)}…` : line;
}

export function docfooStudyStatus(value: { loading: boolean; working: boolean; running: number; queued: number; failed: number; warning?: string }): { text: string; kind: 'idle' | 'busy' | 'warning' } {
  if (value.warning) return { text: value.warning, kind: 'warning' };
  if (value.running) return { text: `Responding · ${value.running} active${value.queued ? ` · ${value.queued} queued` : ''}`, kind: 'busy' };
  if (value.queued) return { text: `Queued · ${value.queued}`, kind: 'busy' };
  if (value.loading) return { text: 'Loading study tools…', kind: 'busy' };
  if (value.working) return { text: 'Updating comments…', kind: 'busy' };
  if (value.failed) return { text: `${value.failed} failed · send to retry`, kind: 'warning' };
  return { text: '', kind: 'idle' };
}

export function docfooWorkSummary(work: DocfooWork): string {
  if (work.status === 'failed') return docfooErrorSummary(work.message);
  if (work.status === 'cancelled' || work.status === 'interrupted') return work.importKind ? 'Import stopped.' : 'Stopped. Saved work was kept.';
  if (work.status === 'done') return work.importKind === 'kg' ? 'Graph imported and in use.' : work.importKind === 'resource' ? 'Collection imported.' : 'Ready for questions.';
  if (work.detail) return work.detail;
  const label = work.importKind ? `Importing ${work.importKind === 'kg' ? 'graph' : 'collection'}` : work.phase === 'preparing' ? 'Indexing collection' : 'Scanning documents';
  return work.status === 'queued' ? `${label} · queued` : `${label}…`;
}
