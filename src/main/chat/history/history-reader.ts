import { Worker } from 'node:worker_threads';
import type { HistoryPage, HistoryRequest } from './history-types.js';

export class HistoryReader {
  private worker?: Worker;
  private sequence = 0;
  private closed = false;
  private failure?: Error;
  private readonly pending = new Map<number, { resolve: (page: HistoryPage) => void; reject: (error: Error) => void }>();
  private fail(error: Error): void {
    this.failure = error;
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear(); this.worker?.unref();
  }
  read(request: HistoryRequest): Promise<HistoryPage> {
    if (this.closed || this.failure) return Promise.reject(this.failure ?? new Error('Chat history reader is closed.'));
    if (!this.worker) {
      this.worker = new Worker(new URL('./history-worker.js', import.meta.url));
      this.worker.on('message', (reply: { id: number; page?: HistoryPage; error?: string }) => {
        const pending = this.pending.get(reply.id); if (!pending) return;
        this.pending.delete(reply.id);
        if (reply.error || !reply.page) pending.reject(new Error(reply.error ?? 'Chat history read failed.'));
        else pending.resolve(reply.page);
        if (!this.pending.size) this.worker!.unref();
      });
      this.worker.on('error', error => this.fail(error));
      this.worker.on('exit', code => { if (!this.closed) this.fail(new Error(`Chat history worker exited (${code}).`)); });
      this.worker.unref();
    }
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject }); this.worker!.ref();
      try { this.worker!.postMessage({ id, request }); }
      catch (error) { this.pending.delete(id); reject(error); if (!this.pending.size) this.worker!.unref(); }
    });
  }
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true; this.fail(new Error('Chat history reader is closed.'));
    if (this.worker) await this.worker.terminate();
  }
}
