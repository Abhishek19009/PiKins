import type { ModelInfo } from '../../shared/contracts/ipc.js';
import { SUBAGENT_KINDS, SUBAGENT_SETUP_DESCRIPTION, type SubagentSetup, type SubagentSettings, type SubagentKind } from '../../shared/agents/subagent-setup.js';
import { ModelSelect } from '../providers/model-select.js';
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => { const node = document.createElement(tag); node.className = cls; node.textContent = text; return node; };
type Send = (name: string, payload: unknown) => Promise<unknown>;
interface Row { model: HTMLSelectElement; picker: ModelSelect; thinking: HTMLSelectElement; error: HTMLElement; thinkingSignature?: string; }

export class SubagentSetupCard {
  readonly element = el('section', 'subagent-setup-card');
  private readonly title = el('strong', 'subagent-setup-title');
  private readonly description = el('p', 'subagent-setup-description', SUBAGENT_SETUP_DESCRIPTION);
  private readonly workspace = el('p', 'subagent-setup-workspace', 'Explore and Work are available, but need a coding workspace before they can run. Choose a folder first.');
  private readonly form = el('form', 'subagent-setup-form');
  private readonly rows = new Map<SubagentKind, Row>();
  private readonly warning = el('p', 'subagent-setup-warning', 'Work may have made partial changes. Save & retry starts a fresh invocation; completed changes are not undone.');
  private readonly note = el('p', 'subagent-setup-note', 'Saved separately for this bot. Changes apply to new invocations only.');
  private readonly error = el('p', 'subagent-setup-error');
  private readonly cancel = el('button', 'secondary', 'Cancel');
  private readonly save = el('button', 'primary');
  private readonly modelsButton = el('button', 'subagent-setup-models', 'Models & providers');
  private readonly summary = el('p', 'subagent-setup-summary');
  private request: SubagentSetup;
  private draft: SubagentSettings;
  private models: readonly ModelInfo[] = [];
  private busy = false;
  private initializedModels = false;
  constructor(request: SubagentSetup, private send: Send, openModels: () => void) {
    this.request = request; this.draft = structuredClone(request.defaults); this.initializedModels = request.phase === 'models';
    this.element.dataset.setupId = request.id; this.element.dataset.botId = request.botId;
    this.element.setAttribute('aria-label', 'Explore and Work configuration');
    this.error.setAttribute('role', 'alert'); this.summary.setAttribute('role', 'status');
    for (const kind of SUBAGENT_KINDS) {
      const section = el('fieldset', 'subagent-setup-agent'), legend = el('legend', '', kind === 'explore' ? 'Explore' : 'Work');
      const model = el('select', 'input'), thinking = el('select', 'input'), modelLabel = el('label', 'field-label', 'Model'), thinkingLabel = el('label', 'field-label', 'Thinking');
      model.id = `setup-${request.id}-${kind}-model`; thinking.id = `setup-${request.id}-${kind}-thinking`;
      modelLabel.htmlFor = model.id; thinkingLabel.htmlFor = thinking.id; model.required = thinking.required = true;
      model.dataset.agent = thinking.dataset.agent = kind; model.dataset.field = 'model'; thinking.dataset.field = 'thinking';
      const picker = new ModelSelect(model, `${legend.textContent} model`), modelField = el('div', 'subagent-setup-model-field'), thinkingField = el('div', 'subagent-setup-thinking-field');
      const error = el('p', 'subagent-setup-row-error'); error.id = `setup-${request.id}-${kind}-error`; thinking.setAttribute('aria-describedby', error.id); model.setAttribute('aria-describedby', error.id);
      modelField.append(modelLabel, picker.element, model); thinkingField.append(thinkingLabel, thinking); section.append(legend, modelField, thinkingField, error); this.form.append(section);
      this.rows.set(kind, { model, picker, thinking, error });
      picker.reload = () => this.refreshRows();
      model.onchange = () => { this.draft[kind].modelKey = model.value; const levels = this.models.find(m => m.key === model.value)?.levels ?? ['off']; if (!levels.includes(this.draft[kind].thinking)) this.draft[kind].thinking = levels.length === 1 ? levels[0]! : ''; this.error.textContent = ''; this.refreshRows(); };
      thinking.onchange = () => { this.draft[kind].thinking = thinking.value; this.error.textContent = ''; this.refreshRows(); };
    }
    const actions = el('div', 'subagent-setup-actions'), buttons = el('div', 'subagent-setup-buttons');
    this.cancel.type = this.modelsButton.type = 'button'; this.save.type = 'submit';
    this.modelsButton.onclick = openModels; buttons.append(this.cancel, this.save); actions.append(this.modelsButton, buttons);
    this.form.append(this.note, this.warning, this.error, actions); this.element.append(this.title, this.description, this.workspace, this.form, this.summary);
    this.cancel.onclick = () => { void this.act('subagent-setup:cancel'); };
    this.form.onsubmit = event => { event.preventDefault(); if (!this.save.disabled) void this.act(this.request.phase === 'workspace' ? 'subagent-setup:workspace' : 'subagent-setup:save'); };
  }
  private async act(name: string): Promise<void> {
    if (this.busy || this.request.status !== 'pending') return;
    this.busy = true; this.error.textContent = ''; this.refreshRows();
    try { await this.send(name, { botId: this.request.botId, id: this.request.id, ...(name === 'subagent-setup:save' ? { settings: structuredClone(this.draft) } : {}) }); }
    catch (error) { this.error.textContent = error instanceof Error ? error.message : 'Could not update subagent setup. Try again.'; }
    finally { this.busy = false; this.refreshRows(); }
  }
  update(request: SubagentSetup, models: readonly ModelInfo[], botName: string): void {
    if (!this.initializedModels && request.phase === 'models' || request.status === 'saved') this.draft = structuredClone(request.defaults);
    if(request.phase==='models')this.initializedModels=true;
    this.request = request; this.models = models;
    this.title.textContent = `Configure subagents · ${botName}`;
    this.element.dataset.status = request.status; this.element.dataset.phase = request.phase;
    const pending = request.status === 'pending';
    this.description.classList.toggle('hidden', !pending); this.workspace.classList.toggle('hidden', !pending || request.phase !== 'workspace'); this.form.classList.toggle('hidden', !pending); this.summary.classList.toggle('hidden', pending);
    this.summary.textContent = request.status === 'saved' ? `Explore and Work settings confirmed for ${botName}.` : request.status === 'interrupted' ? 'Setup interrupted. Ask the bot to configure or invoke a subagent again.' : 'Setup cancelled. No configuration change or fallback work.';
    this.refreshRows();
  }
  private refreshRows(): void {
    const pending = this.request.status === 'pending', workspace = this.request.phase === 'workspace'; let valid = true;
    for (const [kind, row] of this.rows) {
      const value = this.draft[kind], model = this.models.find(m => m.key === value.modelKey), levels = model?.levels ?? ['off'];
      row.picker.setModels(this.models, 'Choose a model…');
      for(const option of row.model.querySelectorAll('option[data-unavailable]'))option.remove();
      if (value.modelKey && !model) { const option=Object.assign(new Option(`${value.modelKey} · unavailable`, value.modelKey), { disabled: true });option.dataset.unavailable='true';row.model.append(option); }
      row.model.disabled = !pending || this.busy || workspace;
      row.picker.setValue(value.modelKey);
      if (model && levels.length === 1 && !value.thinking) value.thinking = levels[0]!;
      const supported = !!model && levels.includes(value.thinking);
      const signature=JSON.stringify([levels,!supported?value.thinking:'']);
      if(row.thinkingSignature!==signature){
        row.thinking.replaceChildren(new Option('Choose thinking…', ''));row.thinking.options[0]!.disabled=true;
        for(const level of levels)row.thinking.add(new Option(level.charAt(0).toUpperCase()+level.slice(1),level));
        if(value.thinking&&!supported)row.thinking.add(Object.assign(new Option(`${value.thinking} · unavailable`,value.thinking),{disabled:true}));
        row.thinkingSignature=signature;
      }
      row.thinking.value = value.thinking; row.thinking.disabled = !pending || this.busy || workspace || !model || levels.length === 1;
      row.thinking.setAttribute('aria-invalid', String(!!model && !supported));
      row.error.textContent = workspace ? '' : value.modelKey && !model ? 'Model unavailable. Reconnect its provider or choose another.' : model && value.thinking && !supported ? 'Choose a supported thinking level.' : '';
      row.model.closest('fieldset')!.classList.toggle('hidden', workspace);
      valid = valid && !!model && supported;
    }
    this.note.classList.toggle('hidden', workspace); this.warning.classList.toggle('hidden', workspace || !this.request.partialChanges);
    this.modelsButton.classList.toggle('hidden', workspace); this.cancel.disabled = this.busy || !pending;
    this.save.textContent = this.busy ? 'Please wait…' : workspace ? 'Choose Workspace' : this.request.mode === 'configure' ? 'Save' : this.request.mode === 'retry' ? 'Save & retry' : 'Save & run';
    this.save.disabled = !pending || this.busy || !workspace && !valid;
    this.form.setAttribute('aria-busy', String(this.busy));
  }
  closePickers(): void { for (const row of this.rows.values()) row.picker.close(false); }
}
