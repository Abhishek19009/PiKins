interface CloseEvent { preventDefault(): void; }
interface LifecycleHooks {
  hide(): void;
  show(): void;
  quit(): void;
  immediateExit(): boolean;
  blocked(): string | undefined;
  confirm(): Promise<boolean>;
  shutdown(): Promise<void>;
  warning(message: string): void;
}

export class TrayLifecycle {
  private clean = false;
  private systemEnding = false;
  private pending?: Promise<boolean>;
  constructor(private hooks: LifecycleHooks) {}
  private get mayExit(): boolean { return this.clean || this.systemEnding || this.hooks.immediateExit(); }
  close(event: CloseEvent): void {
    if (this.mayExit) return;
    event.preventDefault(); this.hooks.hide();
  }
  beforeQuit(event: CloseEvent): void {
    if (this.mayExit) return;
    event.preventDefault(); void this.requestQuit();
  }
  sessionEnding(): void { this.systemEnding = true; }
  requestQuit(): Promise<boolean> {
    if (this.clean) return Promise.resolve(true);
    if (this.pending) return this.pending;
    return this.pending = Promise.resolve().then(async () => {
      try {
        const blocked = this.hooks.blocked();
        if (blocked) { this.hooks.show(); this.hooks.warning(blocked); return false; }
        if (!await this.hooks.confirm()) return false;
        await this.hooks.shutdown(); this.clean = true; this.hooks.quit(); return true;
      } catch (error) {
        this.hooks.show(); this.hooks.warning(error instanceof Error ? error.message : String(error)); return false;
      }
    }).finally(() => { this.pending = undefined; });
  }
}
