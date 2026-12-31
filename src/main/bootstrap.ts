import { app } from 'electron';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { showStartupWindow, focusStartupWindow } from './app/startup-window.js';
import { appUserModelId } from '../shared/app/windows-identity.js';

app.setPath('userData', path.join(app.getPath('appData'), 'PiKins'));
const smoke = process.env.PIKINS_SMOKE === '1';
if (process.platform === 'win32') app.setAppUserModelId(appUserModelId(app.isPackaged, smoke));
if (smoke && process.env.PIKINS_FEATURE_SMOKE === '1') app.commandLine.appendSwitch('use-fake-device-for-media-stream');
if (smoke) app.setPath('userData', mkdtempSync(path.join(os.tmpdir(), 'pikins-smoke-')));
if (!smoke && !app.requestSingleInstanceLock()) app.quit();
else {
  app.on('window-all-closed', () => app.quit());
  app.on('second-instance', focusStartupWindow); app.on('activate', focusStartupWindow);
  void app.whenReady().then(async () => {
    const win = await showStartupWindow();
    if (smoke && process.env.PIKINS_STARTUP_SMOKE === '1') {
      const { prepareStartupFaults, checkEarlyShell } = await import('./smoke/startup-smoke.js');
      prepareStartupFaults(app.getPath('userData')); await checkEarlyShell(win);
      console.log('PIKINS_EARLY_SHELL_READY');
    }
    await import('./main.js');
  }).catch(error => { console.error('PiKins startup:', error instanceof Error ? error.message : 'Failed to load application'); app.quit(); });
}
