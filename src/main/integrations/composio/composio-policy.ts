import type { ComposioGrant, ComposioToolInfo } from "../../../shared/contracts/ipc.js";
import { redactSecrets } from "../../security/redact.js";

const MUTATING = new Set(["createHint", "updateHint", "destructiveHint"]);
const PRIVATE_FIELD = /password|secret|token|credential|api[_-]?key|authorization|cookie|private[_-]?key/i;
export const MAX_GRANTED_TOOLS = 40;

export function classifyTool(tags: readonly string[]): "read" | "write" {
  return tags.includes("readOnlyHint") && !tags.some(t => MUTATING.has(t)) ? "read" : "write";
}
export function safePreview(value: unknown, limit = 360): string {
  const walk = (input: unknown, depth: number): unknown => {
    if (depth > 4) return "[nested]";
    if (Array.isArray(input)) return input.slice(0, 8).map(v => walk(v, depth + 1));
    if (input && typeof input === "object") return Object.fromEntries(Object.entries(input).slice(0, 20).map(([k, v]) => [k, PRIVATE_FIELD.test(k) ? "[redacted]" : walk(v, depth + 1)]));
    return typeof input === "string" ? redactSecrets(input.slice(0, limit)) : input;
  };
  try { return JSON.stringify(walk(value, 0)).slice(0, limit); } catch { return "[unavailable]"; }
}
export function granted(grant: ComposioGrant | undefined, botId: string, accountId: string, tool: string): boolean {
  return !!grant && grant.botId === botId && grant.accountId === accountId && grant.tools.includes(tool);
}
export function validateGrantTools(toolkit: string, requested: string[], catalog: ComposioToolInfo[]): string[] {
  if (!requested.length || requested.length > MAX_GRANTED_TOOLS || requested.some(x => typeof x !== "string")) throw new Error(`Select 1–${MAX_GRANTED_TOOLS} tools.`);
  const unique = [...new Set(requested)];
  if (unique.length !== requested.length) throw new Error("Duplicate tool selection.");
  const known = new Set(catalog.map(t => t.slug));
  if (unique.some(tool => !known.has(tool))) throw new Error(`Tool does not belong to ${toolkit}.`);
  return unique;
}
export function approvedMcpDestination(raw: string): URL {
  const url = new URL(raw);
  if (url.protocol !== "https:" || !(url.hostname === "composio.dev" || url.hostname.endsWith(".composio.dev"))) throw new Error("MCP endpoint is not on a trusted Composio HTTPS origin.");
  if (url.username || url.password || url.hash) throw new Error("Invalid MCP endpoint URL.");
  return url;
}
