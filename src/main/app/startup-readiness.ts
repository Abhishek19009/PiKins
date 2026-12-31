export class StartupReadiness {
  private settled = false;
  private resolve!: () => void;
  private reject!: (error: unknown) => void;
  private readonly pending = new Promise<void>((resolve, reject) => { this.resolve = resolve; this.reject = reject; });
  constructor() { void this.pending.catch(() => {}); }
  wait(): Promise<void> { return this.pending; }
  complete(): void { if (!this.settled) { this.settled = true; this.resolve(); } }
  fail(error: unknown): void { if (!this.settled) { this.settled = true; this.reject(error); } }
}
