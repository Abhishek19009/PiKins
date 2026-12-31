import { BrowserWindow, WebContentsView, session, nativeImage, type WebContents } from "electron";
import {
  modifiersMask,
  resolveKey,
  SCRIPT_CLEAR_HIGHLIGHT,
  SCRIPT_PULSE_CURSOR,
  scriptCaretEnd,
  scriptDomClick,
  scriptDomType,
  scriptFocus,
  scriptPrepareAction,
  scriptReadField,
  scriptSelectAll,
} from "./actions.js";
import { fileURLToPath } from 'node:url';
import { mainRuntimeUrl } from '../runtime-paths.js';
import { AnnotationDrafts, type AnnotationBatch } from './browser-annotations.js';
import { htmlFileKey, type AnnotationPickerSettings, type CommentProgress, type HtmlAnnotations } from '../../shared/browser/browser-annotations.js';
import { withBrowserCommentContext } from '../../shared/browser/browser-comment-context.js';
import { previewViewport } from './browser-viewport.js';
import type { BrowserFileAccess } from './browser-files.js';
import { SNAPSHOT_SCRIPT, type SnapshotData } from "./snapshot.js";
import type { LayoutRect, PageState, TabInfo } from "../../shared/contracts/ipc.js";

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const SENSITIVE_URL_HINT =
  /(?:bank|paypal|stripe\.com|wise\.com|revolut|coinbase|binance|kraken|checkout|payment|billing|wallet|signin|sign-in|\/login|accounts\.google|secure\.|id\.)/i;

export type PrepareResult =
  | {
      ok: true;
      x: number;
      y: number;
      description: string;
      hit: boolean;
      hitDescription: string;
      editable: boolean;
      sensitive: boolean;
    }
  | { ok: false; message: string };

interface Tab {
  id: number;
  view: WebContentsView;
  title: string;
  url: string;
  loading: boolean;
  lastCrashReloadAt?: number;
  viewportSignature?:string;
  viewportReady?:boolean;
  emulated?:boolean;
  annotations: AnnotationDrafts;
  annotationSignature?: string;
}

const PAGE_SCROLLBAR_CSS = `
  html, body, * { scrollbar-width: none !important; }
  ::-webkit-scrollbar { width: 0 !important; height: 0 !important; }
`;

export class BrowserController {
  private readonly win: BrowserWindow;
  private readonly partition: string;
  private profileConfigured = false;
  visible = false;
  lastUsed = Date.now();
  private readonly tabs = new Map<number, Tab>();
  private readonly order: number[] = [];
  private readonly manualPrivate = new Set<number>();
  private readonly autoPrivate = new Set<number>();
  private readonly shieldedOrigins = new Set<string>();
  agentPaused = false;
  private activeId = -1;
  private nextId = 1;
  private bounds: LayoutRect = { x: 0, y: 0, width: 0, height: 0 };
  private previewMode = false;
  private automatedInput = 0;
  onPreviewClick: () => void = () => {};
  onUserKey: (event: Electron.Event, input: Electron.Input) => void = () => {};

  onChange: (tabs: TabInfo[], activeId: number) => void = () => {};
  onPageState: (state: PageState) => void = () => {};

  constructor(win: BrowserWindow, botId: string, readonly localFiles?: BrowserFileAccess) {
    this.win = win;
    this.partition = `persist:pikins-${botId}`;
  }

  private allowsNavigation(url: string): boolean {
    return url === 'about:blank' || /^https?:\/\//i.test(url) || /^file:/i.test(url) && this.localFiles?.canRead(url) === true;
  }

