import { BrowserWindow, WebContentsView, session, dialog, shell, type WebContents } from 'electron';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { LayoutRect, DialogOptions } from '../../../shared/contracts/ipc.js';
import type { Marimo } from './marimo.js';
export class MarimoViewer {
  private current?: { id: string; requestId: string; runtimeRequestId: string; view: WebContentsView; attached: boolean; minimized: boolean; loading?: Promise<void> };
  constructor(private win: BrowserWindow, private marimo: Marimo, private confirm: (options: DialogOptions) => Promise<boolean>) { marimo.onClosed = () => this.detach(); }
  get webContents(): WebContents | undefined { return this.current?.view.webContents; }
  get visible(): boolean { return this.current?.attached === true; }
  private detach(): void {
    const current = this.current; if (!current) return; this.current = undefined;
    if (current.attached && !this.win.isDestroyed()) this.win.contentView.removeChildView(current.view);
    if (!current.view.webContents.isDestroyed()) { const profile=current.view.webContents.session;current.view.webContents.close();void profile.clearStorageData().catch(() => {}); }
  }
  minimize(id: string, requestId: string): void {
    const current = this.current; if (!current || current.id !== id || current.requestId !== requestId) return;
    if (current.attached && !this.win.isDestroyed()) this.win.contentView.removeChildView(current.view);
    current.attached = false; current.minimized = true;
  }
  async open(id: string, requestId: string): Promise<void> {
    const server = await this.marimo.open(id, requestId);
    if (this.current?.id === id && !this.current.view.webContents.isDestroyed()) {
      this.current.requestId = requestId; this.current.minimized = false; await this.current.loading; return;
    }
    this.detach();
    const profile = session.fromPartition(`marimo-${randomUUID()}`);
    const view = new WebContentsView({ webPreferences: { session: profile, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: false } });
    const current = { id, requestId, runtimeRequestId: this.marimo.snapshot().activeRequestId!, view, attached: false, minimized: false, loading: undefined as Promise<void> | undefined }; this.current = current;
    const wc = view.webContents; let lastUserGesture=0, externalPending=false;
    wc.on('before-input-event',(_event,input)=>{if(input.type==='keyDown')lastUserGesture=Date.now();});
    wc.on('before-mouse-event',(_event,input)=>{if(input.type==='mouseDown')lastUserGesture=Date.now();});
    view.setBackgroundColor(this.win.getBackgroundColor());
    const local = (value: string): boolean => { try { const url = new URL(value); return url.origin === server.origin && !url.username && !url.password; } catch { return false; } };
    const external = async (value: string) => {
      if (this.current !== current || !current.attached || externalPending) return;
      let url: URL; try { url = new URL(value); } catch { return; }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
      url.searchParams.delete('access_token'); url.searchParams.delete('token'); externalPending=true;
      try { if (await this.confirm({ title: 'Open notebook link?', message: `Open ${url.href.slice(0,1200)} in your system browser?`, confirmLabel: 'Open link' }) && this.current === current && !current.minimized) await shell.openExternal(url.href); }
      finally { externalPending=false; }
    };
    wc.setWindowOpenHandler(({ url }) => { void external(url).catch(() => {}); return { action: 'deny' }; });
    wc.on('will-navigate', (event, url) => { if (!local(url)) { event.preventDefault(); void external(url).catch(() => {}); } });
    wc.on('will-redirect', (event, url) => { if (!local(url)) event.preventDefault(); });
    wc.on('will-attach-webview', event => event.preventDefault());
    profile.setPermissionRequestHandler((contents, permission, callback) => {
      if (contents !== wc || this.current !== current || !current.attached || !local(wc.getURL()) || Date.now()-lastUserGesture>1500) { callback(false); return; }
      if (permission === 'clipboard-sanitized-write') { callback(true); return; }
      void this.confirm({ title: 'Notebook permission', message: `Allow this notebook to use ${permission}? Only approve a feature you requested.`, confirmLabel: 'Allow' }).then(value => callback(value && this.current === current && !current.minimized)).catch(() => callback(false));
    });
    profile.on('will-download', (event, item, contents) => {
      if (contents !== wc || this.current !== current || !current.attached || Date.now()-lastUserGesture>1500) { event.preventDefault(); return; }
      const destination = dialog.showSaveDialogSync(this.win, { title: 'Save notebook download', defaultPath: path.basename(item.getFilename() || 'notebook-export'), buttonLabel: 'Save export' });
      if (!destination) { event.preventDefault(); return; } item.setSavePath(destination);
    });
    wc.once('render-process-gone', () => { if (this.current === current) void this.marimo.close(id, current.runtimeRequestId); });
    current.loading = wc.loadURL(server.editorUrl);
    try { await current.loading; if (this.current !== current) throw new Error('Notebook opening cancelled.'); }
    catch (error) { await this.marimo.close(id, current.runtimeRequestId); throw error; }
  }
  bounds(id: string, requestId: string, rect: LayoutRect, visible: boolean): void {
    const current = this.current;
    if (!current || current.id !== id || current.requestId !== requestId || current.view.webContents.isDestroyed()) return;
    const size = this.win.getContentSize();
    if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) || rect.x < 0 || rect.y < 0 || rect.width < 0 || rect.height < 0 || rect.x + rect.width > size[0]! + 1 || rect.y + rect.height > size[1]! + 1) throw new Error('Invalid notebook popup bounds.');
    current.view.setBounds({ x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) });
    if (visible && !current.minimized && rect.width > 0 && rect.height > 0) { if (!current.attached) { this.win.contentView.addChildView(current.view); current.attached = true; } }
    else if (current.attached) { this.win.contentView.removeChildView(current.view); current.attached=false; }
  }
}
