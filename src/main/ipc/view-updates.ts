import type { AppUpdate, AppView, BotUpdate, BotView } from "../../shared/contracts/ipc.js";
export class ViewUpdates {
  private revision = -1;
  private previous?: AppView;
  private signatures = new Map<string, string>();
  reset(): void { this.previous = undefined; this.signatures.clear(); }
  next(view: AppView, revision: number): { full?: AppView; update?: AppUpdate } | null {
    const signatures = new Map<string, string>();
    const scalar = (item: BotView) => {
      const { bot, messages, collaborations, pendingReplies, ...rest } = item;
      return { botId: bot.id, ...rest };
    };
    for (const item of view.views) signatures.set(item.bot.id, JSON.stringify(scalar(item)));
    if (!this.previous) { this.previous = view; this.revision = revision; this.signatures = signatures; return { full: view }; }
    const prior = new Map(this.previous.views.map(item => [item.bot.id, item]));
    const views: BotUpdate[] = [];
    for (const item of view.views) {
      const old = prior.get(item.bot.id), changed = !old || this.signatures.get(item.bot.id) !== signatures.get(item.bot.id);
      const messagesChanged = !old || old.messages !== item.messages, exchangesChanged = !old || old.collaborations !== item.collaborations, repliesChanged = !old || old.pendingReplies !== item.pendingReplies;
      if (!changed && !messagesChanged && !exchangesChanged && !repliesChanged) continue;
      views.push({ ...scalar(item), ...(messagesChanged ? { messages: item.messages } : {}), ...(exchangesChanged ? { collaborations: item.collaborations } : {}), ...(repliesChanged ? { pendingReplies: item.pendingReplies ?? [] } : {}) });
    }
    const dataChanged = revision !== this.revision, modelsChanged = view.models !== this.previous.models;
    const shellChanged = JSON.stringify([view.browser, view.composio, view.error, view.docfoo, view.marimo]) !== JSON.stringify([this.previous.browser, this.previous.composio, this.previous.error, this.previous.docfoo, this.previous.marimo]);
    this.previous = view; this.revision = revision; this.signatures = signatures;
    if (!dataChanged && !modelsChanged && !shellChanged && !views.length) return null;
    return { update: { ...(dataChanged ? { data: view.data } : {}), ...(modelsChanged ? { models: view.models } : {}), views, browser: view.browser, composio: view.composio, error: view.error, docfoo: view.docfoo, marimo: view.marimo } };
  }
}
