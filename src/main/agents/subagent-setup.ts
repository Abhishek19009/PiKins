import { randomUUID } from 'node:crypto';
import type { Bot } from '../../shared/contracts/ipc.js';
import { validateSubagentSettings, type SubagentSettings, type SubagentSetup, type SubagentKind } from '../../shared/agents/subagent-setup.js';
import type { Store } from '../storage/store.js';
import type { ModelInfo } from '../../shared/contracts/ipc.js';

interface Waiter { signal?: AbortSignal; abort: () => void; resolve: (saved: boolean) => void; }
interface Pending { record: SubagentSetup; waiters: Set<Waiter>; workspace?: string | null; needsWorkspace: boolean; needsModels: boolean; saving: boolean; }
export interface SetupAnchor { rootId?: string; taskId?: string; }
export interface RetryTicket { agent: SubagentKind; task: string; workspace: string; taskId?: string; partialChanges: boolean; }

export class SubagentSetupRequests {
  onChange: () => void = () => {};
  onRecord: (record: SubagentSetup) => void = () => {};
  private pending = new Map<string, Pending>();
  private retries = new Map<string, { botId: string; ticket: RetryTicket }>();
  private closed = false;
  constructor(private store: Store, private models: () => readonly ModelInfo[], private defaults: (bot: Bot) => { modelKey: string | null; thinking: string | null }) {}
  pendingFor(botId: string): SubagentSetup[] { const p = this.pending.get(botId); return p && p.record.status === 'pending' ? [structuredClone(p.record)] : []; }
  private publish(p: Pending): void { this.onRecord(structuredClone(p.record)); this.onChange(); }
  private values(bot: Bot): SubagentSettings {
    if (bot.subagentSettings) return structuredClone(bot.subagentSettings);
    const defaults = this.defaults(bot), row = { modelKey: defaults.modelKey ?? '', thinking: defaults.thinking ?? '' };
    return { explore: { ...row }, work: { ...row } };
  }
  async prepareRun(botId: string, signal?: AbortSignal, anchor: SetupAnchor = {}): Promise<boolean> {
    const bot = this.store.availableBot(botId);
    if (this.closed || signal?.aborted) return false;
    const pending = this.pending.get(botId);
    if (pending) return this.request(botId, 'run', signal, anchor);
    if (bot.workspace && bot.subagentSettings) return true;
    return this.request(botId, 'run', signal, anchor);
  }
  request(botId: string, mode: SubagentSetup['mode'], signal?: AbortSignal, anchor: SetupAnchor = {}, partialChanges = false): Promise<boolean> {
    const bot = this.store.availableBot(botId);
    if (this.closed || signal?.aborted) return Promise.resolve(false);
    let p = this.pending.get(botId);
    if (p && p.record.status !== 'pending') return Promise.resolve(false);
    if (!p) {
      p = { record: { ...anchor, id: randomUUID(), botId, createdAt: Date.now(), status: 'pending', phase: mode !== 'configure' && !bot.workspace ? 'workspace' : 'models', mode, defaults: this.values(bot), ...(partialChanges ? { partialChanges: true } : {}) }, waiters: new Set(), needsWorkspace: mode !== 'configure', needsModels: mode !== 'run' || !bot.subagentSettings, workspace: mode !== 'configure' ? bot.workspace : undefined, saving: false };
      this.pending.set(botId, p);
    } else {
      if(mode!=='run')p.needsModels=true;
      if (mode !== 'configure') { p.needsWorkspace = true; p.workspace ??= bot.workspace; if (!bot.workspace) p.record.phase = 'workspace'; }
      if (mode === 'retry' || mode === 'run' && p.record.mode === 'configure') p.record.mode = mode;
      if (partialChanges) p.record.partialChanges = true;
    }
    const current = p;
    const promise = new Promise<boolean>(resolve => {
      const waiter: Waiter = { signal, resolve, abort: () => {
        current.waiters.delete(waiter); signal?.removeEventListener('abort', waiter.abort); resolve(false);
        if (!current.waiters.size) this.cancel(botId, current.record.id);
      } };
      current.waiters.add(waiter); signal?.addEventListener('abort', waiter.abort, { once: true });
      if (signal?.aborted) waiter.abort();
    });
    if (current.record.status === 'pending') this.publish(current);
    return promise;
  }
  assertPending(botId: string, id: string, phase?: SubagentSetup['phase']): Pending {
    this.store.availableBot(botId);
    const p = this.pending.get(botId);
    if (!p || p.record.id !== id || p.record.status !== 'pending' || p.saving || phase && p.record.phase !== phase) throw new Error('This subagent setup is no longer waiting. Invoke the subagent or request configuration again.');
    return p;
  }
  workspaceChanged(botId: string): void {
    const p = this.pending.get(botId); if (!p || !p.needsWorkspace) return;
    const bot = this.store.availableBot(botId);
    if (p.record.phase === 'workspace') {
      if (!bot.workspace) return;
      p.workspace = bot.workspace;
      if (bot.subagentSettings && !p.needsModels) { p.record.defaults = this.values(bot); this.finish(p, 'saved'); }
      else { p.record.phase = 'models'; p.record.defaults = this.values(bot); this.publish(p); }
    } else if (p.workspace !== bot.workspace) this.cancel(botId, p.record.id);
  }
  async save(botId: string, id: string, raw: unknown): Promise<boolean> {
    const p = this.assertPending(botId, id, 'models'), choices = validateSubagentSettings(raw, this.models());
    const previous = this.store.availableBot(botId).subagentSettings;
    p.saving = true;
    try {
      await this.store.updateBot(botId, bot => {
        if (this.closed || p.record.status !== 'pending' || !p.waiters.size || p.needsWorkspace && (!bot.workspace || bot.workspace !== p.workspace)) throw new Error('Subagent setup was interrupted. Invoke again.');
        validateSubagentSettings(choices, this.models()); bot.subagentSettings = choices;
      });
      if (this.closed || p.record.status !== 'pending' || !p.waiters.size) {
        await this.store.updateBot(botId, bot => { if (bot.subagentSettings === choices) { if (previous) bot.subagentSettings = previous; else delete bot.subagentSettings; } });
        this.finish(p, p.record.status === 'interrupted' ? 'interrupted' : 'cancelled'); return false;
      }
      p.record.defaults = structuredClone(choices); this.finish(p, 'saved'); return true;
    } catch (error) {
      if (p.record.status !== 'pending') this.finish(p, p.record.status);
      throw error;
    } finally { p.saving = false; }
  }
  private finish(p: Pending, status: SubagentSetup['status']): void {
    if (this.pending.get(p.record.botId) !== p) return;
    p.record.status = status; p.record.finishedAt = Date.now(); this.pending.delete(p.record.botId);
    for (const waiter of p.waiters) { waiter.signal?.removeEventListener('abort', waiter.abort); waiter.resolve(status === 'saved'); }
    p.waiters.clear(); this.publish(p);
  }
  cancel(botId: string, id: string): boolean {
    const p = this.pending.get(botId); if (!p || p.record.id !== id) return false;
    if (p.saving) { p.record.status = 'cancelled'; this.publish(p); }
    else this.finish(p, 'cancelled');
    return true;
  }
  cancelBot(botId: string): void { const p = this.pending.get(botId); if (p) this.cancel(botId, p.record.id); this.clearRetries(botId); }
  recordFailure(botId: string, ticket: RetryTicket): string {
    const id = randomUUID(); this.retries.set(id, { botId, ticket });
    while (this.retries.size > 32) this.retries.delete(this.retries.keys().next().value!);
    return id;
  }
  claimRetry(botId: string, id: string, taskId?: string): RetryTicket {
    const item = this.retries.get(id), bot = this.store.availableBot(botId);
    if (!item || item.botId !== botId || item.ticket.workspace !== bot.workspace || item.ticket.taskId !== taskId) throw new Error('This retry is stale or belongs to another task. Configure settings, then ask the user before a fresh invocation.');
    this.retries.delete(id); return { ...item.ticket };
  }
  clearRetries(botId: string): void { for (const [id, item] of this.retries) if (item.botId === botId) this.retries.delete(id); }
  shutdown(): void {
    this.closed = true; this.retries.clear();
    for (const p of [...this.pending.values()]) { if (p.saving) { p.record.status = 'interrupted'; this.publish(p); } else this.finish(p, 'interrupted'); }
  }
}
