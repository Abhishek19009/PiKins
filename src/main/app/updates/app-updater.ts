import type { AppInstallMode, AppUpdateState } from '../../../shared/app/app-update.js';
import { newerAppVersion, type AppRelease } from './app-release.js';

export interface PreparedAppUpdate {
  version: string;
  cleanup(): Promise<void>;
}
export interface AppUpdaterHooks {
  version: string;
  mode: AppInstallMode;
  release(signal: AbortSignal): Promise<AppRelease>;
  prepare(release: AppRelease, signal: AbortSignal, progress: (phase: 'downloading' | 'verifying', percent?: number) => void): Promise<PreparedAppUpdate>;
  restart(update: PreparedAppUpdate): Promise<boolean>;
  changed(state: AppUpdateState): void;
}
export class AppUpdater {
  private state: AppUpdateState;
  private operation?: Promise<AppUpdateState>;
  private controller?: AbortController;
  private prepared?: PreparedAppUpdate;
  private closed = false;
  constructor(private readonly hooks: AppUpdaterHooks) {
    this.state = { version: hooks.version, mode: hooks.mode, phase: 'idle', staged: false, message: hooks.mode === 'unsupported' ? 'Automatic updates are available in Windows x64 release builds, not development builds.' : 'Get the latest stable release from GitHub. PiKins will restart after verification; your app data stays in place.' };
  }
  snapshot(): AppUpdateState { return { ...this.state }; }
  reportError(message: string): void { this.set({ phase: 'error', message }); }
  private set(patch: Partial<AppUpdateState>): void {
    this.state = { ...this.state, ...patch, staged: !!this.prepared };
    if (!this.closed) this.hooks.changed(this.snapshot());
  }
  check(): Promise<AppUpdateState> {
    if (this.operation) return this.operation;
    if (this.closed) return Promise.reject(new Error('PiKins is closing.'));
    if (this.hooks.mode === 'unsupported') return Promise.resolve(this.snapshot());
    this.controller = new AbortController();
    const pending = this.run().catch(async error => {
      if (this.closed && this.prepared && this.state.phase !== 'restarting') await this.prepared.cleanup().catch(() => {});
      if (!this.closed) this.set({ phase: 'error', percent: undefined, message: error instanceof Error && error.name !== 'TypeError' ? error.message : 'Could not reach GitHub. Check your connection and try again.' });
      return this.snapshot();
    }).finally(() => { this.operation = undefined; this.controller = undefined; });
    this.operation = pending; return pending;
  }
  private async run(): Promise<AppUpdateState> {
    const signal = this.controller!.signal;
    if (!this.prepared) {
      this.set({ phase: 'checking', message: 'Checking the latest stable PiKins release…', percent: undefined });
      const release = await this.hooks.release(signal); signal.throwIfAborted();
      this.set({ latestVersion: release.version });
      if (!newerAppVersion(release.version, this.hooks.version)) {
        this.set({ phase: 'current', message: `PiKins ${this.hooks.version} is up to date.`, percent: undefined }); return this.snapshot();
      }
      this.set({ phase: 'downloading', percent: 0, message: `Downloading PiKins ${release.version}…` });
      this.prepared = await this.hooks.prepare(release, signal, (phase, percent) => this.set({ phase, percent, message: phase === 'downloading' ? `Downloading PiKins ${release.version}…` : 'Verifying the update and preparing a safe restart…' }));
      signal.throwIfAborted();
    }
    this.set({ phase: 'restarting', percent: undefined, message: `Restarting to install PiKins ${this.prepared.version}…` });
    if (!await this.hooks.restart(this.prepared)) this.set({ phase: 'ready', message: `PiKins ${this.prepared.version} is verified and ready. Finish active work and close Marimo notebooks, then select Restart & Install.`, percent: undefined });
    return this.snapshot();
  }
  dispose(): void {
    this.closed = true; this.controller?.abort();
    if (this.prepared && this.state.phase !== 'restarting') void this.prepared.cleanup().catch(() => {});
  }
}
