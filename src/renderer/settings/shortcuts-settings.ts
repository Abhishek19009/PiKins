import { CREATION_SHORTCUTS } from '../../shared/app/app-shortcuts.js';
import { DEFAULT_SPEECH, parseSpeechHotkey, speechHotkeyLabel, speechSettings } from '../../shared/speech/speech.js';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => {
  const node = document.createElement(tag); node.className = cls; node.textContent = text; return node;
};
export function shortcutsSettings(host: HTMLElement, savedSpeech: () => unknown, send: (name: string, payload?: unknown) => Promise<unknown>, changed: () => Promise<void>): void {
  const section = (title: string) => {
    const card = el('section', 'settings-section'); card.setAttribute('aria-label', title); card.append(el('h3', '', title)); host.append(card); return card;
  };
  const rows = (card: HTMLElement, items: ReadonlyArray<readonly [string, string, string?]>) => {
    const list = el('dl', 'shortcut-list');
    for (const [keys, action, detail] of items) {
      const row = el('div', 'shortcut-row'), term = el('dt'), description = el('dd');
      term.append(el('kbd', '', keys)); description.append(el('strong', '', action));
      if (detail) description.append(el('span', 'form-hint', detail));
      row.append(term, description); list.append(row);
    }
    card.append(list);
  };
  const creation = section('Creation');
  creation.append(el('p', 'form-hint', 'Creation shortcuts work in the focused PiKins window, including its browser. Open dialogs and recordings block them.'));
  rows(creation, CREATION_SHORTCUTS.map(item => [item.keys, item.label, item.detail]));

  const speech = section('Transcription shortcut'); speech.id = 'speech-shortcut-settings';
  const hotkey = el('input', 'input'), reset = el('button', 'secondary', 'Reset shortcut'), save = el('button', 'primary', 'Save shortcut'), status = el('p', 'form-hint');
  hotkey.id = 'speech-hotkey'; hotkey.readOnly = true; hotkey.setAttribute('aria-label', 'Hold-to-talk shortcut');
  hotkey.title = 'Focus here and press Ctrl, Alt or Win plus a key.'; reset.id = 'speech-hotkey-reset'; save.id = 'speech-hotkey-save'; status.id = 'speech-shortcut-status'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  let chosen = { ...speechSettings(savedSpeech()).hotkey }, baseline = speechHotkeyLabel(chosen);
  const update = () => { hotkey.value = speechHotkeyLabel(chosen); save.disabled = hotkey.value === baseline; };
  const controls = el('div', 'integration-model-row'); controls.append(hotkey, reset);
  speech.append(el('p', 'form-hint', 'Hold to record; release either key to transcribe into your draft. Model settings are in General → Speech to text.'), controls, save, status);
  hotkey.onkeydown = event => {
    if (event.key === 'Escape' || event.key === 'Tab') return;
    event.preventDefault(); event.stopPropagation();
    if (event.isComposing || /^(?:Alt|Control|Shift|Meta)/.test(event.code)) return;
    const candidate = parseSpeechHotkey({ code: event.code, alt: event.altKey, control: event.ctrlKey, shift: event.shiftKey, meta: event.metaKey });
    if (!candidate) { status.textContent = 'Use Ctrl, Alt or Win plus a key. Reserved combinations, including Ctrl + N and Ctrl + Shift + N, are not allowed.'; return; }
    chosen = candidate; update(); status.textContent = 'Shortcut selected. Save to apply.';
  };
  reset.onclick = () => { chosen = { ...DEFAULT_SPEECH.hotkey }; update(); status.textContent = 'Default shortcut selected. Save to apply.'; };
  save.onclick = async () => {
    hotkey.disabled = reset.disabled = save.disabled = true;
    try { await send('settings:speech-hotkey', chosen); baseline = speechHotkeyLabel(chosen); await changed(); status.textContent = 'Shortcut saved.'; }
    catch (error) { status.textContent = error instanceof Error ? error.message : String(error); }
    finally { hotkey.disabled = reset.disabled = false; update(); }
  };
  update();
  rows(section('Chat and editing'), [
    ['Ctrl + mouse wheel', 'Adjust text size (14–40 px)', 'Wheel up enlarges; wheel down shrinks. Uses the independent DocFoo text slider while a document is open; figures and embedded websites are unchanged.'],
    ['Enter', 'Send a message'], ['Shift + Enter', 'Add a line in the composer'],
    ['Ctrl / Cmd + Enter', 'Save and send an edited query or browser comment', 'Plain Enter adds a line in those editors.'],
    ['Esc', 'Cancel recording or transcription'],
    ['Up / Down, Enter, Esc', 'Navigate, choose or dismiss @bot and #skill suggestions'],
  ]);
  rows(section('Bot sidebar'), [
    ['Ctrl + click', 'Toggle a bot in the selection'], ['Shift + click', 'Select a visible range of bots'],
    ['Ctrl + Shift + click', 'Add a visible range to the selection'], ['Esc', 'Clear the bot selection'],
    ['Alt + Up / Down', 'Reorder a bot in Pinned or a collection', 'Unavailable during search; Unassigned keeps creation order.'],
    ['Shift + F10 / Menu key', 'Open the focused bot or collection menu'],
  ]);
  rows(section('Navigation and dialogs'), [
    ['C', 'Toggle the teammate sidebar', 'Only when not editing or using a selection control, dialog, menu or expanded browser.'],
    ['S', 'Toggle your bot’s space', 'Same focus rules as C; held keys do not repeatedly toggle.'],
    ['O', 'Toggle the Markdown document outline', 'While a DocFoo source viewer is open and you are not editing or using annotation popups, Info, sliders or selection controls.'],
    ['F', 'Toggle document window-fill', 'Same focus rules as O. Fills the app window, not operating-system fullscreen.'],
    ['Tab / Shift + Tab', 'Move keyboard focus'], ['Enter / Space', 'Activate a focused control'],
    ['Left / Right, Home / End', 'Switch Settings and Q&A tabs'],
    ['Up / Down, Home / End, Enter', 'Navigate and choose a model or menu item'],
    ['Right / Left', 'Open or leave a context-menu submenu'],
    ['Esc', 'Dismiss the current menu, picker or dialog', 'Also closes response options or the expanded browser when no dialog is open.'],
    ['Alt + F4', 'Hide PiKins to the system tray', 'Bots keep running. Quit from the tray menu.'],
  ]);
  rows(section('Images and graph replay'), [
    ['Left / Right', 'Previous or next image', 'While the image viewer is focused.'],
    ['Arrow keys', 'Select a graph node', 'While the graph canvas is focused.'],
    ['+ / -', 'Zoom the graph'], ['Home', 'Fit the graph in view'], ['Space', 'Play or pause graph replay'],
  ]);
}
