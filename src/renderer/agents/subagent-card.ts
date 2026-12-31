import type { SubagentAction, SubagentProgress, SubagentState } from '../../shared/agents/subagent-progress.js';

const labels: Record<SubagentState, string> = { running: 'Working', completed: 'Done', failed: 'Failed', stopped: 'Stopped' };
const svg = (path: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const icons = { completed: svg('<path d="m5 12 4 4L19 6"/>'), failed: svg('<path d="m6 6 12 12M18 6 6 18"/>'), stopped: svg('<rect x="6" y="6" width="12" height="12" rx="2"/>'), chevron: svg('<path d="m8 5 7 7-7 7"/>') };
function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag); node.className = className; node.textContent = text; return node;
}
function indicator(state: SubagentState): HTMLElement {
  const node = element('span', `subagent-indicator${state === 'running' ? ' subagent-spinner' : ''}`);
  node.setAttribute('aria-hidden', 'true'); if (state !== 'running') node.innerHTML = icons[state]; return node;
}
function abstractGlyph(agent: 'explore' | 'work'): string {
  return agent === 'explore' ? '<span class="subagent-orbit"><i></i><i></i><i></i></span><span class="subagent-core"></span>' : '<span class="subagent-tiles"><i></i><i></i><i></i><i></i></span>';
}
export function subagentElapsed(progress: SubagentProgress, now = Date.now()): string {
  const seconds = Math.max(0, Math.floor(((progress.finishedAt ?? now) - progress.startedAt) / 1000));
  return seconds < 1 ? '<1s' : seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
export function subagentActivity(action: SubagentAction): { label: string; file: string } {
  const names: Record<string, string> = { workspace_info: 'Inspect workspace', list_files: 'Browse files', read_file: 'Read files', search_files: 'Search project', write_file: 'Create or update file', edit_file: 'Edit file', delete_file: 'Delete file', run_shell: 'Run task step', run_project_task: 'Run project task' };
  const fileTools = new Set(['read_file', 'write_file', 'edit_file', 'delete_file']);
  const file = fileTools.has(action.tool) ? action.detail.split(/[\\/]/).filter(Boolean).at(-1)?.slice(0, 70) ?? '' : '';
  return { label: names[action.tool] ?? 'Perform action', file };
}
export interface SubagentActivityGroup { key: string; label: string; files: string[]; count: number; state: SubagentState; }
export function groupedSubagentActivities(actions: SubagentAction[]): SubagentActivityGroup[] {
  const groups: SubagentActivityGroup[] = [];
  for (const action of actions) {
    const view = subagentActivity(action), previous = groups.at(-1);
    if (previous && previous.label === view.label && previous.state === action.state) {
      previous.count++; if (view.file && !previous.files.includes(view.file)) previous.files.push(view.file);
    } else groups.push({ key: action.id, label: view.label, files: view.file ? [view.file] : [], count: 1, state: action.state });
  }
  return groups;
}
export class SubagentCard {
  readonly element = element('details', 'subagent-card');
  private readonly summary = element('summary', 'subagent-summary');
  private readonly glyph = element('span', 'subagent-glyph');
  private readonly profile = element('strong', 'subagent-profile');
  private readonly preview = element('span', 'subagent-preview');
  private readonly current = element('span', 'subagent-current');
  private readonly status = element('span', 'subagent-status');
  private readonly elapsed = element('span', 'subagent-elapsed');
  private readonly body = element('div', 'subagent-body');
  private signature = '';
  private glyphKey = '';
  private progress?: SubagentProgress;
  constructor(open = false, onToggle: (open: boolean) => void = () => {}) {
    this.element.open = open; this.summary.setAttribute('aria-expanded', String(open)); this.glyph.setAttribute('aria-hidden', 'true');
    const copy = element('span', 'subagent-copy'), heading = element('span', 'subagent-heading'), meta = element('span', 'subagent-meta'), chevron = element('span', 'subagent-chevron');
    heading.append(this.profile, this.preview); copy.append(heading, this.current); meta.append(this.status, this.elapsed); chevron.innerHTML = icons.chevron;
    this.status.setAttribute('role', 'status'); this.status.setAttribute('aria-live', 'polite');
    this.current.setAttribute('aria-live', 'polite'); this.current.setAttribute('aria-atomic', 'true');
    this.summary.append(this.glyph, copy, meta, chevron); this.element.append(this.summary, this.body);
    this.element.addEventListener('toggle', () => { this.summary.setAttribute('aria-expanded', String(this.element.open)); onToggle(this.element.open); });
  }
  update(progress: SubagentProgress): void {
    this.progress = progress; this.element.dataset.subagentId = progress.id; this.element.dataset.state = progress.state; this.element.dataset.agent = progress.agent;
    this.profile.textContent = progress.agent === 'explore' ? 'Explore' : 'Work';
    const title = (progress.task.split('\n').find(line => line.trim()) ?? 'Delegated task').replace(/\s+/g, ' ').replace(/:\s*$/, '').slice(0, 72);
    this.preview.textContent = title; this.preview.removeAttribute('title');
    const glyphKey = `${progress.agent}:${progress.state}`;
    if (this.glyphKey !== glyphKey) { this.glyphKey = glyphKey; this.glyph.innerHTML = progress.state === 'running' ? abstractGlyph(progress.agent) : icons[progress.state]; }
    const active = [...progress.actions].reverse().find(action => action.state === 'running'), activity = active ? subagentActivity(active) : undefined;
    const current = progress.state === 'running' ? activity ? `${activity.label}${activity.file ? ` · ${activity.file}` : ''}` : progress.actions.length ? 'Reviewing results…' : 'Getting started…' : '';
    if (this.current.textContent !== current) this.current.textContent = current; this.current.hidden = !current;
    if (this.status.textContent !== labels[progress.state]) this.status.textContent = labels[progress.state];
    this.tick();
    const signature = JSON.stringify([progress.actions, progress.omittedActions, progress.state]);
    if (signature === this.signature) return; this.signature = signature;
    const list = element('ol', 'subagent-actions'); list.setAttribute('aria-label', `${this.profile.textContent} activity`);
    for (const group of groupedSubagentActivities(progress.actions)) {
      const row = element('li', 'subagent-action'); row.dataset.actionId = group.key; row.dataset.state = group.state;
      const copy = element('span', 'subagent-action-copy'); copy.append(element('span', 'subagent-action-label', group.label));
      if (group.files.length) copy.append(element('span', 'subagent-action-detail', group.files.slice(0, 2).join(', ') + (group.files.length > 2 ? ` +${group.files.length - 2}` : '')));
      row.append(indicator(group.state), copy);
      if (group.count > 1) row.append(element('span', 'subagent-action-count', `×${group.count}`));
      row.setAttribute('aria-label', `${group.label}${group.files.length ? ': ' + group.files.join(', ') : ''}, ${labels[group.state]}${group.count > 1 ? ', ' + group.count + ' actions' : ''}`);
      list.append(row);
    }
    this.body.replaceChildren(list);
    if (!progress.actions.length) this.body.append(element('p', 'subagent-empty', progress.state === 'running' ? 'Preparing the task…' : 'No file or command actions.'));
    if (progress.omittedActions) this.body.append(element('p', 'subagent-empty', `+${progress.omittedActions} earlier actions`));
    if (progress.state === 'failed' || progress.state === 'stopped') this.body.append(element('p', 'subagent-outcome', progress.state === 'stopped' ? 'Stopped. Earlier changes are not undone.' : 'Task failed. See the bot’s reply for details.'));
  }
  tick(now = Date.now()): void {
    if (!this.progress) return;
    const text = subagentElapsed(this.progress, now); if (this.elapsed.textContent !== text) this.elapsed.textContent = text;
  }
}
