import { updateCardControls, type AppUpdateState } from '../../shared/app/app-update.js';

function node<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag); element.className = cls; element.textContent = text; return element;
}
export class AppUpdateCard {
  readonly element = node('section', 'settings-section app-update-card');
  private readonly version = node('strong', 'app-update-version', 'PiKins');
  private readonly channel = node('span', 'app-update-channel', 'Stable release');
  private readonly button = node('button', 'primary', 'Check for Updates');
  private readonly status = node('p', 'app-update-status', 'Loading update settings…');
  private readonly progress = node('progress', 'app-update-progress');
  private state?: AppUpdateState;
  private readonly unsubscribe: () => void;
  private closed = false;
  private received = false;
  private pending = false;
  constructor(private readonly send: (name: string) => Promise<unknown>, subscribe: (listener: (state: AppUpdateState) => void) => () => void) {
    this.element.id = 'app-update-card'; this.element.setAttribute('aria-label', 'Update & App data');
    const heading = node('h3', '', 'Update & App data'), product = node('div', 'app-update-product'), icon = node('span', 'app-update-icon'), copy = node('div', 'app-update-copy');
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M20 7v5h-5M4 17v-5h5"/><path d="M6.1 7a7 7 0 0 1 11.6-1L20 9M4 15l2.3 3A7 7 0 0 0 17.9 17"/></svg>';
    this.version.id = 'app-update-version'; copy.append(this.version, this.channel); product.append(icon, copy);
    this.button.id = 'app-update-check'; this.button.type = 'button'; this.button.disabled = true;
    this.status.id = 'app-update-status'; this.status.setAttribute('role', 'status'); this.status.setAttribute('aria-live', 'polite'); this.status.setAttribute('aria-atomic', 'true');
    this.button.setAttribute('aria-describedby', this.status.id);
    this.progress.max = 100; this.progress.hidden = true; this.progress.setAttribute('aria-label', 'PiKins download progress');
    const note = node('p', 'app-update-note', 'Updates are downloaded only when requested. Save open drafts before updating. Active work is never interrupted.');
    this.element.append(heading, product, this.button, this.progress, this.status, note);
    this.unsubscribe = subscribe(state => { this.received = true; this.draw(state); });
    void send('app-update:state').then(state => { if (!this.received && !this.closed) this.draw(state as AppUpdateState); }).catch(() => { if (!this.closed) this.status.textContent = 'Update settings are unavailable. Reopen Settings to try again.'; });
    this.button.onclick = () => { void this.check(); };
  }
  private draw(state: AppUpdateState): void {
    if (this.closed) return;
    this.state = state; const controls = updateCardControls(state);
    this.version.textContent = `PiKins ${state.version}`;
    this.channel.textContent = state.mode === 'portable' ? 'Stable release · Windows x64 · Portable' : state.mode === 'installed' ? 'Stable release · Windows x64' : 'Development / unsupported build';
    this.button.textContent = controls.label; this.button.disabled = controls.disabled || this.pending;
    this.button.setAttribute('aria-busy', String(controls.busy || this.pending));
    this.element.dataset.phase = state.phase; this.status.textContent = state.message;
    this.progress.hidden = state.phase !== 'downloading' && state.phase !== 'verifying';
    if (state.percent === undefined) this.progress.removeAttribute('value'); else this.progress.value = state.percent;
  }
  private async check(): Promise<void> {
    if (this.pending || !this.state || updateCardControls(this.state).disabled) return;
    this.pending = true; this.button.disabled = true; this.button.setAttribute('aria-busy', 'true');
    try { this.draw(await this.send('app-update:check') as AppUpdateState); }
    catch (error) { if (!this.closed) { this.status.textContent = error instanceof Error ? error.message : 'Update could not start. Try again.'; this.element.dataset.phase = 'error'; } }
    finally { this.pending = false; if (!this.closed && this.state) { const controls = updateCardControls(this.state); this.button.disabled = controls.disabled; this.button.setAttribute('aria-busy', String(controls.busy)); } }
  }
  dispose(): void { this.closed = true; this.unsubscribe(); }
}
