import { randomUUID } from 'node:crypto';
import type { DialogOptions, DialogRequest } from '../../shared/contracts/ipc.js';

export class DialogRequests {
  private pending = new Map<string, (confirmed: boolean) => void>();
  constructor(private send: (request: DialogRequest) => void) {}
  request(options: DialogOptions): Promise<boolean> {
    return new Promise(resolve => { const id = randomUUID(); this.pending.set(id, resolve); try { this.send({ ...options, id }); } catch(error) { this.pending.delete(id); throw error; } });
  }
  respond(id: unknown, confirmed: unknown): boolean {
    if (typeof id !== 'string' || typeof confirmed !== 'boolean') throw new Error('Invalid dialog response.');
    const resolve = this.pending.get(id); if (!resolve) return false;
    this.pending.delete(id); resolve(confirmed); return true;
  }
  cancelAll(): void { for (const resolve of this.pending.values()) resolve(false); this.pending.clear(); }
}
