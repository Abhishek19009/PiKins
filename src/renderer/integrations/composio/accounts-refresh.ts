import type { ComposioAccount } from '../../../shared/contracts/ipc.js';

export class AccountsRefresh {
  private pending?: Promise<void>;
  private revision = 0;
  private signature?: string;
  private closed = false;
  constructor(private readonly actions: {
    load(): Promise<ComposioAccount[]>;
    context(): string;
    render(accounts: ComposioAccount[]): void;
    busy(value: boolean): void;
    error(message: string): void;
  }) {}
  refresh(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.revision++;
    return this.pending ??= this.run().finally(() => { this.pending = undefined; });
  }
  private async run(): Promise<void> {
    this.actions.busy(true);
    try {
      let revision: number;
      do {
        revision = this.revision;
        try {
          const accounts = await this.actions.load(); if (this.closed) return;
          const signature = JSON.stringify([accounts, this.actions.context()]);
          if (signature !== this.signature) { this.actions.render(accounts); this.signature = signature; }
          this.actions.error('');
        } catch (error) {
          if (!this.closed) this.actions.error(error instanceof Error ? error.message : 'Could not refresh connected accounts.');
        }
      } while (!this.closed && revision !== this.revision);
    } finally { if (!this.closed) this.actions.busy(false); }
  }
  dispose(): void { this.closed = true; }
}