  createTab(url = "about:blank", activate = true): number {
    if (this.tabs.size >= 8 || !this.allowsNavigation(url)) return -1;
    this.touch();
    if (!this.profileConfigured) {
      const profile = session.fromPartition(this.partition);
      profile.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
      profile.on("will-download", event => event.preventDefault());
      if (profile.protocol.isProtocolHandled('file')) profile.protocol.unhandle('file');
      profile.protocol.handle('file', request => {
        const fileUrl = this.localFiles?.readUrl(request.url);
        if (!['GET', 'HEAD'].includes(request.method) || !fileUrl) {
          return new Response('Local file access denied.', { status: 403 });
        }
        return profile.fetch(fileUrl, { method: request.method, headers: request.headers, bypassCustomProtocolHandlers: true });
      });
      this.profileConfigured = true;
    }
    const view = new WebContentsView({
      webPreferences: {
        partition: this.partition,
        preload: fileURLToPath(new URL('../preload/browser-annotations.cjs', mainRuntimeUrl)),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        plugins: true,
        spellcheck: false,
      },
    });
    view.setBackgroundColor(this.win.getBackgroundColor());

    const id = this.nextId++;
    const annotations = new AnnotationDrafts(); annotations.navigate(url);
    const tab: Tab = { id, view, title: "", url, loading: false, annotations };
    this.tabs.set(id, tab);
    this.order.push(id);

    const wc = view.webContents;
    wc.ipc.on('browser:annotation-ready', (event, contentType: unknown) => {
      if (wc.isDestroyed() || !this.tabs.has(id) || event.senderFrame !== wc.mainFrame || typeof contentType !== 'string' || contentType.length > 100) return;
      tab.annotations.loaded(contentType);
      view.setBackgroundColor(tab.annotations.supported ? '#ffffff' : this.win.getBackgroundColor());
      tab.annotationSignature = undefined; this.emit();
    });
    wc.ipc.on('browser:annotation-selection', (event, value: unknown) => {
      if (wc.isDestroyed() || !this.tabs.has(id) || event.senderFrame !== wc.mainFrame || !this.visible || this.previewMode || id !== this.activeId || !tab.annotations.enabled || !this.getAnnotations(id)?.available) return;
      const payload = value as { documentId?: unknown; selection?: unknown } | null;
      if (payload?.documentId !== tab.annotations.documentId) return;
      try { tab.annotations.select(payload.selection); this.emit(); } catch {  }
    });
    if(Math.abs(wc.getZoomFactor()-1)>.001)wc.setZoomFactor(1);
    wc.on("before-mouse-event",(event,mouse)=>{
      if(!this.previewMode||this.automatedInput>0||id!==this.activeId)return;
      event.preventDefault();
      if(mouse.type==="mouseDown"&&mouse.button==="left")this.onPreviewClick();
    });
    wc.on("before-input-event",(event,input)=>{
      if((this.automatedInput===0||input.type==='keyUp')&&id===this.activeId&&this.visible)this.onUserKey(event,input);
      if(this.previewMode&&this.automatedInput===0&&id===this.activeId)event.preventDefault();
    });

    wc.setWindowOpenHandler(({ url: popupUrl, disposition }) => {
      if (this.allowsNavigation(popupUrl)) this.createTab(popupUrl, disposition !== "background-tab");
      return { action: "deny" };
    });
    const guardNavigation = (event: Electron.Event, target: string) => {
      if (!this.allowsNavigation(target)) event.preventDefault();
    };
    wc.on("will-navigate", guardNavigation);
    wc.on("will-redirect", guardNavigation);

    const sync = () => {
      tab.url = wc.getURL() || tab.url;
      tab.title = wc.getTitle();
      this.emit();
    };

    wc.on('did-start-navigation',(_event,target,inPlace,mainFrame)=>{
      if(mainFrame&&!inPlace){tab.viewportReady=false;tab.annotations.navigate(target);tab.annotationSignature=undefined;this.emit();}
    });
    wc.on("did-start-loading", () => {
      tab.loading = true;
      sync();
    });
    wc.on("did-stop-loading", () => {
      tab.loading = false;
      sync();
      void this.detectSensitive(tab);
    });
    wc.on("dom-ready", () => {
      tab.viewportReady=true;this.applyViewport(tab,true);
      void wc.insertCSS(PAGE_SCROLLBAR_CSS, { cssOrigin: "user" }).catch((error) => {
        console.warn("[browser] scrollbar CSS injection failed", error);
      });
    });    wc.on('did-navigate',()=>{if(Math.abs(wc.getZoomFactor()-1)>.001)wc.setZoomFactor(1);sync();});
    wc.on("did-navigate-in-page", sync);
    wc.on("page-title-updated", sync);
    wc.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (isMainFrame && errorCode !== -3) {
        console.warn(`[browser] load failed (${errorCode} ${errorDescription}) ${validatedURL}`);
      }
      sync();
    });
    wc.on("render-process-gone", (_event, details) => {
      tab.viewportReady=false;tab.viewportSignature=undefined;
      console.warn(`[browser] renderer gone: ${details.reason}`);
      const now = Date.now();
      const crashedRecently = tab.lastCrashReloadAt !== undefined && now - tab.lastCrashReloadAt < 30_000;
      tab.lastCrashReloadAt = now;
      setTimeout(() => {
        if (wc.isDestroyed()) return;
        if (crashedRecently) void wc.loadURL("about:blank").catch(() => {});
        else wc.reload();
      }, 250);
    });

    void wc.loadURL(url).catch(() => {});

    if (activate) {
      this.activate(id);
    } else {
      this.emit();
    }
    return id;
  }

  touch(): void { this.lastUsed = Date.now(); }

  show(): void { this.visible = true; const tab = this.activeTab(); if (tab) { this.win.contentView.addChildView(tab.view); tab.view.setBounds(this.bounds); } this.emit(); }
  hide(): void { this.visible = false; const tab = this.activeTab(); if (tab) { try { this.win.contentView.removeChildView(tab.view); } catch {  } } this.emit(); }
  disposeTabs(): void { this.hide(); for (const tab of this.tabs.values()) { try { tab.view.webContents.close(); } catch {  } } this.tabs.clear(); this.order.length = 0; this.activeId = -1; this.manualPrivate.clear(); this.autoPrivate.clear(); this.localFiles?.clear(); this.emit(); }

  closeTab(id: number): void {
    const tab = this.tabs.get(id);
    if (!tab) return;

    const index = this.order.indexOf(id);
    this.order.splice(index, 1);
    this.tabs.delete(id);
    this.manualPrivate.delete(id);
    this.autoPrivate.delete(id);

    if (this.activeId === id) {
      try {
        this.win.contentView.removeChildView(tab.view);
      } catch {
      }
    }
    tab.view.webContents.close();

    if (this.tabs.size === 0) { this.activeId = -1; this.emit(); return; }
    if (this.activeId === id) {
      this.activeId = -1;
      this.activate(this.order[Math.min(index, this.order.length - 1)]!);
    } else {
      this.emit();
    }
  }

  switchTab(id: number): void {
    if (!this.tabs.has(id) || id === this.activeId) return;
    this.activate(id);
  }

  cycleTab(direction: 1 | -1): void {
    if (this.order.length < 2) return;
    const index = this.order.indexOf(this.activeId);
    const next = this.order[(index + direction + this.order.length) % this.order.length]!;
    this.activate(next);
  }

  navigate(url: string): void {
    this.touch();
    if (!this.allowsNavigation(url)) return;
    const tab = this.activeTab();
    if (!tab) { this.createTab(url); return; }
    void tab.view.webContents.loadURL(url).catch(() => {});
  }

  back(): void {
    const wc = this.activeTab()?.view.webContents;
    if (wc?.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
  }

  forward(): void {
    const wc = this.activeTab()?.view.webContents;
    if (wc?.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
  }

  reload(): void {
    this.activeTab()?.view.webContents.reload();
  }

  stop(): void {
    this.activeTab()?.view.webContents.stop();
  }

  setBounds(rect: LayoutRect, preview=false): void {
    const [contentWidth, contentHeight] = this.win.getContentSize();
    const x = Math.max(0, Math.round(rect.x));
    const y = Math.max(0, Math.round(rect.y));
    this.bounds = {
      x,
      y,
      width: Math.max(0, Math.min(Math.round(rect.width), contentWidth - x)),
      height: Math.max(0, Math.min(Math.round(rect.height), contentHeight - y)),
    };
    this.previewMode=preview;
    if (this.visible) this.activeTab()?.view.setBounds(this.bounds);
    for(const tab of this.tabs.values()){this.applyViewport(tab);this.syncAnnotationPicker(tab);}
  }

  private applyViewport(tab:Tab,force=false):void {
    const wc=tab.view.webContents;if(wc.isDestroyed()||!tab.viewportReady)return;
    const viewport=previewViewport(this.bounds,this.previewMode),signature=JSON.stringify(viewport);
    if(!force&&tab.viewportSignature===signature)return;
    if(Math.abs(wc.getZoomFactor()-1)>.001)wc.setZoomFactor(1);
    if(viewport){tab.view.setBounds(this.bounds);wc.enableDeviceEmulation(viewport);tab.emulated=true;}
    else if(tab.emulated){wc.disableDeviceEmulation();tab.emulated=false;}
    tab.viewportSignature=signature;
  }

  getTabs(): TabInfo[] {
    return this.order.map((id) => {
      const tab = this.tabs.get(id)!;
      return {
        id,
        title: tab.title || "New Tab",
        url: tab.url,
        loading: tab.loading,
        private: this.isPrivate(id),
        ...(tab.annotations.count ? { annotationCount: tab.annotations.count } : {}),
      };
    });
  }

  getActiveId(): number {
    return this.activeId;
  }

  getTabUrls(): string[] {
    return this.order.map((id) => this.tabs.get(id)!.url);
  }

  getActiveIndex(): number {
    return Math.max(0, this.order.indexOf(this.activeId));
  }

  isPrivate(tabId?: number): boolean {
    const id = tabId ?? this.activeId;
    const url = this.tabs.get(id)?.url;
    return id >= 0 && (this.manualPrivate.has(id) || this.autoPrivate.has(id) || !!url && /^file:/i.test(url) && !this.localFiles?.canRead(url));
  }

  isBlocked(tabId?: number): boolean {
    return this.agentPaused || this.isPrivate(tabId);
  }

  setAgentPaused(value: boolean): void {
    this.agentPaused = value;
    this.emit();
  }

  setPrivate(tabId: number, value: boolean): void {
    const origin = this.originOf(tabId);
    if (value) {
      this.manualPrivate.add(tabId);
      if (origin) this.shieldedOrigins.add(origin);
    } else {
      this.manualPrivate.delete(tabId);
      this.autoPrivate.delete(tabId);
      if (origin) this.shieldedOrigins.delete(origin);
    }
    this.emit();
  }

  getWebContents(id?: number): WebContents | undefined {
    const tab = id === undefined ? this.activeTab() : this.tabs.get(id);
    return tab?.view.webContents;
  }

  async snapshotData(tabId?: number): Promise<SnapshotData | null> {
    const wc = this.getWebContents(tabId);
    if (!wc) return null;
    try {
      return (await wc.executeJavaScript(SNAPSHOT_SCRIPT)) as SnapshotData;
    } catch {
      return null;
    }
  }

  async pageContext(): Promise<{ url: string; title: string } | null> {
    if (this.isBlocked()) return null;
    const tab = this.activeTab();
    if (!tab || !/^(https?|file):/i.test(tab.url)) return null;
    return { url: tab.url, title: tab.title || "" };
  }

  private originOf(tabId: number): string | null {
    const tab = this.tabs.get(tabId);
    if (!tab) return null;
    try {
      const url = new URL(tab.url);
      return /^https?:$/.test(url.protocol) ? url.origin : null;
    } catch {
      return null;
    }
  }

  getAnnotations(tabId = this.activeId): HtmlAnnotations | null {
    const tab = this.tabs.get(tabId); if (!tab) return null;
    this.syncAnnotationPicker(tab);
    return this.annotationState(tab);
  }

  private annotationState(tab: Tab): HtmlAnnotations | null {
    const reason = this.agentPaused ? 'Resume browser access before annotating or sending comments.' :
      this.isPrivate(tab.id) ? 'Unshield this page before annotating or sending comments.' :
      tab.loading ? 'Wait for the HTML page to finish loading.' :
      htmlFileKey(tab.url) !== tab.annotations.key ? 'Preview file URL changed. Reload it before annotating or sending comments.' : '';
    return tab.annotations.view(reason);
  }

  isAnnotationPicking(tabId = this.activeId): boolean {
    return this.visible && !this.previewMode && tabId === this.activeId && !!this.getAnnotations(tabId)?.enabled;
  }

  private async annotationTab(tabId: number, documentId: number): Promise<Tab> {
    const tab = this.tabs.get(tabId);
    if (!tab || this.activeId !== tabId || tab.annotations.documentId !== documentId) throw new Error('Browser tab or document changed. Review your comments and try again.');
    await this.refreshPrivacy(tabId);
    if (this.tabs.get(tabId) !== tab || this.activeId !== tabId || tab.annotations.documentId !== documentId) throw new Error('Browser tab or document changed. Review your comments and try again.');
    const state = this.getAnnotations(tabId);
    if (!state?.available) throw new Error(state?.reason || 'Annotations are only available on authorized local HTML files.');
    return tab;
  }

  async setAnnotationMode(tabId: number, documentId: number, enabled: boolean): Promise<void> {
    const tab = enabled ? await this.annotationTab(tabId, documentId) : this.tabs.get(tabId);
    if (!tab || tab.annotations.documentId !== documentId) throw new Error('Browser document changed.');
    tab.annotations.enabled = enabled; this.emit();
  }

  async saveAnnotation(tabId: number, documentId: number, comment: unknown, id?: unknown): Promise<void> {
    const tab = await this.annotationTab(tabId, documentId);
    tab.annotations.save(comment, id);
    if (id === undefined) this.annotationControl(tab, 'clear');
    this.emit();
  }

  async removeAnnotation(tabId: number, documentId: number, id: unknown): Promise<void> {
    const tab = await this.annotationTab(tabId, documentId); tab.annotations.remove(id); this.emit();
  }

  async selectAnnotationParent(tabId: number, documentId: number, index: number): Promise<void> {
    const tab = await this.annotationTab(tabId, documentId);
    if (!this.isAnnotationPicking(tabId)) throw new Error('Enable component selection first.');
    if (!Number.isInteger(index) || index < 0 || index >= tab.annotations.selection.length) throw new Error('Component selection changed.');
    this.annotationControl(tab, 'parent', index);
  }

  private annotationControl(tab: Tab, action: string, index?: number): void {
    if (!tab.view.webContents.isDestroyed()) tab.view.webContents.send('browser:annotation-control', { documentId: tab.annotations.documentId, action, index });
  }

  async annotationBatch(tabId: number, documentId: number): Promise<AnnotationBatch> {
    const tab = await this.annotationTab(tabId, documentId), canonical = this.localFiles?.readUrl(tab.url);
    if (!canonical) throw new Error('Local file access was revoked or changed.');
    const batch = tab.annotations.batch(tab.url, canonical);
    batch.context += `\n\nBrowser tab ID: ${tabId}. Use reload with tab: ${tabId} to refresh this preview without changing the active tab.`;
    batch.prompt = withBrowserCommentContext(batch.displayText, batch.context);
    return batch;
  }

  annotationSubmitting(tabId: number, batch: AnnotationBatch, rootId?: string, taskId?: string): void {
    this.tabs.get(tabId)?.annotations.submitting(batch, rootId, taskId); this.emit();
  }

  annotationProgress(tabId: number, batch: AnnotationBatch, update: Partial<Pick<CommentProgress, 'activity' | 'reply'>>): void {
    this.tabs.get(tabId)?.annotations.progress(batch, update); this.emit();
  }

  annotationSettled(tabId: number, batch: AnnotationBatch, succeeded: boolean, result: { reply?: string; error?: string; stopped?: boolean } = {}): void {
    const tab = this.tabs.get(tabId); if (!tab) return;
    tab.annotations.settled(batch, succeeded, result); this.emit();
    if (succeeded && tab.annotations.key === batch.key && tab.annotations.documentId === batch.documentId && !this.isBlocked(tabId) && this.localFiles?.canRead(tab.url)) tab.view.webContents.reload();
  }

  private syncAnnotationPicker(tab: Tab): void {
    if (!tab.annotations.ready || tab.view.webContents.isDestroyed()) return;
    const state = this.annotationState(tab);
    const settings: AnnotationPickerSettings = { documentId: tab.annotations.documentId,
      enabled: !!state?.enabled && this.visible && !this.previewMode && this.activeId === tab.id,
      comments: tab.annotations.comments.map((note, index) => ({ number: index + 1, selectors: note.targets.map(target => target.selector) })) };
    const signature = JSON.stringify(settings); if (signature === tab.annotationSignature) return;
    tab.annotationSignature = signature; tab.view.webContents.send('browser:annotation-config', settings);
  }

  async screenshot(tabId?: number): Promise<{ data: string; width: number; height: number } | null> {
    const id = tabId ?? this.activeId;
    if (id !== this.activeId) return null;
    const wc = this.getWebContents(id);
    if (!wc) return null;

    let nativePdf = false;
    try { nativePdf = wc.mainFrame.framesInSubtree.some(frame => frame.url.startsWith('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/')); }
    catch { return null; }
    for (let attempt = 0; !nativePdf && attempt < 3; attempt++) {
      try {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 1000); });
        const image = await Promise.race([wc.capturePage(), timeout]).finally(() => clearTimeout(timer));
        if (!image) break;
        if (!image.isEmpty()) {
          const size = image.getSize();
          return { data: image.toPNG().toString("base64"), width: size.width, height: size.height };
        }
      } catch {
        break;
      }
      await delay(150);
    }

    try {
      const shot = (await this.withDebugger(wc, (send) =>
        send("Page.captureScreenshot", { format: "png" }),
      )) as { data?: string } | null;
      if (shot?.data) {
        const image=nativeImage.createFromBuffer(Buffer.from(shot.data,'base64'));
        if(!image.isEmpty()){const size=image.getSize();return {data:shot.data,width:size.width,height:size.height};}
      }
    } catch {
    }
    return null;
  }

  async scrollPage(
    options: { direction: "up" | "down"; amount?: number; ref?: string },
    tabId?: number,
  ): Promise<string> {
    const wc = this.getWebContents(tabId);
    if (!wc) return "Unknown tab.";
    const script = `(() => {
      const options = ${JSON.stringify(options)};
      if (options.ref) {
        const el = window.__pibrowse && window.__pibrowse.refs && window.__pibrowse.refs.get(options.ref);
        if (!el) return "Stale or unknown ref " + options.ref + ". Call read_page again.";
        el.scrollIntoView({ block: "center", inline: "center" });
        return "Scrolled " + options.ref + " into view.";
      }
      const amount = typeof options.amount === "number" && options.amount > 0 ? options.amount : Math.round(innerHeight * 0.9);
      scrollBy(0, options.direction === "up" ? -amount : amount);
      const max = Math.max(0, document.documentElement.scrollHeight - innerHeight);
      return "Scroll position " + Math.round(scrollY) + " of " + Math.round(max) + ".";
    })()`;
    try {
      return (await wc.executeJavaScript(script)) as string;
    } catch {
      return "Could not scroll this page.";
    }
  }

  async waitFor(
    options: { kind: "idle" | "selector" | "text"; value?: string; timeoutMs?: number },
    tabId?: number,
  ): Promise<string> {
    const wc = this.getWebContents(tabId);
    if (!wc) return "Unknown tab.";
    const timeout = Math.min(Math.max(options.timeoutMs ?? 10000, 250), 30000);
    const deadline = Date.now() + timeout;

    if (options.kind === "idle") {
      while (wc.isLoading() && Date.now() < deadline) await delay(100);
      return wc.isLoading() ? `Page is still loading after ${timeout}ms.` : "Page finished loading.";
    }

    if (!options.value) return `${options.kind} requires a value.`;
    const probe =
      options.kind === "selector"
        ? `(() => { try { return Boolean(document.querySelector(${JSON.stringify(options.value)})); } catch (error) { return false; } })()`
        : `Boolean(document.body && document.body.innerText.includes(${JSON.stringify(options.value)}))`;

    while (Date.now() < deadline) {
      try {
        if (await wc.executeJavaScript(probe)) {
          return options.kind === "selector"
            ? `Selector found: ${options.value}`
            : `Text found: ${options.value}`;
        }
      } catch {
      }
      await delay(150);
    }
    return `Timed out after ${timeout}ms waiting for ${options.kind}: ${options.value}`;
  }

  broadcast(): void {
    this.emit();
  }

  async describeRef(ref: string, tabId?: number): Promise<string | null> {
    const wc = this.getWebContents(tabId);
    if (!wc) return null;
    return this.runScript<string | null>(
      wc,
      `(() => {
        const store = window.__pibrowse;
        const el = store && store.refs.get(${JSON.stringify(ref)});
        if (!el) return null;
        return store.descs.get(${JSON.stringify(ref)}) || ${JSON.stringify(ref)};
      })()`,
    );
  }

  async clickRef(ref: string, tabId?: number): Promise<string> {
    const wc = this.getWebContents(tabId);
    if (!wc) return "Unknown tab.";
    const target = await this.prepareAction(wc, ref);
    if (!target.ok) return target.message;

    if (!target.hit) {
      const clicked = (await this.runScript<boolean>(wc, scriptDomClick(ref))) ?? false;
      return clicked
        ? `Clicked ${target.description} via DOM fallback (${target.hitDescription} covered the click point).`
        : `Could not click ${target.description}.`;
    }

    await delay(200);
    await this.withDebugger(wc, async (send) => {
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: target.x, y: target.y, button: "none", buttons: 0, clickCount: 0 });
      await delay(30);
      await this.runScript(wc, SCRIPT_PULSE_CURSOR(true));
      await send("Input.dispatchMouseEvent", { type: "mousePressed", x: target.x, y: target.y, button: "left", buttons: 1, clickCount: 1 });
      await delay(70);
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: target.x, y: target.y, button: "left", buttons: 0, clickCount: 1 });
    });
    await this.runScript(wc, SCRIPT_PULSE_CURSOR(false));
    await this.runScript(wc, SCRIPT_CLEAR_HIGHLIGHT);
    return `Clicked ${target.description}.`;
  }

  async typeRef(
    ref: string,
    text: string,
    options: { clear: boolean; submit: boolean },
    tabId?: number,
  ): Promise<string> {
    const wc = this.getWebContents(tabId);
    if (!wc) return "Unknown tab.";
    const target = await this.prepareAction(wc, ref);
    if (!target.ok) return target.message;
    if (target.sensitive) {
      return `${target.description} is a credential field. I will not type into it. Ask the user to fill it in themselves.`;
    }
    if (!target.editable) return `${target.description} is not a text field. Use click instead.`;

    if (target.hit) {
      await delay(180);
      await this.clickAt(wc, target.x, target.y);
    } else {
      await this.runScript(wc, scriptFocus(ref));
    }
    if (options.clear) await this.runScript(wc, scriptSelectAll(ref));
    else await this.runScript(wc, scriptCaretEnd(ref));

    await this.withDebugger(wc, async (send) => {
      await send("Input.insertText", { text });
      if (options.submit) {
        const enter = resolveKey("Enter");
        await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: enter.key, code: enter.code, windowsVirtualKeyCode: enter.vk, modifiers: 0 });
        await send("Input.dispatchKeyEvent", { type: "char", key: enter.key, text: enter.text, modifiers: 0 });
        await send("Input.dispatchKeyEvent", { type: "keyUp", key: enter.key, code: enter.code, windowsVirtualKeyCode: enter.vk, modifiers: 0 });
      }
    });

    const value = await this.runScript<string | null>(wc, scriptReadField(ref));
    let note = "";
    if (!(typeof value === "string" && value.includes(text))) {
      const fellBack = (await this.runScript<boolean>(wc, scriptDomType(ref, text))) ?? false;
      note = fellBack
        ? " (used the DOM value fallback; the page may not have seen key events)"
        : " (could not verify the field value)";
    }
    await this.runScript(wc, SCRIPT_CLEAR_HIGHLIGHT);
    return `Typed ${JSON.stringify(text)} into ${target.description}${options.submit ? " and pressed Enter" : ""}${note}.`;
  }

  async hoverRef(ref: string, tabId?: number): Promise<string> {
    const wc = this.getWebContents(tabId);
    if (!wc) return "Unknown tab.";
    const target = await this.prepareAction(wc, ref);
    if (!target.ok) return target.message;
    await delay(150);
    await this.withDebugger(wc, (send) =>
      send("Input.dispatchMouseEvent", { type: "mouseMoved", x: target.x, y: target.y, button: "none", buttons: 0, clickCount: 0 }),
    );
    await delay(150);
    await this.runScript(wc, SCRIPT_CLEAR_HIGHLIGHT);
    return `Hovering over ${target.description}.`;
  }

  async keyPress(key: string, modifiers: string[], tabId?: number): Promise<string> {
    const wc = this.getWebContents(tabId);
    if (!wc) return "Unknown tab.";
    wc.focus();
    const info = resolveKey(key);
    const mask = modifiersMask(modifiers);
    const text = mask & 8 && key.length === 1 ? key.toUpperCase() : info.text;
    await this.withDebugger(wc, async (send) => {
      await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: info.key, code: info.code, windowsVirtualKeyCode: info.vk, modifiers: mask });
      if (text) await send("Input.dispatchKeyEvent", { type: "char", key: info.key, text, modifiers: mask });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: info.key, code: info.code, windowsVirtualKeyCode: info.vk, modifiers: mask });
    });
    return `Pressed ${[...modifiers, key].join("+")}.`;
  }

  async navigateAndWait(url: string, newTab = false): Promise<string> {
    if (!this.allowsNavigation(url)) return 'Cannot open this URL: unsupported protocol or local file access is unavailable.';
    this.touch();
    if (newTab || !this.getWebContents()) return this.openTab(url);
    const wc = this.getWebContents();
    if (!wc) return "No active tab.";
    const loaded = this.waitForNavigation(wc);
    void wc.loadURL(url).catch(() => {});
    const ok = await loaded;
    const tab = this.getTabs().find((candidate) => candidate.id === this.activeId);
    const title = tab?.title ? `: ${JSON.stringify(tab.title)}` : "";
    return ok
      ? `Navigated to ${tab?.url ?? url}${title}.`
      : `Started loading ${url}, but it has not finished yet.`;
  }

  async openTab(url: string): Promise<string> {
    const id = this.createTab(url, true);
    const wc = this.getWebContents(id);
    if (!wc) return "Could not open a new tab.";
    const ok = await this.waitForLoad(wc);
    const tab = this.getTabs().find((candidate) => candidate.id === id);
    const title = tab?.title ? `: ${JSON.stringify(tab.title)}` : "";
    return ok
      ? `Opened tab [${id}] ${tab?.url ?? url}${title}.`
      : `Opened tab [${id}] and started loading ${url}.`;
  }

  async backAndWait(): Promise<string> {
    const wc = this.getWebContents();
    if (!wc) return "No active tab.";
    if (!wc.navigationHistory.canGoBack()) return "There is no back history.";
    const loaded = this.waitForNavigation(wc);
    wc.navigationHistory.goBack();
    const ok = await loaded;
    const tab = this.getTabs().find((candidate) => candidate.id === this.activeId);
    return ok ? `Went back to ${tab?.url ?? "the previous page"}.` : "Went back, but the page is still loading.";
  }

  async forwardAndWait(): Promise<string> {
    const wc = this.getWebContents();
    if (!wc) return "No active tab.";
    if (!wc.navigationHistory.canGoForward()) return "There is no forward history.";
    const loaded = this.waitForNavigation(wc);
    wc.navigationHistory.goForward();
    const ok = await loaded;
    const tab = this.getTabs().find((candidate) => candidate.id === this.activeId);
    return ok ? `Went forward to ${tab?.url ?? "the next page"}.` : "Went forward, but the page is still loading.";
  }

  async reloadAndWait(tabId?: number): Promise<string> {
    const wc = this.getWebContents(tabId);
    if (!wc) return "No active tab.";
    const loaded = this.waitForNavigation(wc);
    wc.reload();
    const ok = await loaded;
    return ok ? "Reloaded the page." : "Reloading the page…";
  }

  private async prepareAction(wc: WebContents, ref: string): Promise<PrepareResult> {
    const result = await this.runScript<PrepareResult>(wc, scriptPrepareAction(ref));
    return result ?? { ok: false, message: "Could not prepare the action (the page may be navigating)." };
  }

  private async clickAt(wc: WebContents, x: number, y: number): Promise<void> {
    await this.withDebugger(wc, async (send) => {
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", buttons: 0, clickCount: 0 });
      await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
      await delay(40);
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
    });
  }

  private async runScript<T>(wc: WebContents, script: string): Promise<T | null> {
    try {
      return (await wc.executeJavaScript(script)) as T;
    } catch {
      return null;
    }
  }

  private async withDebugger<T>(
    wc: WebContents,
    fn: (send: (method: string, params?: Record<string, unknown>) => Promise<unknown>) => Promise<T>,
  ): Promise<T> {
    const alreadyAttached = wc.debugger.isAttached();
    if (!alreadyAttached) wc.debugger.attach("1.3");
    try {
      return await fn(async (method, params) => {
        const automated=method.startsWith("Input.");if(automated)this.automatedInput++;
        try{
          const scale=method==='Input.dispatchMouseEvent'?previewViewport(this.bounds,this.previewMode)?.scale??1:1;
          const mapped=scale!==1&&params?{...params,x:Number(params.x)*scale,y:Number(params.y)*scale}:params;
          return await wc.debugger.sendCommand(method,mapped??{});
        }
        finally{if(automated)this.automatedInput--;}
      });
    } finally {
      if (!alreadyAttached && wc.debugger.isAttached()) {
        try { wc.debugger.detach(); } catch {  }
      }
    }
  }

  private waitForNavigation(wc: WebContents, timeoutMs = 15000): Promise<boolean> {
    return new Promise((resolve) => {
      const done = (ok: boolean) => {
        clearTimeout(timer);
        wc.off("did-stop-loading", onStop);
        wc.off("did-fail-load", onFail);
        resolve(ok);
      };
      const onStop = () => done(true);
      const onFail = (
        _event: unknown,
        _errorCode: number,
        _errorDescription: string,
        _validatedURL: string,
        isMainFrame: boolean,
      ) => {
        if (isMainFrame) done(false);
      };
      const timer = setTimeout(() => done(false), timeoutMs);
      wc.on("did-stop-loading", onStop);
      wc.on("did-fail-load", onFail);
    });
  }

  private waitForLoad(wc: WebContents, timeoutMs = 15000): Promise<boolean> {
    if (!wc.isLoading()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        wc.off("did-stop-loading", onStop);
        resolve(true);
      };
      const onStop = () => done();
      const timer = setTimeout(() => {
        wc.off("did-stop-loading", onStop);
        resolve(false);
      }, timeoutMs);
      wc.on("did-stop-loading", onStop);
    });
  }

  private activeTab(): Tab | undefined {
    return this.tabs.get(this.activeId);
  }

  private activate(id: number): void {
    const previous = this.tabs.get(this.activeId);
    if (previous && previous.id !== id) {
      try {
        this.win.contentView.removeChildView(previous.view);
      } catch {
      }
    }
    this.activeId = id;
    const tab = this.tabs.get(id);
    if (!tab) return;
    if (this.visible) { this.win.contentView.addChildView(tab.view); tab.view.setBounds(this.bounds); }
    this.applyViewport(tab);
    this.emit();
  }

  private emit(): void {
    for (const tab of this.tabs.values()) this.syncAnnotationPicker(tab);
    this.onChange(this.getTabs(), this.activeId);
    const tab = this.activeTab();
    this.onPageState({
      url: tab?.url ?? "",
      title: tab?.title ?? "",
      loading: tab?.loading ?? false,
      canGoBack: tab ? tab.view.webContents.navigationHistory.canGoBack() : false,
      canGoForward: tab ? tab.view.webContents.navigationHistory.canGoForward() : false,
      private: this.isPrivate(),
    });
  }

  async refreshPrivacy(tabId?: number): Promise<void> {
    const tab = tabId === undefined ? this.activeTab() : this.tabs.get(tabId);
    if (tab) await this.detectSensitive(tab);
  }

  private async detectSensitive(tab: Tab): Promise<void> {
    if (this.manualPrivate.has(tab.id)) return;
    if (/^(about|chrome|devtools|view-source):/i.test(tab.url)) {
      this.autoPrivate.delete(tab.id);
      return;
    }
    const origin = this.originOf(tab.id);
    let sensitive = origin !== null && this.shieldedOrigins.has(origin);
    if (!sensitive && /^https?:/i.test(tab.url)) sensitive = SENSITIVE_URL_HINT.test(tab.url);
    if (!sensitive) {
      const hasPasswordField = await this.runScript<boolean>(
        tab.view.webContents,
        "Boolean(document.querySelector('input[type=password]'))",
      );
      sensitive = hasPasswordField === true;
    }
    if (sensitive && origin) this.shieldedOrigins.add(origin);
    const wasPrivate = this.autoPrivate.has(tab.id);
    if (sensitive && !wasPrivate) {
      this.autoPrivate.add(tab.id);
      this.emit();
    } else if (!sensitive && wasPrivate) {
      this.autoPrivate.delete(tab.id);
      this.emit();
    }
  }
}
