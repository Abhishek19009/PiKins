import { app, BrowserWindow, ipcMain, shell } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mainRuntimeUrl } from '../runtime-paths.js';

let window: BrowserWindow | undefined;
export async function showStartupWindow(): Promise<BrowserWindow> {
  const directory = fileURLToPath(mainRuntimeUrl);
  window = new BrowserWindow({ icon:path.join(directory,'../renderer/assets',process.platform==='win32'?'icon.ico':'icon.png'), width: 1440, height: 900, minWidth: 900, minHeight: 590, frame: false, backgroundColor: '#000000', autoHideMenuBar: true,
    webPreferences: { preload: path.join(directory, '../preload/preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true } });
  window.removeMenu();
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  const owner = window;
  ipcMain.handle('app:action', async (event, name: unknown) => {
    if (owner.isDestroyed() || event.sender !== owner.webContents) throw new Error('Unauthorized renderer.');
    switch (name) {
      case 'window:state': return { maximized: owner.isMaximized() };
      case 'window:min': owner.minimize(); return true;
      case 'window:max': owner.isMaximized() ? owner.unmaximize() : owner.maximize(); return true;
      case 'window:close': owner.close(); return true;
      case 'data:reveal': await shell.openPath(app.getPath('userData')); return true;
      default: throw new Error('Core setup is still running. No external work has been started.');
    }
  });
  await window.loadFile(path.join(directory, '../renderer/startup.html')); return window;
}
export function focusStartupWindow(): void {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore(); window.show(); window.focus();
}
export function takeStartupWindow(): BrowserWindow | undefined {
  const result = window; window = undefined;
  return result;
}
