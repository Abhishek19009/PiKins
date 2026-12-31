import { randomUUID } from "node:crypto";
import type { BotIdentity, Handoff } from "../../shared/contracts/ipc.js";
import { resolveBot } from "../../shared/agents/bot-mentions.js";
import { Store } from "../storage/store.js";
import { redactSecrets } from "../security/redact.js";
import { isDocfoo } from '../../shared/docfoo/docfoo.js';
import { normalizeAccessories } from '../../shared/avatars/avatar-accessories.js';
import { TaskStopped } from './task-stopped.js';
import type { DeliverySource } from '../../shared/chat/delivery-context.js';

import { PEER_REQUEST, PEER_OUTGOING, PEER_RESULT } from '../../shared/chat/history.js';
export { PEER_REQUEST, PEER_OUTGOING, PEER_RESULT };
export interface TaskContext {
  id: string; botId: string; parent?: TaskContext; root: { id: string; requests: number };
  readonly deliverySource: DeliverySource;
  scopeId: string;
  depth: number; controller: AbortController; exchangeId?: string; resultId?: string; turnTime?: number;
  docfooQueryId?: string;
  denied?: boolean;
  questionsCancelled?: boolean;
  begun?: boolean;
  cleanup: () => void;
}
const identity = (bot: BotIdentity): BotIdentity => ({ id: bot.id, name: bot.name, handle: bot.handle, color: bot.color, avatarVariant: bot.avatarVariant, accessories: normalizeAccessories(bot.accessories) });
export function cancelled(): Error { return new TaskStopped(); }

export class Collaboration {
  onComplete: (exchange: Handoff) => void = () => {};
  onError: (error: unknown) => void = error => console.error('Collaboration:', error);
  private report(error: unknown): void { try { this.onError(error); } catch {  } }
  private tasks = new Map<string, TaskContext>();
  private closing = false;
  private active = new Map<string, TaskContext>();
  private waits = new Map<string, { from: string; to: string }>();
  constructor(private store: Store, private run: (task: TaskContext, question: string, images?: Array<{type:'image';data:string;mimeType:string}>) => Promise<string>, private anchor: (task: TaskContext, exchange: Handoff) => void, private changed: () => void, private transfer?: (senderId: string, targetId: string, ids: string[]) => Promise<{ text: string; images: Array<{type:'image';data:string;mimeType:string}> }>) {}

