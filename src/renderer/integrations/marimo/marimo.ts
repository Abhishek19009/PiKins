import type { AppView, Approval, DialogOptions, LayoutRect } from '../../../shared/contracts/ipc.js';
import type { NotebookInfo, MarimoView } from '../../../shared/integrations/marimo/marimo.js';
import { notebookLink } from '../../../shared/integrations/marimo/marimo.js';
import { isDocfoo } from '../../../shared/docfoo/docfoo.js';
import { marimoIcon, setNotebookNames, configureNotebookLinks } from './marimo-links.js';
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => { const node = document.createElement(tag); node.className = cls; node.textContent = text; return node; };
interface Actions {
  send(name: string, payload?: unknown): Promise<unknown>;
  open(title: string, create: (body: HTMLElement) => void | (() => void), cls?: string): void;
  close(): void;
  view(): AppView | null;
  confirm(options: DialogOptions): Promise<boolean>;
  notify(text: string): void;
  blocked(): boolean;
}
export class MarimoUI {
  private cardHost?: HTMLElement;
  private cardSignature = '';
  private cardKind:'catalogue'|'installed'|'details'='catalogue';
  private libraryHost?: HTMLElement;
  private listSignature = '';
  private runningSignature = '';
  private popup?: { id: string; requestId: string; host: HTMLElement; approvals: HTMLElement; status: HTMLElement; ready: boolean; disposed: boolean; signature: string; bounds: string;pairBot:HTMLSelectElement;pairStatus:HTMLElement;ask:HTMLButtonElement;stop:HTMLButtonElement };
  constructor(private actions: Actions) { configureNotebookLinks(id => this.openNotebook(id)); }
  private state(): MarimoView | undefined { return this.actions.view()?.marimo; }
  private failure(error: unknown): void { this.actions.notify(error instanceof Error ? error.message : String(error)); }
  private async request(name: string, payload?: unknown): Promise<unknown> { try { return await this.actions.send(name, payload); } catch (error) { this.failure(error); return null; } }
  mount(host: HTMLElement,kind:'catalogue'|'installed'|'details'='catalogue'): void { this.cardHost = host;this.cardKind=kind; this.cardSignature = JSON.stringify(this.state()); this.drawCard(host); this.update(); }
  openDetails():void { this.actions.open('Marimo notebook plugin',body=>this.mount(body,'details'),'marimo-library-dialog'); }
  update(): void {
    const state = this.state(), signature = JSON.stringify(state);
    this.drawRunning(state);
    if (this.cardHost?.isConnected && signature !== this.cardSignature) { this.cardSignature = signature; this.drawCard(this.cardHost); }
    const librarySignature = JSON.stringify([state?.installed, state?.libraryRevision]);
    if (librarySignature !== this.listSignature) { this.listSignature = librarySignature; void this.loadNames(); if (this.libraryHost?.isConnected) void this.drawLibrary(this.libraryHost); }
    const popup = this.popup;
    if (popup && !popup.disposed) {
      const approvals = (this.actions.view()?.data.approvals ?? []).filter(approval => approval.status === 'pending' && approval.notebookId === popup.id), key = JSON.stringify([approvals, state?.executionBotIds, state?.activeRequestId]);
      if (key !== popup.signature) { popup.signature = key; popup.approvals.replaceChildren(); if (state?.activeNotebookId === popup.id) this.drawPermissions(popup.approvals, state); for (const approval of approvals) popup.approvals.append(this.approval(approval)); this.syncVisibility(); }
      if (popup.ready && state?.activeNotebookId !== popup.id) { popup.status.textContent = state?.error ?? 'Notebook kernel stopped. Close and reopen this popup to start a fresh session.'; popup.ready = false; }
      const teammate=this.actions.view()?.views.find(view=>view.bot.id===popup.pairBot.value);popup.ask.disabled=!popup.ready||!!teammate?.busy;popup.stop.disabled=!teammate?.busy;
      popup.pairStatus.textContent=teammate?.busy?`${teammate.bot.name}: ${teammate.activity}`:'Ask a bot to pair on these cells. Responses remain in its chat.';
    }
  }
  private drawPermissions(host: HTMLElement, state: MarimoView): void {
    for (const botId of state.executionBotIds ?? []) {
      const bot = this.actions.view()?.data.bots.find(item => item.id === botId), row = el('div', 'marimo-permission');
      row.append(el('span', '', `${bot?.name ?? 'Bot'}: Python allowed until this runtime terminates.`));
      const revoke = el('button', 'secondary', 'Revoke'); revoke.dataset.marimoRevoke = botId; revoke.title = 'Require approval for future Python calls; use Terminate to stop running code.';
      revoke.onclick = async () => { revoke.disabled=true; await this.request('marimo:revoke-execution', {id:state.activeNotebookId,requestId:state.activeRequestId,botId}); if(revoke.isConnected)revoke.disabled=false; this.update(); };
      row.append(revoke); host.append(row);
    }
  }
  private drawRunning(state: MarimoView | undefined): void {
    const host = document.getElementById('marimo-running'); if (!host) return;
    const key = JSON.stringify([state?.activeNotebookId,state?.activeNotebookName,state?.activeRequestId,state?.executionBotIds,this.actions.view()?.data.bots.map(bot=>[bot.id,bot.name])]);
    if (key === this.runningSignature) return; this.runningSignature=key; host.replaceChildren(); host.classList.toggle('hidden',!state?.activeNotebookId);
    if (!state?.activeNotebookId) return;
    const row=el('div','marimo-running-row'),name=el('strong','',`Notebook session · ${state.activeNotebookName}`),restore=el('button','secondary','Restore'),terminate=el('button','danger','Terminate');
    restore.dataset.marimoRestore='true'; terminate.dataset.marimoTerminate='true';
    restore.onclick=()=>this.openNotebook(state.activeNotebookId!,state.activeNotebookName??'Marimo notebook');terminate.onclick=()=>void this.terminate(state);
    row.append(marimoIcon(),name,restore,terminate);host.append(row);this.drawPermissions(host,state);
  }
  private async terminate(state: MarimoView): Promise<void> {
    if(await this.request('marimo:terminate',{id:state.activeNotebookId,requestId:state.activeRequestId})===true&&this.popup?.id===state.activeNotebookId)this.actions.close();
  }
  private async loadNames(): Promise<void> { try { const list = await this.actions.send('marimo:list') as NotebookInfo[]; setNotebookNames(list); } catch {  } }
  private drawCard(host: HTMLElement): void {
    host.replaceChildren(); const state = this.state(),details=this.cardKind==='details';
    if(this.cardKind==='installed'&&!state?.installed&&!state?.installing&&!state?.error){host.remove();return;}
    const card = el('section', 'plugin-card marimo-plugin'); card.dataset.plugin = 'marimo';
    const heading = el('div', 'plugin-card-heading'), logo = el('span', 'app-logo marimo-logo logo-loaded'), labels = el('div', 'plugin-card-labels'); logo.append(marimoIcon());
    labels.append(el('strong', '', 'Marimo notebooks'), el('small', '', state?.installed ? 'Local plugin · all bots' : 'Local plugin · no Composio account')); heading.append(logo, labels);
    const status = el('p', 'marimo-status', state?.phase ?? 'Not installed'); status.setAttribute('role', 'status');
    card.append(heading, el('p', '', 'Reactive Python notebooks with the full cell editor, interactive widgets, plots and live bot pairing.'), status);
    if (state?.error) { const error = el('p', 'marimo-error', state.error); error.setAttribute('role', 'alert'); card.append(error); }
    const buttons = el('div', 'button-row'), install = el('button', state?.installed ? 'secondary' : 'primary', state?.installed ? 'Repair' : 'Install Marimo'); install.id = 'marimo-install';
    install.disabled = state?.installing === true;
    install.onclick = async () => {
      if (!await this.actions.confirm({ title: state?.installed ? 'Repair Marimo?' : 'Install Marimo?', message: 'Create/reuse one PiKins Python venv using installed Python 3.10+ and install marimo[recommended] 0.25.1 from PyPI. Installs notebook, pairing and widget skills for every ordinary bot. Notebooks can run code with your account’s filesystem/network access; the venv is not a sandbox. No startup cell execution or automatic dependency installs.', confirmLabel: state?.installed ? 'Repair' : 'Install' })) return;
      install.disabled = true; await this.request('marimo:install'); this.update();
    }; buttons.append(install);
    if (state?.installing) { const cancel = el('button', 'secondary', 'Cancel installation'); cancel.id = 'marimo-cancel'; cancel.onclick = () => void this.request('marimo:cancel-install'); buttons.append(cancel); }
    if(state?.installed||details){const library = el('button', 'secondary', 'Notebooks'); library.id = 'marimo-library'; library.onclick = () => this.openLibrary(); buttons.append(library);}
    if(!details){const manage=el('button','secondary','Details');manage.onclick=()=>this.openDetails();buttons.append(manage);}
    if (state?.installed) { const uninstall = el('button', 'danger', 'Uninstall'); uninstall.onclick = async () => { if (await this.actions.confirm({ title: 'Uninstall Marimo?', message: 'Disable notebook tools and managed skills; stop open kernels. Notebook files and the universal Python environment/packages are retained.', confirmLabel: 'Uninstall', danger: true })) { await this.request('marimo:uninstall'); this.update(); } }; buttons.append(uninstall); }
    card.append(buttons);
    if(details)card.append(el('p', 'form-hint', `Shared Python: ${state?.pythonDirectory ?? 'created on install'} · pinned ${state?.version ?? '0.25.1'}`), el('p', 'form-hint', 'Notebook files and Python packages are not included in Koofr backups. Export important notebooks.'));
    host.append(card);
  }
  openLibrary(): void { this.actions.open('Shared Marimo notebooks', body => { this.libraryHost = body; void this.drawLibrary(body); return () => { if (this.libraryHost === body) this.libraryHost = undefined; }; }, 'marimo-library-dialog'); }
  private async drawLibrary(body: HTMLElement): Promise<void> {
    const list = await this.request('marimo:list') as NotebookInfo[] | null; if (!body.isConnected || !list) return; setNotebookNames(list);
    body.replaceChildren(); const toolbar = el('div', 'marimo-library-toolbar'), name = el('input', 'input'); name.placeholder = 'Notebook name'; name.maxLength = 100; name.setAttribute('aria-label', 'New notebook name');
    const create = el('button', 'primary', 'New notebook'), importButton = el('button', 'secondary', 'Import .py'), refresh = el('button', 'secondary', 'Refresh'); create.id = 'marimo-new'; importButton.id = 'marimo-import';
    create.disabled = importButton.disabled = !this.state()?.installed;
    create.onclick = async () => { create.disabled = true; const result = await this.request('marimo:create', { name: name.value.trim() || 'New notebook' }) as NotebookInfo | null; if (result && body.isConnected) this.openNotebook(result.id, result.name); else create.disabled = false; };
    importButton.onclick = async () => { importButton.disabled = true; const result = await this.request('marimo:import') as NotebookInfo | null; if (result && body.isConnected) this.openNotebook(result.id, result.name); else importButton.disabled = false; };
    refresh.onclick = () => void this.drawLibrary(body); toolbar.append(name, create, importButton, refresh); body.append(toolbar, el('p', 'form-hint', 'One shared .py file per notebook. All bots can read it and request changes. Opening does not run cells. Minimize keeps Python running; Terminate stops it. Export for backups or other devices.'));
    if (!this.state()?.installed) body.append(el('p', 'marimo-error', 'Install Marimo to create, import or open notebooks. Saved notebooks can still be exported or deleted.'));
    const rows = el('div', 'marimo-library-list'); body.append(rows);
    if (!list.length) rows.append(el('p', 'hint', 'No notebooks yet. Create one here or ask a bot.'));
    for (const item of list) {
      const row = el('div', 'marimo-library-row'), open = el('button', 'marimo-link'), label = el('span', 'marimo-link-name', item.name); open.append(marimoIcon(), label); open.dataset.notebookId = item.id; open.disabled = !this.state()?.installed; open.onclick = () => this.openNotebook(item.id, item.name);
      const actions = el('div', 'button-row'), copy = el('button', 'secondary', 'Copy link'), exportButton = el('button', 'secondary', 'Export .py'), remove = el('button', 'danger', 'Delete');
      copy.onclick = async () => { if (await this.request('marimo:copy-link', { id: item.id })) this.actions.notify('Notebook link copied.'); };
      exportButton.onclick = () => void this.request('marimo:export', { id: item.id });
      remove.onclick = async () => { remove.disabled = true; if (await this.request('marimo:delete', { id: item.id })) await this.drawLibrary(body); else remove.disabled = false; };
      actions.append(copy, exportButton, remove); row.append(open, actions); rows.append(row);
    }
  }
  openNotebook(id: string, name = 'Marimo notebook'): void {
    if(this.popup?.id===id&&!this.popup.disposed)return;
    const requestId = crypto.randomUUID();
    this.actions.open(name, body => {
      const minimize=body.parentElement?.querySelector<HTMLButtonElement>('.dialog-header button');if(minimize){minimize.textContent='-';minimize.title='Minimize notebook';minimize.setAttribute('aria-label','Minimize notebook');}
      const toolbar = el('div', 'marimo-popup-toolbar'), terminate=el('button','danger','Terminate'), copy = el('button', 'secondary', 'Copy link'), exportButton = el('button', 'secondary', 'Export .py'), library = el('button', 'text-button', '← Notebooks');
      copy.onclick = () => void this.request('marimo:copy-link', { id }); exportButton.onclick = () => void this.request('marimo:export', { id }); library.onclick = () => this.openLibrary();
      terminate.dataset.marimoTerminate='true';terminate.onclick=()=>{const state=this.state();if(state?.activeNotebookId===id)void this.terminate(state);};
      toolbar.append(library, marimoIcon(), el('span', 'form-hint', 'Minimize keeps Python running · Terminate stops it'), copy, exportButton,terminate);
      const pair=el('form','marimo-pair-bar'),pairBot=el('select','input'),question=el('input','input'),ask=el('button','primary','Ask bot'),stop=el('button','secondary','Stop bot'),pairStatus=el('p','form-hint');
      pairBot.setAttribute('aria-label','Pairing bot');for(const bot of this.actions.view()?.data.bots??[])if(!isDocfoo(bot.id))pairBot.add(new Option(bot.name,bot.id));
      const selected=this.actions.view()?.data.activeBotId;if(selected&&[...pairBot.options].some(option=>option.value===selected))pairBot.value=selected;
      question.placeholder='Ask this bot to inspect or edit the open notebook…';question.maxLength=10000;question.setAttribute('aria-label','Notebook pairing request');ask.type='submit';stop.type='button';ask.disabled=true;stop.disabled=true;
      pair.onsubmit=async event=>{event.preventDefault();if(!question.value.trim()||ask.disabled)return;ask.disabled=true;const text=`Pair with the open shared Marimo notebook ${id} (${notebookLink(id)}). ${question.value.trim()}`;if(await this.request('chat:send',{botId:pairBot.value,text}))question.value='';this.update();};
      stop.onclick=()=>void this.request('chat:stop',{botId:pairBot.value});pairBot.onchange=()=>this.update();pair.append(pairBot,question,ask,stop);
      const approvals = el('div', 'marimo-popup-approvals'), host = el('div', 'marimo-editor-host'), status = el('p', 'marimo-popup-status', 'Starting the shared Python runtime…'); status.setAttribute('role', 'status'); host.append(status); body.append(toolbar,pair,pairStatus, approvals, host);
      const popup = { id, requestId, host, approvals, status, ready: false, disposed: false, signature: '', bounds: '',pairBot,pairStatus,ask,stop }; this.popup = popup;
      const resize = new ResizeObserver(() => this.syncVisibility()); resize.observe(host);
      const onResize = () => this.syncVisibility(); window.addEventListener('resize', onResize);
      void this.actions.send('marimo:open', { id, requestId }).then(result => {
        if (popup.disposed || this.popup !== popup) return;
        if(!result){this.actions.close();return;}
        popup.ready = true; status.textContent = ''; const heading = document.getElementById('dialog-title'); if (heading) heading.textContent = (result as { name: string }).name;
        this.syncVisibility(); this.update();
      }).catch(error => { if (!popup.disposed) { status.textContent = error instanceof Error ? error.message : String(error); status.classList.add('marimo-error'); } });
      this.update();
      return () => { popup.disposed = true; resize.disconnect(); window.removeEventListener('resize', onResize); if (this.popup === popup) this.popup = undefined; void this.actions.send('marimo:minimize', { id, requestId }).catch(() => {}); };
    }, 'marimo-notebook-dialog');
  }
  syncVisibility(): void {
    const popup = this.popup; if (!popup || popup.disposed || !popup.ready || !popup.host.isConnected) return;
    const rect = popup.host.getBoundingClientRect(), bounds: LayoutRect = { x: Math.max(0,rect.x), y: Math.max(0,rect.y), width: Math.max(0,Math.min(rect.width,window.innerWidth-rect.x)), height: Math.max(0,Math.min(rect.height,window.innerHeight-rect.y)) };
    const visible = !this.actions.blocked() && !document.hidden, signature = JSON.stringify([bounds, visible]); if (signature === popup.bounds) return; popup.bounds = signature;
    void this.actions.send('marimo:bounds', { id: popup.id, requestId: popup.requestId, rect: bounds, visible }).catch(error => { if (!popup.disposed) this.failure(error); });
  }
  private approval(approval: Approval): HTMLElement {
    const row = el('div', 'marimo-approval'), bot = this.actions.view()?.data.bots.find(item => item.id === approval.botId), description = el('div', 'marimo-approval-description');
    description.append(el('strong', '', `${bot?.name ?? 'Bot'} requests ${approval.tool === 'marimo_execute' ? 'live Python execution' : approval.tool === 'write_file' ? 'a notebook edit' : 'package installation'}`));
    const details = el('details'), summary = el('summary', '', 'Review request'); details.append(summary, el('pre', '', approval.description)); details.ontoggle = () => this.syncVisibility(); description.append(details);
    const buttons = el('div', 'button-row'),state=this.state(),scoped=approval.tool==='marimo_execute'&&approval.notebookRequestId===state?.activeRequestId&&approval.notebookId===state?.activeNotebookId;
    if(scoped)description.append(el('small','form-hint','Allow this action trusts only this bot in this running notebook, including while minimized. Python has filesystem/network access. Terminate or Revoke clears the grant.'));
    for (const [decision, label] of [['allow', 'Allow once'], ...(scoped ? [['allow-notebook','Allow this action']] : []), ...(approval.tool === 'write_file' ? [['allow-similar', 'Allow file writes until exit']] : []), ['deny', 'Deny']]) {
      const button = el('button', decision === 'allow' ? 'primary' : 'secondary', label);button.dataset.approvalDecision=decision; button.onclick = async () => { const controls=[...buttons.querySelectorAll('button')]; for (const control of controls) control.disabled = true; await this.request('approval:respond', { id: approval.id, decision }); for(const control of controls)if(control.isConnected)control.disabled=false; }; buttons.append(button);
    } row.append(description, buttons); return row;
  }
}
