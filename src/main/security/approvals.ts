import { randomUUID } from "node:crypto";
import { Store } from "../storage/store.js";
import type { Approval } from "../../shared/contracts/ipc.js";
import { canRememberAction, approvalDecision, type ApprovalDecision, type SessionPermissions } from '../../shared/security/permissions.js';
const DAY = 24 * 60 * 60_000;

export class Approvals {
  private waiters = new Map<string, (value: boolean) => void>();
  private grants = new Map<string, { all: boolean; tools: Set<string>; workspace: string | null }>();
  private documentGrants = new Set<string>();
  private notebookSession?: { id: string; requestId: string; bots: Set<string> };
  private closed = false;
  private admitting = new Map<string, number>();
  private decisions = new Set<string>();
  hasPendingAdmission(botId: string): boolean { return (this.admitting.get(botId) ?? 0) > 0; }
  private permissionEpoch = new Map<string, number>();
  authorizationEpoch(botId: string): number { return this.permissionEpoch.get(botId) ?? 0; }
  openNotebookSession(id: string, requestId: string): void {
    if(this.notebookSession)this.closeNotebookSession(this.notebookSession.id,this.notebookSession.requestId);
    this.notebookSession = { id, requestId, bots: new Set() }; this.onChange();
  }
  closeNotebookSession(id: string, requestId: string): void {
    if (this.notebookSession?.id !== id || this.notebookSession.requestId !== requestId) return;
    this.notebookSession = undefined;
    this.cancelWhere(item => item.tool === 'marimo_execute' && item.notebookId === id && item.notebookRequestId === requestId); this.onChange();
  }
  notebookExecutors(id?: string, requestId?: string): string[] {
    const session = this.notebookSession;
    return session && session.id === id && session.requestId === requestId ? [...session.bots].sort() : [];
  }
  private notebookGranted(item: Pick<Approval, 'botId' | 'tool' | 'notebookId' | 'notebookRequestId'>): boolean {
    const session = this.notebookSession;
    return item.tool === 'marimo_execute' && !!item.notebookRequestId && !!session && session.id === item.notebookId && session.requestId === item.notebookRequestId && session.bots.has(item.botId);
  }
  private workspaceFor(botId: string): string | null {
    return this.store.data.bots.find(bot => bot.id === botId)?.workspace ?? null;
  }
  private grantFor(botId: string) {
    const grant = this.grants.get(botId);
    if (grant && grant.workspace !== this.workspaceFor(botId)) {
      this.grants.delete(botId);
      this.permissionEpoch.set(botId, (this.permissionEpoch.get(botId) ?? 0) + 1);
      return undefined;
    }
    return grant;
  }
  permissionsFor(botId: string): SessionPermissions {
    const grant = this.grantFor(botId);
    return { all: grant?.all ?? false, tools: [...(grant?.tools ?? []), ...(this.documentGrants.has(botId) ? ['document_execute'] : [])].sort() };
  }
  revoke(botId: string, tool?: string): void {
    this.permissionEpoch.set(botId,(this.permissionEpoch.get(botId)??0)+1);
    if (tool === undefined) this.grants.delete(botId);
    else if (tool === '*') { const grant = this.grants.get(botId); if (grant) grant.all = false; }
    else this.grants.get(botId)?.tools.delete(tool);
    if (tool === undefined || tool === 'marimo_execute') this.notebookSession?.bots.delete(botId);
    if (tool === undefined || tool === 'document_execute') this.documentGrants.delete(botId);
    this.onChange();
  }
  private granted(botId: string, tool: string): boolean {
    const grant = this.grantFor(botId);
    return canRememberAction(tool) && !!(grant?.all || grant?.tools.has(tool));
  }
  onChange: () => void = () => {};
  onPending: (approval: Approval) => void = () => {};
  onDeny: (approval: Approval) => void = () => {};
  onError: (error: unknown) => void = error => console.error('Approvals:', error);
  contextFor: (botId: string) => { rootId?: string; taskId?: string } = () => ({});
  constructor(private store: Store) {}
  async request(botId: string, tool: string, description: string, signal?: AbortSignal, notebookId?: string, notebookRequestId?: string, args = '', context?: { rootId?: string; taskId?: string }): Promise<boolean> {
    if (signal?.aborted || this.closed) return false;
    this.store.availableBot(botId);
    this.grantFor(botId);
    const workspace = this.workspaceFor(botId);
    const granted=()=>workspace===this.workspaceFor(botId)&&(tool==='document_execute'&&this.documentGrants.has(botId)||this.granted(botId,tool)||this.notebookGranted({botId,tool,notebookId,notebookRequestId}));
    const epoch=this.permissionEpoch.get(botId)??0;
    let automatic=false;
    const item: Approval = { ...(context ?? this.contextFor(botId)), id: randomUUID(), botId, workspace, tool, description: description.slice(0,1000), args: args.slice(0,100000), ...(notebookId ? { notebookId } : {}), ...(notebookRequestId ? { notebookRequestId } : {}), status: 'pending', createdAt: Date.now(), expiresAt: Date.now() + DAY };
    this.admitting.set(botId,(this.admitting.get(botId)??0)+1);
    try {
    await this.store.transaction(() => {
      this.store.availableBot(botId);
      automatic=granted();item.status=automatic?'approved':'pending';
      this.store.data.approvals.push(item);
      if(this.store.data.approvals.length>550){
        const active=this.store.data.approvals.filter(a=>a.status==="pending"||a.status==="interrupted");
        const history=this.store.data.approvals.filter(a=>a.status!=="pending"&&a.status!=="interrupted").slice(-500);
        this.store.data.approvals=[...active,...history].sort((a,b)=>a.createdAt-b.createdAt);
      }
    });
    } finally {const count=(this.admitting.get(botId)??1)-1;if(count)this.admitting.set(botId,count);else this.admitting.delete(botId);}
    if(this.closed||this.store.isRetired)return false;
    if(signal?.aborted){this.store.background(()=>{item.status='denied';},()=>this.onChange());return false;}
    if(automatic){this.onChange();return granted()&&epoch===(this.permissionEpoch.get(botId)??0);}
    if(granted()){
      await this.respond(item.id,true,'denied','internal');
      return item.status==='approved'&&!this.closed&&!this.store.isRetired&&!signal?.aborted&&granted()&&epoch===(this.permissionEpoch.get(botId)??0);
    }
    const pending = new Promise<boolean>(resolve => {
      const end = (allowed: boolean) => { clearTimeout(timer); signal?.removeEventListener("abort", abort); this.waiters.delete(item.id); resolve(allowed); };
      const deny = (status: 'denied' | 'expired') => { end(false); void this.respond(item.id, false, status, 'internal').catch(error => this.onError(error)); };
      const timer = setTimeout(() => deny('expired'), DAY);
      const abort = () => deny('denied');
      this.waiters.set(item.id, end);
      if (signal?.aborted) abort(); else signal?.addEventListener("abort", abort, { once: true });
    });
    this.onChange();
    if (this.waiters.has(item.id) && item.status === 'pending') {
      try { this.onPending(item); } catch (error) { try { this.onError(error); } catch {} }
    }
    return pending;
  }
  async respond(id: string, choice: boolean | ApprovalDecision, deniedStatus: "denied"|"expired" = "denied", source: 'human' | 'internal' = 'human'): Promise<boolean> {
    const decision = typeof choice === 'boolean' ? choice ? 'allow' : 'deny' : choice;
    if (!approvalDecision(decision)) throw new Error('Invalid approval decision.');
    const item = this.store.data.approvals.find(a => a.id === id);
    if (!item || item.status !== 'pending' || this.decisions.has(id)) return false;
    this.decisions.add(id);
    try {
    const humanDeny = source === 'human' && decision === 'deny' && deniedStatus === 'denied';
    if(humanDeny){try{this.onDeny(item);}finally{this.waiters.get(id)?.(false);}}
    const sessionBefore=this.notebookSession, epoch=this.permissionEpoch.get(item.botId)??0;
    let allowed=decision!=='deny'&&!this.closed&&item.workspace===this.workspaceFor(item.botId), accepted=false, persistenceError:unknown;
    try { accepted=await this.store.transaction(() => {
      if(item.status!=='pending')return false;
      if(Date.now()>=item.expiresAt){allowed=false;deniedStatus='expired';}
      if(allowed&&(decision==='allow-similar'||decision==='allow-all')&&!canRememberAction(item.tool))throw new Error('This high-risk action needs individual approval every time.');
      if(allowed&&decision==='allow-notebook'){
        if(item.tool!=='marimo_execute'||!item.notebookRequestId||!sessionBefore||this.notebookSession!==sessionBefore||sessionBefore.id!==item.notebookId||sessionBefore.requestId!==item.notebookRequestId)throw new Error('This approval does not belong to the running notebook session.');
      }
      if(allowed&&decision==='allow-document-session'&&item.tool!=='document_execute')throw new Error('This execution grant applies only to document Python, not packages or other tools.');
      item.status=humanDeny?'denied':allowed?'approved':deniedStatus;return true;
    }); } catch(error) {
      if(allowed)throw error;
      item.status=deniedStatus;persistenceError=error;accepted=true;
    }
    if(!accepted)return false;
    allowed=allowed&&!this.closed&&!this.store.isRetired&&item.workspace===this.workspaceFor(item.botId)&&epoch===(this.permissionEpoch.get(item.botId)??0);
    if(allowed&&(decision==='allow-similar'||decision==='allow-all')){
      const grant=this.grantFor(item.botId)??{all:false,tools:new Set<string>(),workspace:this.workspaceFor(item.botId)};
      if(decision==='allow-all')grant.all=true;else grant.tools.add(item.tool);this.grants.set(item.botId,grant);
    }
    if(allowed&&decision==='allow-notebook'){
      if(this.notebookSession!==sessionBefore)allowed=false;else sessionBefore!.bots.add(item.botId);
    }
    if(allowed&&decision==='allow-document-session')this.documentGrants.add(item.botId);
    this.waiters.get(id)?.(allowed);
    if (persistenceError) {
      if (source === 'human') throw persistenceError;
      try { this.onError(persistenceError); } catch {  }
    }
    if (allowed && (decision === 'allow-similar' || decision === 'allow-all' || decision === 'allow-notebook')) {
      for (const other of [...this.store.data.approvals]) {
        if (other.botId === item.botId && other.status === 'pending' && (decision === 'allow-notebook' ? this.notebookGranted(other) : this.granted(other.botId, other.tool))) await this.respond(other.id, true);
      }
    }
    this.onChange(); return true;
    } finally {this.decisions.delete(id);}
  }
  cancelWhere(predicate: (approval: Approval) => boolean): void {
    for (const approval of [...this.store.data.approvals]) if (approval.status === 'pending' && predicate(approval)) {
      this.waiters.get(approval.id)?.(false);
      if(this.store.isRetired)continue;
      void this.respond(approval.id, false, 'denied', 'internal').catch(error => { try { this.onError(error); } catch {} });
    }
  }
  cancelBot(botId: string): void { this.cancelWhere(approval => approval.botId === botId); }
  sweep(): void {
    for (const item of this.store.data.approvals) if ((item.status === "pending" || item.status === "interrupted") && item.expiresAt <= Date.now()) {
      if (item.status === 'pending') { this.waiters.get(item.id)?.(false); void this.respond(item.id, false, 'expired', 'internal').catch(error => this.onError(error)); }
      else this.store.background(() => { item.status = 'expired'; }, () => this.onChange());
    }
  }
  async shutdown(): Promise<void> {
    if(this.closed)return;
    this.closed=true;
    this.grants.clear(); this.documentGrants.clear(); this.notebookSession = undefined;
    for (const resolve of [...this.waiters.values()]) resolve(false);
    if(this.store.isRetired)return;
    await this.store.transaction(() => { for (const item of this.store.data.approvals) if (item.status === 'pending') item.status = 'interrupted'; });
    this.onChange();
  }
}
