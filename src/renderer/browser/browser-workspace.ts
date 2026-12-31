import type { Approval, Bot, BrowserView, QnaBatch, TabInfo } from '../../shared/contracts/ipc.js';
import type { AnnotationTarget, HtmlAnnotations } from '../../shared/browser/browser-annotations.js';
import { markdown } from '../chat/markdown.js';
import { QnaCard } from '../agents/qna.js';
import { canRememberAction, type ApprovalDecision } from '../../shared/security/permissions.js';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
function node<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const value = document.createElement(tag); value.className = className; value.textContent = text; return value;
}
function tabName(tab: TabInfo): string {
  if (tab.title && tab.title !== 'New Tab') return tab.title;
  try { const url = new URL(tab.url); return url.protocol === 'file:' ? decodeURIComponent(url.pathname.split('/').pop()!) : url.hostname || 'New Tab'; }
  catch { return 'New Tab'; }
}
interface Draft { botId: string; tabId: number; text: string; editingId?: string; open: boolean; }
interface Requests { approvals: Approval[]; questions: QnaBatch[]; }
function areaName(target: AnnotationTarget, index: number): string {
  const text = target.text.replace(/\s+/g, ' ').trim();
  if (text) return text.length > 90 ? `${text.slice(0, 90)}…` : text;
  const names: Record<string, string> = { img: 'Image', svg: 'Drawing', canvas: 'Drawing', button: 'Button', a: 'Link', iframe: 'Embedded content', body: 'Whole page', html: 'Whole page' };
  return names[target.tag] ?? `Area ${index + 1}`;
}
function commentActivity(value: string): string {
  if (/reply|summari/i.test(value)) return 'Preparing an update for you…';
  if (/read|inspect|search|check/i.test(value)) return 'Reviewing your page…';
  if (/writ|edit|sav|creat/i.test(value)) return 'Making your changes…';
  if (/reload|navigat|preview/i.test(value)) return 'Refreshing the preview…';
  if (/connect|start/i.test(value)) return 'Getting started…';
  return 'Working through your comments…';
}

export class BrowserWorkspaceUI {
  private browser: BrowserView | null = null;
  private bot?: Bot;
  private busy = false;
  private expanded = false;
  private drafts = new Map<string, Draft>();
  private pending = new Set<string>();
  private tabsSignature = '';
  private selectionSignature = '';
  private commentsSignature = '';
  private progressSignature = '';
  private approvalSignature = '';
  private requests: Requests = { approvals: [], questions: [] };
  private questionCards = new Map<string, QnaCard>();
  private modeRequests = new Set<string>();

