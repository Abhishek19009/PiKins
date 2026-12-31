import { Worker } from 'node:worker_threads';
import type { ProfileChanges } from './profile-database.js';
import type { SummaryQuery } from '../../shared/chat/memory/summary-memory.js';

export class ProfileWriter {
  private readonly worker: Worker;
  private sequence = 0;
  private failure?: Error;
  private closing?: Promise<void>;
  private pending = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void }>();
  constructor(file: string) {
    this.worker = new Worker(new URL('./profile-worker.js', import.meta.url), { workerData: { file } });
    this.worker.on('message', (reply: { id: number; revision?: number; result?: unknown; error?: string }) => {
      const request = this.pending.get(reply.id); if (!request) return;
      this.pending.delete(reply.id);
      if (reply.error) request.reject(new Error(reply.error)); else request.resolve(reply.result ?? reply.revision ?? 0);
      if (!this.pending.size) this.worker.unref();
    });
    this.worker.on('error', error => this.fail(error));
    this.worker.on('exit', code => { if (!this.closing || this.pending.size) this.fail(new Error(`Profile database worker exited (${code}).`)); });
    this.worker.unref();
  }
  private fail(error: Error): void {
    this.failure = error;
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear(); this.worker.unref();
  }
  private request<T = number>(message: object): Promise<T> {
    if (this.failure) return Promise.reject(this.failure);
    const id = ++this.sequence;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: result => resolve(result as T), reject }); this.worker.ref();
      try { this.worker.postMessage({ ...message, id }); }
      catch (error) { this.pending.delete(id); reject(error as Error); if (!this.pending.size) this.worker.unref(); }
    });
  }
  commit(changes: ProfileChanges, revision: number): Promise<number> {
    if (this.closing) return Promise.reject(new Error('Profile database is closed.'));
    return this.request({ kind: 'commit', changes, revision });
  }
  summaries(botId: string, query: SummaryQuery): Promise<unknown> {
    if (this.closing) return Promise.reject(new Error('Profile database is closed.'));
    return this.request<unknown>({ kind: 'summaries', botId, query });
  }
  close(): Promise<void> {
    return this.closing ??= this.request({ kind: 'close' }).then(() => undefined).finally(async () => { await this.worker.terminate(); });
  }
}
