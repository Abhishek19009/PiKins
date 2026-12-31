import { app, Menu, Tray, type BrowserWindow } from 'electron';
import { TrayLifecycle } from './tray-lifecycle.js';

export class AppTray {
  readonly lifecycle: TrayLifecycle;
  private readonly tray: Tray;
  private readonly onClose: (event: Electron.Event) => void;
  private readonly onBeforeQuit: (event: Electron.Event) => void;
  private readonly onSessionEnd: () => void;
  private readonly onWillQuit = () => this.dispose();
  private disposed = false;
  constructor(private win: BrowserWindow, icon: string, hooks: {
    immediateExit(): boolean;
    blocked(): string | undefined;
    confirm(): Promise<boolean>;
    shutdown(): Promise<void>;
    warning(message: string): void;
  }) {
    this.tray = new Tray(icon);
    this.lifecycle = new TrayLifecycle({ ...hooks, hide: () => { if (!win.isDestroyed()) win.hide(); }, show: () => this.show(), quit: () => app.quit() });
    this.tray.setToolTip('PiKins (running in background)');
    this.tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open PiKins', click: () => this.show() },
      { type: 'separator' },
      { label: 'Quit PiKins', click: () => { void this.lifecycle.requestQuit(); } },
    ]));
    this.tray.on('click', () => this.show()); this.tray.on('double-click', () => this.show());
    this.onClose = event => this.lifecycle.close(event);
    this.onBeforeQuit = event => this.lifecycle.beforeQuit(event);
    this.onSessionEnd = () => this.lifecycle.sessionEnding();
    win.on('close', this.onClose); win.on('session-end', this.onSessionEnd);
    app.on('before-quit', this.onBeforeQuit); app.on('will-quit', this.onWillQuit);
  }
  show(): void {
    if (this.win.isDestroyed()) return;
    if (this.win.isMinimized()) this.win.restore();
    this.win.show(); this.win.focus();
  }
  dispose(): void {
    if (this.disposed) return; this.disposed = true;
    this.win.removeListener('close', this.onClose); this.win.removeListener('session-end', this.onSessionEnd);
    app.removeListener('before-quit', this.onBeforeQuit); app.removeListener('will-quit', this.onWillQuit);
    this.tray.destroy();
  }
}
