import type { BrowserWindow } from 'electron';
import type { Store } from '../storage/store.js';
import { APPEARANCE_CANVAS } from '../../shared/app/appearance.js';

export async function appearanceBridgeSmoke(win: BrowserWindow, store: Store): Promise<boolean> {
  const original = { ...store.data.appearance }, maximized = win.isMaximized();
  const evaluate = <T>(code: string): Promise<T> => win.webContents.executeJavaScript(code);
  const wait = async (expected: boolean) => {
    for (let i = 0; i < 50; i++) {
      if (win.isMaximized() === expected && await evaluate<boolean>(`window.__appearanceWindowEvents?.at(-1) === ${expected}`)) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('Window state did not match its preload event.');
  };
  try {
    const initial = await evaluate<{maximized:boolean}>("window.pikins.action('window:state')");
    if (initial.maximized !== maximized) throw new Error('Initial window state is incorrect.');
    await evaluate("window.__appearanceWindowEvents=[];window.__appearanceWindowOff=window.pikins.onWindowState(state=>window.__appearanceWindowEvents.push(state.maximized));true");
    await evaluate("window.pikins.action('window:max')"); await wait(!maximized);
    await evaluate("window.pikins.action('window:max')"); await wait(maximized);
    await evaluate(`window.pikins.action('settings:appearance',${JSON.stringify({ ...original, theme: 'light', chatFontSize: 40, animations: false, chatWidth: 'full' })})`);
    if (store.data.appearance.theme !== 'light' || store.data.appearance.chatFontSize !== 40 || store.data.appearance.chatWidth !== 'full' || store.data.appearance.animations || !win.getBackgroundColor().toLowerCase().endsWith(APPEARANCE_CANVAS.light.slice(1))) throw new Error('Appearance IPC did not save/apply preferences.');
    const before = JSON.stringify(store.data.appearance), revision = store.revision;
    const rejected = await evaluate<boolean>("window.pikins.action('settings:appearance',{theme:'dark',chatFontSize:20.5,animations:true,chatWidth:'adaptive'}).then(()=>false,()=>true)");
    if (!rejected || JSON.stringify(store.data.appearance) !== before || store.revision !== revision) throw new Error('Appearance IPC accepted or partially saved invalid input.');
    return true;
  } finally {
    await evaluate(`window.pikins.action('settings:appearance',${JSON.stringify(original)})`);
    if (win.isMaximized() !== maximized) await evaluate("window.pikins.action('window:max')");
    await evaluate("window.__appearanceWindowOff?.();delete window.__appearanceWindowOff;delete window.__appearanceWindowEvents");
  }
}
