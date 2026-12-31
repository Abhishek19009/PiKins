import type { AppUpdate, AppView, BotView } from "./ipc.js";
export function applyViewUpdate(previous: AppView, update: AppUpdate): AppView {
  const data = update.data ?? previous.data;
  const old = new Map(previous.views.map(view => [view.bot.id, view]));
  const patches = new Map(update.views.map(view => [view.botId, view]));
  const views = data.bots.map(bot => {
    const patch = patches.get(bot.id), prior = old.get(bot.id);
    if (!patch) return prior ? { ...prior, bot } : undefined;
    const { botId, ...fields } = patch;
    return { ...prior, ...fields, bot, messages: patch.messages ?? prior?.messages ?? [], collaborations: patch.collaborations ?? prior?.collaborations ?? [] } as BotView;
  }).filter((view): view is BotView => !!view);
  return { data, views, models: update.models ?? previous.models, browser: update.browser, composio: update.composio, error: update.error, docfoo: update.docfoo ?? previous.docfoo, marimo: update.marimo ?? previous.marimo };
}
