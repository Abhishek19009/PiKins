import type { QnaBatch } from '../../shared/contracts/ipc.js';
import type { NotificationHooks } from './permission-notifications.js';
import { redactSecrets } from './redact.js';

type Toast = ReturnType<NotificationHooks['create']>;
export class QnaNotifications {
  private active = new Map<string, { batch: QnaBatch; toast: Toast }>();
  private waiting = new Map<string, QnaBatch>();
  private announced = new WeakSet<QnaBatch>();
  constructor(private hooks: NotificationHooks) {}
  private key(batch: QnaBatch): string { return JSON.stringify([batch.botId, batch.id]); }
  pending(batch: QnaBatch): void {
    const name = this.hooks.botName(batch.botId), key = this.key(batch);
    if (!name || batch.status !== 'pending') return;
    this.waiting.set(key, batch);
    if (this.announced.has(batch) || !this.hooks.background() || !this.hooks.supported()) return;
    this.announced.add(batch);
    try {
      const toast = this.hooks.create(`${redactSecrets(name)} needs your answers`, 'Open PiKins to review the questions.');
      const entry = { batch, toast }; this.active.set(key, entry);
      const remove = () => { if (this.active.get(key) === entry) this.active.delete(key); };
      toast.on('close', remove);
      toast.on('failed', () => { remove(); this.report(new Error('Windows could not display the questions notification.')); });
      toast.on('click', () => {
        remove();
        if (this.waiting.get(key) === batch && this.hooks.botName(batch.botId)) void this.hooks.open(batch.botId).catch(error => this.report(error));
      });
      toast.show();
    } catch (error) { this.active.delete(key); this.report(error); }
  }
  sync(batches: readonly QnaBatch[]): void {
    this.waiting = new Map(batches.filter(batch => batch.status === 'pending' && this.hooks.botName(batch.botId)).map(batch => [this.key(batch), batch]));
    for (const [key, { batch, toast }] of this.active) if (this.waiting.get(key) !== batch) { this.active.delete(key); this.close(toast); }
  }
  dispose(): void {
    const entries = [...this.active.values()]; this.active.clear(); this.waiting.clear();
    for (const { toast } of entries) this.close(toast);
  }
  private report(error: unknown): void { try { this.hooks.error(error); } catch {  } }
  private close(toast: Toast): void { try { toast.close(); } catch (error) { this.report(error); } }
}
