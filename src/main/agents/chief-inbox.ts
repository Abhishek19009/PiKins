import type { Handoff } from '../../shared/contracts/ipc.js';
import type { Store } from '../storage/store.js';
import { redactSecrets } from '../security/redact.js';

export class ChiefChanged extends Error { constructor() { super('The Chief changed before delivery.'); } }

export class ChiefInbox {
  private pending: Handoff[] = [];
  private admitting = new Set<string>();
  private running = false;
  private closed = false;
  onError: (error: unknown) => void = error => console.error('Chief inbox:', error);
  private report(error: unknown): void { try { this.onError(error); } catch {} }
  constructor(private store: Store, private ready: (botId: string) => boolean, private run: (botId: string, exchange: Handoff) => Promise<string>, private changed: () => void, private delivered: (botId: string, exchange: Handoff, text: string) => void) {}
  get busy(): boolean { return this.running || this.pending.length > 0 || this.admitting.size > 0; }
  async enqueue(exchange: Handoff): Promise<void> {
    if (this.closed || !exchange.detached || this.pending.includes(exchange) || this.admitting.has(exchange.id) || exchange.reportStatus === 'delivered' || exchange.reportStatus === 'delivering') return;
    this.admitting.add(exchange.id);
    try {
      await this.store.transaction(() => { exchange.reportStatus = 'pending'; });
      if (!this.closed) { this.pending.push(exchange); this.changed(); this.flush(); }
    } finally { this.admitting.delete(exchange.id); }
  }
  flush(): void {
    if (this.closed || this.running || !this.pending.length) return;
    const chief = this.store.data.bots.find(bot => bot.role === 'chief');
    if (!chief || this.store.isDeleting(chief.id) || !this.ready(chief.id)) return;
    this.running = true;
    void this.deliver(chief.id, this.pending[0]!).catch(error => this.report(error));
  }
  private async deliver(chiefId: string, exchange: Handoff): Promise<void> {
    let admitted=false, notified=false;
    try {
      try {
        await this.store.transaction(() => { exchange.reportStatus = 'delivering'; exchange.reportedToId = chiefId; delete exchange.reportError; });
      } catch (error) { this.report(error); return; }
      this.pending.shift(); admitted=true;
      try {
        if (this.closed) return;
        const text = await this.run(chiefId, exchange);
        if (this.closed) return;
        if (this.store.bot(chiefId).role !== 'chief') throw new ChiefChanged();
        this.delivered(chiefId, exchange, text); notified=true;
        await this.store.transaction(() => {
          exchange.reportStatus = 'delivered';
          exchange.unreadFor = [...new Set([...(exchange.unreadFor ?? []), chiefId])].filter(id => id !== this.store.data.activeBotId);
        });
      } catch (error) {
        if (this.closed) return;
        if (notified) { exchange.reportStatus='failed';exchange.reportError=redactSecrets(error instanceof Error?error.message:String(error)).slice(0,1000);this.report(error); return; }
        if (error instanceof ChiefChanged) {
          await this.store.transaction(() => { exchange.reportStatus = 'pending'; }); this.pending.unshift(exchange);
        } else {
          const detail = redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 1000);
          this.delivered(chiefId, exchange, `Could not deliver Chief's summary for ${exchange.to?.name ?? 'a teammate'}: ${detail}. The task result remains in Chief's task overview.`);
          await this.store.transaction(() => { exchange.reportStatus = 'failed'; exchange.reportError = detail; });
        }
      }
    } finally {
      this.running = false; if(admitted)this.changed();
      if (admitted) this.flush();
    }
  }
  close(): void {
    this.closed = true;
    const pending = this.pending; this.pending = [];
    if (pending.length) this.store.background(() => { for (const exchange of pending) exchange.reportStatus = 'interrupted'; });
  }
}