  task(botId: string, signal?: AbortSignal, parent?: TaskContext, exchangeId?: string, detached = false, deliverySource: DeliverySource = parent?.deliverySource ?? 'app'): TaskContext {
    this.store.availableBot(botId);
    const id = randomUUID(), controller = new AbortController(), source = detached ? undefined : parent?.controller.signal ?? signal;
    const abort = () => controller.abort();
    if (this.closing || source?.aborted) controller.abort(); else source?.addEventListener("abort", abort, { once: true });
    const task: TaskContext = { id, botId, parent, exchangeId, deliverySource, root: parent?.root ?? { id, requests: 0 }, scopeId: !detached && parent ? parent.scopeId : id, depth: parent ? parent.depth + 1 : 0, controller, cleanup: () => source?.removeEventListener("abort", abort) };
    this.tasks.set(id, task); return task;
  }
  resultTask(botId: string, exchange: Handoff): TaskContext {
    const task = this.task(botId, undefined, undefined, undefined, false, exchange.deliverySource);
    task.resultId = exchange.id;
    task.root = [...this.tasks.values()].find(item => item !== task && item.root.id === exchange.rootId)?.root ?? { id: exchange.rootId ?? exchange.id, requests: this.store.data.handoffs.filter(item => item.rootId === exchange.rootId).length };
    return task;
  }
  begin(task: TaskContext): void { if (task.controller.signal.aborted) throw cancelled(); task.begun = true; this.active.set(task.botId, task); }
  current(botId: string): TaskContext | undefined { return this.active.get(botId); }
  finish(task: TaskContext): void {
    if (this.active.get(task.botId) === task) this.active.delete(task.botId);
    this.tasks.delete(task.id); task.cleanup();
  }
  stop(botId: string): void {
    const active = this.active.get(botId), scopes = new Set(active ? [active.scopeId] : [...this.tasks.values()].filter(task => task.botId === botId).map(task => task.scopeId));
    for (const task of this.tasks.values()) if (scopes.has(task.scopeId)) task.controller.abort();
  }
  cancel(exchangeId: string): boolean {
    const task = [...this.tasks.values()].find(item => item.exchangeId === exchangeId);
    if (!task || task.controller.signal.aborted) return false;
    this.cancelTree(task); return true;
  }
  deny(taskId: string, rootId?: string, reason: 'permission' | 'questions' = 'permission'): boolean {
    let task = this.tasks.get(taskId);
    if (!task || rootId && task.root.id !== rootId || task.controller.signal.aborted) return false;
    while (task.parent && task.parent.scopeId === task.scopeId) task = task.parent;
    this.cancelTree(task, true, reason); return true;
  }
  private cancelTree(task: TaskContext, denied = false, reason: 'permission' | 'questions' = 'permission'): void {
    const owned = [...this.tasks.values()].filter(candidate => {
      for (let ancestor: TaskContext | undefined = candidate; ancestor; ancestor = ancestor.parent) if (ancestor === task) return true;
      return false;
    });
    for (const candidate of owned) if (denied) {
      candidate.denied = true;
      candidate.questionsCancelled = reason === 'questions';
      const exchange = this.store.data.handoffs.find(item => item.id === candidate.exchangeId);
      if (exchange) this.store.background(() => { exchange.denied = true; });
    }
    for (const candidate of owned) candidate.controller.abort();
  }
  hasBotWork(botId: string): boolean { return [...this.tasks.values()].some(task => task.botId === botId && !task.controller.signal.aborted); }
  hasWork(rootId: string): boolean { return [...this.tasks.values()].some(task => task.root.id === rootId && !task.controller.signal.aborted); }
  shutdown(): void { this.closing = true; for (const task of this.tasks.values()) task.controller.abort(); }
  waitingOn(botId: string): string | undefined { return [...this.waits.values()].find(wait => wait.from === botId)?.to; }
  async markRead(botId: string): Promise<void> {
    const exchanges = this.store.data.handoffs.filter(exchange => exchange.unreadFor?.includes(botId));
    if(exchanges.length)await this.store.transaction(() => { for(const exchange of exchanges)exchange.unreadFor=exchange.unreadFor!.filter(id=>id!==botId); });
  }
  private markUnread(exchange: Handoff): void {
    const chief = this.store.data.bots.find(bot => bot.role === 'chief');
    exchange.unreadFor = [...new Set([...(exchange.unreadFor ?? []), exchange.fromId, exchange.toId, ...(chief ? [chief.id] : [])])].filter(id => id !== this.store.data.activeBotId);
  }
  private async touch(exchange: Handoff): Promise<void> { this.markUnread(exchange);await this.store.save();this.changed(); }
  started(task: TaskContext, sessionId: string): void {
    const exchange = this.store.data.handoffs.find(item => item.id === task.exchangeId);
    if (exchange) this.store.background(() => { exchange.status = 'running'; exchange.toSessionId = sessionId; this.markUnread(exchange); }, () => this.changed());
  }
  incoming(task: TaskContext, entryId: string, turnTime: number): void {
    task.turnTime = turnTime;
    const exchange = this.store.data.handoffs.find(item => item.id === task.exchangeId);
    if (exchange) this.store.background(() => { exchange.toEntryId = entryId; this.markUnread(exchange); }, () => this.changed());
  }
  private reaches(from: string, to: string, seen = new Set<string>()): boolean {
    if (from === to) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    return [...this.waits.values()].filter(wait => wait.from === from).some(wait => this.reaches(wait.to, to, seen));
  }
  private async prepare(senderId: string, reference: string, question: string, signal: AbortSignal | undefined, detached: boolean): Promise<{ task: TaskContext; exchange: Handoff }> {
    const parent = this.current(senderId);
    if (!parent) throw new Error("Ask a teammate only while working on an active task.");
    if (parent.controller.signal.aborted || signal?.aborted) throw cancelled();
    if (typeof question !== "string" || !question.trim() || question.length > 12000) throw new Error("Ask a specific question of at most 12,000 characters.");
    const target = this.store.availableBot(resolveBot(this.store.data.bots, reference).id), from = this.store.availableBot(senderId);
    if (target.id === senderId) throw new Error("Use your own context instead of requesting yourself.");
    if (detached && from.role !== 'chief') throw new Error('Only Chief can dispatch detached work.');
    if (!detached && this.reaches(target.id, senderId)) throw new Error("That teammate is waiting on this task. Return any clarification in your reply instead of creating a waiting cycle.");
    if (parent.depth >= 3) throw new Error("This task reached its 3-level collaboration limit. Answer from available context or tell the caller what is missing.");
    if (parent.root.requests >= 12) throw new Error("This task reached its 12-request collaboration limit. Use the results already gathered; ask the user before starting more work.");
    const prior = [...this.store.data.handoffs].reverse().find(item => item.rootId === parent.root.id && item.fromId === senderId && item.toId === target.id);
    const exchange: Handoff = { id: randomUUID(), fromId: senderId, toId: target.id, from: identity(from), to: identity(target), question: redactSecrets(question), answer: "", status: "pending", createdAt: Date.now(), rootId: parent.root.id, deliverySource: parent.deliverySource, parentId: parent.exchangeId, threadId: prior?.threadId ?? prior?.id, ...(detached ? { detached: true } : {}) };
    exchange.threadId ??= exchange.id;
    this.anchor(parent, exchange);
    const task = this.task(target.id, undefined, parent, exchange.id, detached); exchange.toTaskId = task.id;
    let requests=parent.root.requests;
    try { await this.store.transaction(() => {
      if(parent.controller.signal.aborted||signal?.aborted)throw cancelled();
      this.store.availableBot(senderId);this.store.availableBot(target.id);
      if(!detached&&this.reaches(target.id,senderId))throw new Error('That teammate is waiting on this task. Avoid a waiting cycle.');
      if(parent.root.requests>=12)throw new Error('This task reached its 12-request collaboration limit.');
      requests=parent.root.requests;parent.root.requests++;this.store.data.handoffs.push(exchange);this.markUnread(exchange);
    }); }
    catch(error){parent.root.requests=requests;this.finish(task);throw error;}
    this.changed();
    if (!detached) this.waits.set(exchange.id, { from: senderId, to: target.id });
    return { task, exchange };
  }
  private async copy(task: TaskContext, senderId: string, attachments: string[], signal?: AbortSignal) {
    const abort = () => task.controller.abort();
    if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
    try {
      if (attachments.length && !this.transfer) throw new Error('Attachment handoff is unavailable.');
      const transferred = attachments.length ? await this.transfer!(senderId, task.botId, attachments) : undefined;
      task.controller.signal.throwIfAborted(); return transferred;
    } finally { signal?.removeEventListener('abort', abort); }
  }
  private failed(task: TaskContext, exchange: Handoff, error: unknown): void {
    const docfooStopped = isDocfoo(task.botId) && this.store.data.docfoo?.queries.find(query => query.id === exchange.docfooQueryId)?.status === 'cancelled';
    exchange.status = this.closing ? 'interrupted' : task.controller.signal.aborted || docfooStopped ? 'cancelled' : 'failed';
    exchange.answer = task.questionsCancelled ? 'The user cancelled the questions. This task was stopped; do not continue, retry or reroute it. Completed external actions are not undone.' : task.denied ? 'The user denied this task. It was stopped; do not retry or reroute the rejected work. Completed external actions are not undone.' : this.closing ? 'This exchange was interrupted when the app closed. Ask again to retry; completed external actions may already have happened.' : task.controller.signal.aborted ? 'This delegated task was stopped. Completed external actions are not undone.' : docfooStopped ? 'DocFoo lookup stopped by the user.' : redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, isDocfoo(task.botId) ? 1000000 : 1000);
  }
  private async completed(exchange: Handoff): Promise<void> {
    this.waits.delete(exchange.id); exchange.completedAt = Date.now();
    if (exchange.detached) exchange.reportStatus = this.closing ? 'interrupted' : 'pending';
    const terminal={...exchange};
    try {
      await this.touch(exchange);
      if (exchange.detached && !this.closing) this.onComplete(exchange);
    } catch(error) {
      Object.assign(exchange,terminal);
      if(exchange.detached){exchange.reportStatus='failed';exchange.reportError=redactSecrets(error instanceof Error?error.message:String(error)).slice(0,1000);}
      this.report(error);
    }
  }
  private async execute(task: TaskContext, exchange: Handoff, question: string, transferred?: { text: string; images: Array<{type:'image';data:string;mimeType:string}> }, signal?: AbortSignal): Promise<{ answer: string; exchange: Handoff }> {
    const abort = () => task.controller.abort();
    if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
    let onAbort = () => {};
    const aborted = new Promise<never>((_resolve, reject) => { onAbort = () => reject(cancelled()); if (task.controller.signal.aborted) onAbort(); else task.controller.signal.addEventListener('abort', onAbort, { once: true }); });
    void aborted.catch(() => {});
    let dispatched = false, execution: Promise<string> | undefined;
    try {
      task.controller.signal.throwIfAborted();
      execution = this.run(task, [question, transferred?.text].filter(Boolean).join('\n\n'), transferred?.images); dispatched = true;
      const answer = await Promise.race([execution, aborted]);
      if (task.controller.signal.aborted) throw cancelled();
      exchange.answer = redactSecrets(answer); exchange.status = 'done';
      return { answer: exchange.answer, exchange };
    } catch (error) {
      if(task.controller.signal.aborted && task.begun && execution)await execution.catch(()=>{});
      this.failed(task, exchange, error); throw error;
    }
    finally {
      signal?.removeEventListener('abort', abort); task.controller.signal.removeEventListener('abort', onAbort);
      if (!dispatched) this.finish(task);
      await this.completed(exchange);
    }
  }
  async request(senderId: string, reference: string, question: string, signal?: AbortSignal, attachments: string[] = []): Promise<{ answer: string; exchange: Handoff }> {
    const { task, exchange } = await this.prepare(senderId, reference, question, signal, false);
    let transferred;
    try { transferred = await this.copy(task, senderId, attachments, signal); }
    catch (error) { this.failed(task, exchange, error); this.finish(task); await this.completed(exchange); throw error; }
    return this.execute(task, exchange, question, transferred, signal);
  }
  async dispatch(senderId: string, reference: string, question: string, signal?: AbortSignal, attachments: string[] = []): Promise<Handoff> {
    const { task, exchange } = await this.prepare(senderId, reference, question, signal, true);
    let transferred;
    try { transferred = await this.copy(task, senderId, attachments, signal); }
    catch (error) { this.failed(task, exchange, error); this.finish(task); await this.completed(exchange); throw error; }
    void this.execute(task, exchange, question, transferred).catch(() => {});
    return exchange;
  }
}
