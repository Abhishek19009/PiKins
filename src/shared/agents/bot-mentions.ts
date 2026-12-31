import type { BotIdentity } from "../contracts/ipc.js";

const validHandle = /^[a-z0-9][a-z0-9-]{0,39}$/;
export function assignBotHandles(bots: BotIdentity[], saved: Record<string, string> = {}): Record<string, string> {
  const registry = { ...saved }, used = new Set(Object.values(saved));
  for (const bot of bots) {
    const prior = registry[bot.id];
    if (prior && validHandle.test(prior)) { bot.handle = prior; continue; }
    const base = (bot.handle && validHandle.test(bot.handle) ? bot.handle : bot.name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32)) || "bot";
    let handle = base, suffix = 2;
    while (used.has(handle)) handle = `${base}-${suffix++}`;
    registry[bot.id] = bot.handle = handle; used.add(handle);
  }
  return registry;
}

export interface BotMention { start: number; end: number; botId: string; handle: string; }
export function botMentions(text: string, bots: readonly BotIdentity[]): BotMention[] {
  const handles = new Map(bots.filter(bot => bot.handle).map(bot => [bot.handle!.toLowerCase(), bot]));
  const code = [...text.matchAll(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g)].map(match => [match.index!, match.index! + match[0].length]);
  const result: BotMention[] = [];
  for (const match of text.matchAll(/@([a-z0-9][a-z0-9-]*)/gi)) {
    const start = match.index!, end = start + match[0].length, handle = match[1]!.toLowerCase(), bot = handles.get(handle);
    if (!bot || /[\p{L}\p{N}_@/\\.]/u.test(text[start - 1] ?? "") || /^[./\\][\p{L}\p{N}_-]/u.test(text.slice(end)) || code.some(([from, to]) => start >= from! && start < to!)) continue;
    result.push({ start, end, botId: bot.id, handle });
  }
  return result;
}

export function mentionQuery(text: string, caret: number): { start: number; end: number; query: string } | null {
  const prefix = text.slice(0, caret), match = /(?:^|[\s([{"'])@([a-z0-9-]*)$/i.exec(prefix);
  if (!match) return null;
  const start = caret - match[1]!.length - 1;
  const before = text.slice(0, start);
  if (before.split("```").length % 2 === 0 || before.slice(before.lastIndexOf("\n") + 1).replace(/```/g, "").split("`").length % 2 === 0) return null;
  const tail = /^[a-z0-9-]*/i.exec(text.slice(caret))![0];
  return { start, end: caret + tail.length, query: match[1]!.toLowerCase() };
}

export function mentionSuggestions(bots: readonly BotIdentity[], query: string, excludedId?: string): BotIdentity[] {
  const needle = query.toLowerCase();
  return bots.filter(bot => bot.id !== excludedId && bot.handle && (bot.handle.includes(needle) || bot.name.toLowerCase().includes(needle)))
    .sort((a, b) => Number(!a.handle!.startsWith(needle)) - Number(!b.handle!.startsWith(needle)) || a.name.localeCompare(b.name)).slice(0, 6);
}

export function resolveBot(bots: readonly BotIdentity[], reference: string): BotIdentity {
  const value = reference.trim(), handle = value.replace(/^@/, "").toLowerCase();
  const byIdentity = bots.find(bot => bot.id === value || bot.handle === handle);
  if (byIdentity) return byIdentity;
  const named = bots.filter(bot => bot.name.toLowerCase() === value.toLowerCase());
  if (named.length === 1) return named[0]!;
  throw new Error(named.length ? "More than one bot has that name. Use its unique @handle." : `No teammate matches ${value.slice(0, 70)}. Use bot_status to find its @handle.`);
}
