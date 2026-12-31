import { app, BrowserWindow } from 'electron';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mainRuntimeUrl } from '../runtime-paths.js';
import { setTimeout as delay } from 'node:timers/promises';
import { AppTray } from '../app/app-tray.js';

let shutdowns = 0, ticks = 0;
const timer = setInterval(() => ticks++, 10);
const watchdog = setTimeout(() => { console.error('PIKINS_TRAY_FAILED timeout'); app.exit(1); }, 20_000);
app.whenReady().then(async () => {
  const dirname = fileURLToPath(mainRuntimeUrl);
  const win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } });
  const tray = new AppTray(win, path.join(dirname, '../renderer/assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'), {
    immediateExit: () => false, blocked: () => undefined, confirm: async () => true,
    shutdown: async () => { shutdowns++; await delay(25); }, warning: message => { throw new Error(message); },
  });
  await win.loadURL('data:text/html,<textarea id="draft">Preserve my draft.</textarea>');
  win.show();
  win.emit('query-session-end', { preventDefault() {} }); win.close();
  assert.equal(win.isDestroyed(), false); assert.equal(win.isVisible(), false); assert.equal(shutdowns, 0);
  const before = ticks; await delay(80); assert.ok(ticks > before);
  assert.equal(await win.webContents.executeJavaScript('document.getElementById("draft").value'), 'Preserve my draft.');
  tray.show(); assert.equal(win.isVisible(), true);
  win.minimize(); await delay(100); tray.show(); await delay(100);
  assert.equal(win.isMinimized(), false); assert.equal(win.isVisible(), true);
  win.close(); assert.equal(win.isVisible(), false);
  app.on('will-quit', () => {
    clearInterval(timer); clearTimeout(watchdog);
    assert.equal(shutdowns, 1); assert.equal(win.isDestroyed(), true);
    console.log('PIKINS_TRAY_OK');
  });
  app.quit();
}).catch(error => { clearInterval(timer); clearTimeout(watchdog); console.error('PIKINS_TRAY_FAILED', error); app.exit(1); });
