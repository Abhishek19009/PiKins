import type { BrowserWindow } from 'electron';
import { appShortcut, type AppShortcut } from '../../shared/app/app-shortcuts.js';

export class AppShortcutInput {
  constructor(private win: BrowserWindow, private send: (action: AppShortcut) => void) {
    win.webContents.on('before-input-event', (event, input) => this.key(event, input));
  }
  key(event: Pick<Electron.Event, 'preventDefault'>, input: Electron.Input): void {
    if (this.win.isDestroyed() || !this.win.isFocused()) return;
    const action = appShortcut(input);
    if (!action) return;
    event.preventDefault();
    if (!input.isAutoRepeat) this.send(action);
  }
}
