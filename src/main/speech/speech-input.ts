import type { BrowserWindow } from 'electron';
import { SpeechHotkeyLatch, releasesSpeechHotkey, releasesWindowsSpeechHotkey, SPEECH_MAX_MS, type SpeechSettings, type SpeechShortcut } from '../../shared/speech/speech.js';
export function microphoneRequestAllowed(input: { chrome: boolean; focused: boolean; leased: boolean; localUrl: boolean; mainFrame: boolean; mediaTypes: readonly string[] }): boolean {
  return input.chrome && input.focused && input.leased && input.localUrl && input.mainFrame && input.mediaTypes.length === 1 && input.mediaTypes[0] === 'audio';
}
export class SpeechInput {
  private latch = new SpeechHotkeyLatch();
  private context = { available: false, active: false, recording: false };
  private capture?: { id: string; botId: string; expiresAt: number };
  private epoch = 0;
  constructor(private win: BrowserWindow, private settings: () => SpeechSettings, private send: (action: SpeechShortcut) => void, private localUrl: string) {
    win.webContents.on('before-input-event', (event, input) => this.key(event, input));
    if (process.platform === 'win32' && win.hookWindowMessage) {
      for (const message of [0x0101, 0x0105]) win.hookWindowMessage(message, (wParam, lParam) => {
        if (wParam.length < 4 || lParam.length < 4 || win.isDestroyed() || !win.isFocused() || !this.settings().enabled || !this.context.available || !this.latch.active && !this.context.recording) return;
        const flags = lParam.readUInt32LE(0);
        if (releasesWindowsSpeechHotkey(wParam.readUInt32LE(0), flags >>> 16 & 0xff, !!(flags & 0x01000000), this.settings().hotkey)) { this.latch.reset(); this.send('stop'); }
      });
    }
    win.on('blur', () => { this.release(); this.latch.reset(); this.send('cancel-recording'); });
    win.webContents.on('render-process-gone', () => this.release());
    win.webContents.on('did-start-navigation', (_event, _url, _inPlace, mainFrame) => { if (mainFrame) this.release(); });
    const session = win.webContents.session;
    session.setPermissionCheckHandler((wc, permission, _origin, details) => permission === 'media' && this.permitted(wc === win.webContents, details.requestingUrl, details.isMainFrame, [details.mediaType ?? 'unknown']));
    session.setPermissionRequestHandler((wc, permission, done, details) => {
      const media = details as Electron.MediaAccessPermissionRequest;
      done(permission === 'media' && this.permitted(wc === win.webContents, media.requestingUrl, media.isMainFrame, media.mediaTypes ?? []));
    });
  }
  get recording(): boolean { return this.context.recording; }
  updateContext(raw: unknown): void {
    const value = raw as typeof this.context;
    if (!value || ['available', 'active', 'recording'].some(key => typeof value[key as keyof typeof value] !== 'boolean')) throw new Error('Invalid speech context.');
    this.context = { available: value.available, active: value.active, recording: value.recording };
    if (!value.available) { this.latch.reset(); this.release(); }
  }
  private permitted(chrome: boolean, url: string | undefined, mainFrame: boolean, types: readonly string[]): boolean {
    if (this.win.isDestroyed?.() || this.win.webContents.isDestroyed?.()) return false;
    return microphoneRequestAllowed({ chrome, focused: this.win.isFocused(), leased: !!this.capture && this.capture.expiresAt > Date.now() && this.context.available && this.settings().enabled, localUrl: url === this.localUrl && this.win.webContents.getURL() === this.localUrl, mainFrame, mediaTypes: types });
  }
  async prepare(id: unknown, botId: string, configured: () => Promise<boolean>): Promise<{ configured: boolean }> {
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) throw new Error('Invalid recording ID.');
    if (!this.context.available || !this.settings().enabled || !this.win.isFocused()) throw new Error('Focus an available PiKins chat before recording.');
    const epoch = ++this.epoch; this.capture = { id, botId, expiresAt: 0 };
    const ready = await configured();
    if (epoch !== this.epoch || !this.context.available || !this.win.isFocused()) throw new Error('Microphone setup cancelled.');
    if (!ready) { this.capture = undefined; return { configured: false }; }
    this.capture.expiresAt = Date.now() + SPEECH_MAX_MS + 15_000; return { configured: true };
  }
  release(id?: unknown): void { if (id !== undefined && this.capture?.id !== id) return; this.epoch++; this.capture = undefined; this.latch.reset(); }
  key(event: Pick<Electron.Event, 'preventDefault'>, input: Electron.Input): void {
    if (this.win.isDestroyed?.() || !this.win.isFocused() || !this.context.available || !this.settings().enabled) return;
    if (input.type === 'keyDown' && input.key === 'Escape' && this.context.active) { event.preventDefault(); this.latch.reset(); this.release(); this.send('cancel'); return; }
    const hotkey = this.settings().hotkey, latched = this.latch.active;
    if (input.type === 'keyUp' && this.context.recording && releasesSpeechHotkey(input.code, hotkey, input.key)) { event.preventDefault(); this.latch.reset(); this.send('stop'); return; }
    if (this.context.active && !latched) return;
    const action = this.latch.input(input, hotkey);
    if (action || latched && input.code === hotkey.code) event.preventDefault();
    if (action) this.send(action);
  }
}