  constructor(private action: (name: string, payload: unknown) => Promise<unknown>, private confirm: (title: string, message: string) => Promise<boolean>) {
    $('annotation-toggle').onclick = () => void this.toggle();
    $('annotation-close').onclick = () => void this.toggle(false);
    const input = $<HTMLTextAreaElement>('annotation-comment');
    input.oninput = () => { const draft = this.draft; if (draft) draft.text = input.value; this.editor(); };
    input.onkeydown = event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void this.save(); } };
    $('annotation-save').onclick = () => void this.save();
    $('annotation-cancel').onclick = () => { const draft = this.draft; if (draft) { draft.text = ''; delete draft.editingId; } this.editor(); };
    $('annotation-send').onclick = () => void this.send();
    $('annotation-response').onclick = event => {
      const link = (event.target as Element).closest<HTMLAnchorElement>('a');
      if (link) { event.preventDefault(); void this.action('link:open', { url: link.href }); }
    };
  }

  private get annotations(): HtmlAnnotations | undefined { return this.browser?.annotations ?? undefined; }
  private get key(): string { return JSON.stringify([this.bot?.id, this.browser?.activeTabId, this.annotations?.key]); }
  private get draft(): Draft | undefined { return this.drafts.get(this.key); }
  private payload() { return { botId: this.bot!.id, tabId: this.browser!.activeTabId, documentId: this.annotations!.documentId }; }

  render(browser: BrowserView | null, bot: Bot, busy: boolean, expanded: boolean, requests: Requests = { approvals: [], questions: [] }): void {
    this.browser = browser; this.bot = bot; this.busy = busy; this.expanded = expanded; this.requests = requests;
    const tabs = browser?.tabs ?? [], ids = new Set(tabs.map(tab => tab.id));
    for (const [key, draft] of this.drafts) if (draft.botId === bot.id && !ids.has(draft.tabId)) this.drafts.delete(key);
    if (this.annotations && !this.draft) this.drafts.set(this.key, { botId: bot.id, tabId: browser!.activeTabId!, text: '', open: false });
    this.tabs(tabs); this.panel(); this.syncMode();
  }

  handlesApproval(approval: Approval, browser: BrowserView | null, expanded: boolean): boolean {
    const state = browser?.annotations, run = state?.progress;
    const draft = this.drafts.get(JSON.stringify([browser?.botId, browser?.activeTabId, state?.key]));
    return !!expanded && !!draft?.open && run?.state === 'running' && approval.status === 'pending' && approval.botId === browser?.botId && approval.rootId === run.rootId;
  }

  hide(): void { $('browser-tabs').classList.add('hidden'); $('annotation-panel').classList.add('hidden'); }

  private tabs(tabs: TabInfo[]): void {
    const root = $('browser-tabs'); root.classList.toggle('hidden', !tabs.length && !this.expanded);
    const signature = JSON.stringify([this.bot!.id, this.browser?.activeTabId, tabs, this.busy, this.expanded]);
    if (signature === this.tabsSignature) return; this.tabsSignature = signature;
    const focused = root.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.tabFocus : undefined;
    root.replaceChildren();
    for (const tab of tabs) {
      const active = tab.id === this.browser?.activeTabId, label = tabName(tab), item = node('div', 'browser-tab'); item.classList.toggle('active', active); item.setAttribute('role', 'presentation');
      const select = node('button', 'browser-tab-select'); select.setAttribute('role', 'tab'); select.setAttribute('aria-selected', String(active));
      select.setAttribute('aria-controls', this.expanded ? 'browser-surface' : 'screen-surface'); select.tabIndex = active ? 0 : -1;
      select.dataset.tabId = String(tab.id); select.dataset.tabFocus = `select-${tab.id}`; select.title = `${label}\n${tab.url}`;
      select.append(node('span', 'browser-tab-symbol', tab.loading ? '◌' : tab.private ? '◈' : tab.url.startsWith('file:') ? '▤' : '▣'), node('span', 'browser-tab-title', label));
      if (tab.annotationCount) select.append(node('span', 'browser-tab-comments', String(tab.annotationCount)));
      select.onclick = () => void this.action('browser:tab-switch', { botId: this.bot!.id, tabId: tab.id });
      select.onkeydown = event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault(); const index = tabs.findIndex(value => value.id === tab.id);
        const next = event.key === 'Home' ? tabs[0]! : event.key === 'End' ? tabs[tabs.length - 1]! : tabs[(index + (event.key === 'ArrowLeft' ? tabs.length - 1 : 1)) % tabs.length]!;
        void this.action('browser:tab-switch', { botId: this.bot!.id, tabId: next.id });
        root.querySelector<HTMLButtonElement>(`[data-tab-id="${next.id}"]`)?.focus();
      };
      const close = node('button', 'browser-tab-close', '×'); close.dataset.tabFocus = `close-${tab.id}`; close.dataset.closeTab = String(tab.id); close.setAttribute('aria-label', `Close ${label}`);
      close.disabled = this.busy; close.title = this.busy ? 'Wait for this bot to finish before closing tabs.' : `Close ${label}`;
      close.onclick = () => void this.closeTab(tab); item.append(select, close); root.append(item);
    }
    const add = node('button', 'browser-tab-new', '+'); add.dataset.tabFocus = 'new'; add.setAttribute('aria-label', 'New browser tab'); add.title = tabs.length >= 8 ? 'At most 8 tabs can be open.' : 'New browser tab'; add.disabled = tabs.length >= 8;
    add.onclick = () => void this.action('browser:tab-new', { botId: this.bot!.id }); root.append(add);
    if (focused) (root.querySelector<HTMLButtonElement>(`[data-tab-focus="${focused}"]`) ?? root.querySelector<HTMLButtonElement>('.active [role=tab]') ?? add).focus({ preventScroll: true });
  }

  private async closeTab(tab: TabInfo): Promise<void> {
    const botId = this.bot!.id, typed = [...this.drafts.values()].some(draft => draft.botId === botId && draft.tabId === tab.id && !!draft.text.trim());
    if ((tab.annotationCount || typed) && !await this.confirm('Discard this tab’s comments?', 'Closing this tab discards its unsent comments and page state.')) return;
    await this.action('browser:tab-close', { botId, tabId: tab.id });
  }

  private panel(): void {
    const state = this.annotations, draft = this.draft, toggle = $<HTMLButtonElement>('annotation-toggle');
    toggle.classList.toggle('hidden', !state); toggle.disabled = !draft?.open && (!state?.available || this.pending.has(this.key));
    toggle.title = draft?.open ? 'Close comments and return to the page' : state?.reason || 'Leave comments for your bot'; toggle.setAttribute('aria-pressed', String(!!draft?.open));
    $('annotation-panel').classList.toggle('hidden', !state || !draft?.open || !this.expanded);
    if (!state || !draft) return;
    $('annotation-hint').textContent = state.reason || (this.busy ? 'You can keep adding comments while your bot works.' : 'Tell your bot what you’d like to change.');
    const selectionSignature = JSON.stringify([this.key, state.selection, state.available, state.enabled]);
    if (selectionSignature !== this.selectionSignature) {
      this.selectionSignature = selectionSignature; const root = $('annotation-selection'); root.replaceChildren();
      if (!state.selection.length) root.append(node('p', 'hint', 'Click an area of the page to select it.'));
      state.selection.forEach((target, index) => {
        const item = node('div', 'annotation-target'), description = node('span', '', areaName(target, index)), parent = node('button', 'annotation-parent', '↑');
        parent.title = 'Choose a larger area'; parent.setAttribute('aria-label', `Choose a larger area around selection ${index + 1}`); parent.disabled = !state.available || !state.enabled;
        parent.onclick = () => void this.action('browser:annotation-parent', { ...this.payload(), index }); item.append(description, parent); root.append(item);
      });
    }
    const commentsSignature = JSON.stringify([this.key, state.comments, state.available]);
    if (commentsSignature !== this.commentsSignature) {
      this.commentsSignature = commentsSignature; const root = $('annotation-comments'); root.replaceChildren();
      if (!state.comments.length) root.append(node('p', 'hint', 'Your comments will appear here.'));
      state.comments.forEach((comment, index) => {
        const card = node('section', 'annotation-card'); card.dataset.commentId = comment.id;
        card.append(node('strong', '', `Comment ${index + 1}${comment.sending ? ' · In progress' : ''}`), node('p', '', comment.comment));
        const areas = node('details', 'annotation-components'); areas.append(node('summary', '', `Applies to ${comment.targets.length} area${comment.targets.length === 1 ? '' : 's'}`));
        comment.targets.forEach((target, index) => areas.append(node('span', '', areaName(target, index)))); card.append(areas);
        const edit = node('button', 'secondary', 'Edit'), remove = node('button', 'secondary', 'Remove'), actions = node('div', 'annotation-card-actions');
        edit.disabled = remove.disabled = !!comment.sending || !state.available;
        edit.onclick = () => { draft.text = comment.comment; draft.editingId = comment.id; this.editor(); $('annotation-comment').focus(); };
        remove.onclick = () => void this.action('browser:annotation-remove', { ...this.payload(), id: comment.id }); actions.append(edit, remove); card.append(actions); root.append(card);
      });
    }
    if (draft.editingId && !state.comments.some(note => note.id === draft.editingId)) { delete draft.editingId; draft.text = ''; }
    this.progress(); this.editor();
  }

  private progress(): void {
    const run = this.annotations?.progress, root = $('annotation-progress'); root.classList.toggle('hidden', !run);
    const approvals = run?.state === 'running' ? this.requests.approvals.filter(approval => approval.botId === this.bot?.id && approval.rootId === run.rootId && approval.status === 'pending') : [];
    const questions = run?.state === 'running' ? this.requests.questions.filter(batch => batch.botId === this.bot?.id && batch.rootId === run.rootId && batch.status === 'pending') : [];
    const signature = JSON.stringify([this.key, run, approvals.length, questions.length]);
    if (signature !== this.progressSignature) {
      this.progressSignature = signature;
      if (run) {
        const waiting = !!approvals.length || !!questions.length; root.dataset.state = waiting ? 'waiting' : run.state;
        $('annotation-progress-title').textContent = run.state === 'done' ? 'Your bot has finished' : run.state === 'failed' ? 'Couldn’t finish' : run.state === 'stopped' ? 'Stopped' : waiting ? 'Your bot needs your input' : `${this.bot!.name} is working on your comments`;
        $('annotation-progress-status').textContent = run.state === 'running' ? approvals.length ? 'Please allow or decline the change below.' : questions.length ? 'Answer below so your bot can continue.' : commentActivity(run.activity) : run.state === 'done' ? 'The latest update is below.' : 'Your comments are saved. You can send them again.';
        $('annotation-progress-error').textContent = run.error ?? ''; $('annotation-progress-error').classList.toggle('hidden', !run.error);
        const reply = $('annotation-response'); reply.classList.toggle('hidden', !run.reply); reply.replaceChildren();
        if (run.reply) reply.append(markdown(run.reply));
      }
    }
    const approvalSignature = JSON.stringify([this.key, approvals]);
    if (approvalSignature !== this.approvalSignature) {
      this.approvalSignature = approvalSignature; const list = $('annotation-approvals'); list.replaceChildren();
      for (const approval of approvals) {
        const card = node('section', 'annotation-approval'); card.dataset.approvalId = approval.id;
        card.append(node('strong', '', 'Permission to continue'), node('p', '', approval.description));
        if (approval.args) { const details = node('details'), summary = node('summary', '', 'View details'); details.append(summary, node('pre', '', approval.args)); card.append(details); }
        const remember = canRememberAction(approval.tool);
        const controls = node('div', 'annotation-card-actions'), allow = node('button', 'primary', remember ? 'Allow action type' : 'Allow once'), deny = node('button', 'secondary', 'Don’t allow');
        allow.title = remember ? 'Allow this kind of action for this bot and its subagents in the current workspace until app exit, workspace change, or Revoke.' : 'This action requires your permission every time.';
        if (remember) card.append(node('p', 'hint', 'Remember this action type for this bot and workspace during this app session. You can revoke it in Permissions.'));
        const respond = async (decision: ApprovalDecision) => { allow.disabled = deny.disabled = true; try { await this.action('approval:respond', { id: approval.id, decision }); } finally { allow.disabled = deny.disabled = false; } };
        allow.onclick = () => void respond(remember ? 'allow-similar' : 'allow'); deny.onclick = () => void respond('deny'); controls.append(allow, deny); card.append(controls); list.append(card);
      }
    }
    const wanted = new Set(questions.map(batch => batch.id)), list = $('annotation-questions');
    for (const [id, card] of this.questionCards) if (!wanted.has(id)) { card.element.remove(); this.questionCards.delete(id); }
    for (const batch of questions) {
      let card = this.questionCards.get(batch.id);
      if (!card) { card = new QnaCard(batch, this.action, 'A question from your bot'); this.questionCards.set(batch.id, card); list.append(card.element); }
      card.update(batch);
    }
  }

  private editor(): void {
    const draft = this.draft, state = this.annotations; if (!draft || !state) return;
    const pending = this.pending.has(this.key), input = $<HTMLTextAreaElement>('annotation-comment');
    if (input.value !== draft.text) input.value = draft.text; input.disabled = pending || !state.available;
    const valid = !!draft.text.trim() && (!!draft.editingId || !!state.selection.length);
    const save = $<HTMLButtonElement>('annotation-save'); save.textContent = draft.editingId ? 'Save comment' : 'Add comment'; save.disabled = pending || !state.available || !valid;
    $('annotation-cancel').classList.toggle('hidden', !draft.editingId);
    const send = $<HTMLButtonElement>('annotation-send'); send.disabled = pending || this.busy || !state.available || (!valid && !state.comments.some(note => !note.sending)) || (!!draft.text.trim() && !valid);
    send.textContent = pending ? 'Sending…' : this.annotations?.progress?.state === 'running' ? 'Working on your comments…' : 'Send comments';
    send.title = this.busy ? 'You can keep adding comments. Send them when your bot finishes.' : 'Send your comments to this bot';
  }

  private async mode(enabled: boolean): Promise<boolean> {
    if (!this.annotations) return false;
    return await this.action('browser:annotation-mode', { ...this.payload(), enabled }) === true;
  }
  private syncMode(): void {
    if (!this.draft?.open || !this.annotations?.available || this.annotations.enabled || this.modeRequests.has(this.key)) return;
    const key = this.key; this.modeRequests.add(key);
    void this.mode(true).finally(() => this.modeRequests.delete(key));
  }
  private async toggle(open = !this.draft?.open): Promise<void> {
    const draft = this.draft; if (!draft) return;
    if (!open) { draft.open = false; this.panel(); await this.mode(false); }
    else if (await this.mode(true)) { draft.open = true; this.panel(); }
  }
  private async save(): Promise<boolean> {
    const draft = this.draft; if (!draft || $<HTMLButtonElement>('annotation-save').disabled) return false;
    const key = this.key, payload = { ...this.payload(), comment: draft.text, ...(draft.editingId ? { id: draft.editingId } : {}) };
    this.pending.add(key); this.editor();
    try {
      if (await this.action('browser:annotation-save', payload) !== true) return false;
      draft.text = ''; delete draft.editingId; return true;
    } finally { this.pending.delete(key); this.panel(); }
  }
  private async send(): Promise<void> {
    if ($<HTMLButtonElement>('annotation-send').disabled) return;
    const key = this.key, payload = this.payload();
    if (this.draft?.text.trim() && !await this.save()) return;
    this.pending.add(key); this.editor();
    try { await this.action('browser:annotations-send', payload); }
    finally { this.pending.delete(key); this.panel(); }
  }
}
