import type { KoofrState } from '../../../shared/backup/backup.js';
const node = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => { const el = document.createElement(tag); el.className = cls; el.textContent = text; return el; };

export function koofrSettings(host: HTMLElement, send: (name: string, payload?: unknown) => Promise<unknown>): void {
  const section = node('section', 'koofr-settings'), heading = node('h3', '', 'Koofr'), label = node('label', 'koofr-heading'), enabled = node('input');
  enabled.type = 'checkbox'; enabled.id = 'koofr-enabled'; enabled.disabled = true; label.append(enabled, node('span', '', 'Enable Koofr backups'));
  const intro = node('p', 'form-hint', 'Optional, manual encrypted snapshots. Off by default; no background cloud requests. Koofr’s free storage is sufficient for lightweight personal state.');
  const fields = node('div', 'form-grid'), email = node('input', 'input'), password = node('input', 'input');
  email.id = 'koofr-email'; email.type = 'email'; email.maxLength = 320; email.autocomplete = 'off'; password.id = 'koofr-password'; password.type = 'password'; password.maxLength = 1024; password.autocomplete = 'new-password';
  const field = (text: string, input: HTMLInputElement) => { const label = node('label', 'field'); label.append(node('span', '', text), input); return label; };
  fields.append(field('Koofr email', email), field('Koofr app password', password));
  const instructions = node('p', 'form-hint', 'Create an app password in Koofr Preferences → Password (not your main password). It is stored with OS encryption on this machine, never inside snapshots.');
  const buttons = node('div', 'button-row koofr-actions'), save = node('button', 'secondary', 'Save connection'), test = node('button', 'secondary', 'Test connection'), backup = node('button', 'primary', 'Backup'), restore = node('button', 'danger', 'Restore'), snapshot = node('select', 'input');
  save.id = 'koofr-save'; test.id = 'koofr-test'; backup.id = 'koofr-backup'; restore.id = 'koofr-restore'; snapshot.id = 'koofr-snapshot'; snapshot.setAttribute('aria-label', 'Snapshot to restore'); snapshot.add(new Option('Latest', 'latest')); snapshot.add(new Option('Previous', 'previous'));
  buttons.append(save, test, backup, snapshot, restore);
  const status = node('p', 'form-hint koofr-status', 'Loading local Koofr settings…'); status.id = 'koofr-status'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  const last = node('p', 'form-hint koofr-last-backup');
  const exclusions = node('p', 'form-hint', 'Includes bots, avatars, memories, skills, settings, and every bot’s current post-Clear chat with its displayed images. Maximum 500 MB; Latest and Previous are kept. No cleared/abandoned chat archives, workspace files, unsent drafts, credential files, browser data, binaries, document libraries or caches. Chats can contain private text, so protect your encryption passphrase.');
  const passPanel = node('div', 'koofr-passphrase hidden'), passTitle = node('strong'), passphrase = node('input', 'input'), repeated = node('input', 'input');
  passphrase.id = 'koofr-passphrase'; repeated.id = 'koofr-passphrase-repeat';
  for (const input of [passphrase, repeated]) { input.type = 'password'; input.minLength = 12; input.maxLength = 1024; input.autocomplete = 'new-password'; }
  const repeatField = field('Re-enter passphrase', repeated), passButtons = node('div', 'button-row'), proceed = node('button', 'primary'), cancel = node('button', 'secondary', 'Cancel');
  proceed.id = 'koofr-proceed'; cancel.id = 'koofr-cancel'; passButtons.append(proceed, cancel);
  passPanel.append(passTitle, field('Snapshot encryption passphrase', passphrase), repeatField, node('p', 'form-hint', 'At least 12 characters. Never saved. A forgotten passphrase cannot be recovered. Previous may need a different passphrase if you changed it between backups.'), passButtons);
  section.append(heading, label, intro, fields, instructions, buttons, passPanel, status, last, exclusions); host.append(section);
  let saved: KoofrState | undefined, working = false, mode: 'backup' | 'restore' | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  const refreshControls = () => {
    const busy = working || !!saved?.busy, on = !!saved?.enabled, dirty = !!saved && (email.value.trim() !== saved.email || !!password.value), connected = !!saved?.passwordSet && !dirty && !!saved.email && !!saved.secureStorage;
    enabled.disabled = !saved || busy; email.disabled = password.disabled = !on || busy;
    save.disabled = !on || busy || !dirty || !saved?.secureStorage || !email.validity.valid || !email.value.trim();
    test.disabled = backup.disabled = restore.disabled = snapshot.disabled = !on || busy || !connected;
    proceed.disabled = busy || passphrase.value.length < 12 || mode === 'backup' && passphrase.value !== repeated.value;
    cancel.disabled = busy; section.setAttribute('aria-busy', String(busy));
  };
  const update = (state: KoofrState, replaceDraft = false) => {
    if (!saved || replaceDraft) { email.value = state.email; password.value = ''; }
    saved = state; enabled.checked = state.enabled;
    password.placeholder = state.passwordSet ? 'Saved securely; leave blank to keep' : 'Koofr app password';
    status.textContent = !state.secureStorage && state.enabled ? 'OS secure storage is unavailable. App passwords cannot be saved in plaintext.' : state.status;
    last.textContent = state.lastBackupAt ? `Last backup from this machine: ${new Date(state.lastBackupAt).toLocaleString()}` : '';
    refreshControls();
  };
  const load = async () => {
    if (!section.isConnected) return;
    try { const state = await send('koofr:state') as KoofrState; if (!section.isConnected) return; update(state); if (state.busy || working) { clearTimeout(timer); timer = setTimeout(() => { void load(); }, 750); } }
    catch (error) { status.textContent = error instanceof Error ? error.message : String(error); }
  };
  const perform = async (action: string, payload?: unknown, replaceDraft = false) => {
    if (working) return;
    working = true; refreshControls(); timer = setTimeout(() => { void load(); }, 250);
    try { const state = await send(action, payload) as KoofrState; if (section.isConnected) update(state, replaceDraft); }
    catch (error) { if (section.isConnected) status.textContent = error instanceof Error ? error.message : String(error); }
    finally { working = false; clearTimeout(timer); passphrase.value = repeated.value = ''; refreshControls(); }
  };
  email.oninput = password.oninput = refreshControls; passphrase.oninput = repeated.oninput = refreshControls;
  enabled.onchange = () => { passPanel.classList.add('hidden'); void perform('koofr:configure', { enabled: enabled.checked }); };
  save.onclick = () => { void perform('koofr:configure', { email: email.value, password: password.value }, true); };
  test.onclick = () => { void perform('koofr:test'); };
  const ask = (next: 'backup' | 'restore') => {
    mode = next; passphrase.value = repeated.value = ''; passPanel.classList.remove('hidden'); repeatField.classList.toggle('hidden', mode !== 'backup');
    passTitle.textContent = mode === 'backup' ? 'Encrypt a new snapshot' : `Unlock the ${snapshot.value === 'previous' ? 'Previous' : 'Latest'} snapshot`;
    proceed.textContent = mode === 'backup' ? 'Encrypt and back up' : 'Validate snapshot for restore'; refreshControls(); passphrase.focus();
  };
  backup.onclick = () => ask('backup'); restore.onclick = () => ask('restore');
  cancel.onclick = () => { passphrase.value = repeated.value = ''; passPanel.classList.add('hidden'); mode = undefined; };
  proceed.onclick = () => {
    if (proceed.disabled || !mode) return;
    const value = passphrase.value, action = mode; passphrase.value = repeated.value = ''; passPanel.classList.add('hidden');
    void perform(`koofr:${action}`, { passphrase: value, snapshot: snapshot.value });
  };
  refreshControls(); queueMicrotask(() => { void load(); });
}
