import type { Message, Handoff } from "../../../shared/contracts/ipc.js";
import type { HistoryWindow } from '../../../shared/chat/history.js';
export interface CachedHistory { messages: Message[]; branchKey: string; sourceKey?: string; page?: HistoryWindow; hasHistory?: boolean; collaborations?: Handoff[]; collaborationKey?: string; }
export class HistoryCache {
  private readonly entries = new Map<string, CachedHistory>();
  private readonly weights = new Map<string, number>();
  private selected = "";
  constructor(private readonly inactiveLimit = 2, private readonly byteLimit = 10 * 1024 * 1024) {}
  select(id: string): void { if(this.selected===id)return;this.selected = id; this.trim(); }
  retain(ids: ReadonlySet<string>): void { for(const id of this.entries.keys())if(!ids.has(id))this.delete(id); }
  get(id: string): CachedHistory | undefined {
    const entry = this.entries.get(id);
    if (entry) { this.entries.delete(id); this.entries.set(id, entry); }
    return entry;
  }
  set(id: string, entry: CachedHistory): void { this.entries.delete(id); this.entries.set(id, entry);this.weights.set(id,this.bytes(entry));this.trim(); }
  delete(id: string): void { this.entries.delete(id);this.weights.delete(id); }
  clear(): void { this.entries.clear();this.weights.clear(); }
  get size(): number { return this.entries.size; }
  private bytes(entry: CachedHistory): number {
    return entry.messages.reduce((sum, message) => sum + 128 + 2 * message.text.length + (message.qna ? 2 * JSON.stringify(message.qna).length : 0), 0);
  }
  private trim(): void {
    let count = 0, bytes = 0;
    for (const id of [...this.entries.keys()].reverse()) {
      if (id === this.selected) continue;
      const weight = this.weights.get(id)??0;
      if (count >= this.inactiveLimit || bytes + weight > this.byteLimit) this.delete(id);
      else { count++; bytes += weight; }
    }
  }
}
