import { estimateTokens, type AgentSession } from "@earendil-works/pi-coding-agent";
import type { SessionUsage } from "../../shared/contracts/ipc.js";

export function sessionUsage(session: Pick<AgentSession, "getSessionStats" | "messages">, archived?: import('../../shared/chat/transcript.js').ArchivedUsage, memory?: { input: number; output: number; cost: number }): SessionUsage {
  const stats = session.getSessionStats(), context = stats.contextUsage;
  const empty = session.messages.length === 0;
  const reported = context?.tokens;
  const estimated = !empty && !(reported != null && Number.isFinite(reported) && reported > 0);
  const contextTokens = empty ? 0 : estimated ? session.messages.reduce((sum, message) => sum + estimateTokens(message), 0) : reported!;
  return {
    input: stats.tokens.input + (archived?.input ?? 0) + (memory?.input ?? 0), output: stats.tokens.output + (archived?.output ?? 0) + (memory?.output ?? 0), cost: stats.cost + (archived?.cost ?? 0) + (memory?.cost ?? 0),
    contextTokens, contextEstimated: estimated,
    contextPercent: context?.percent ?? (context?.contextWindow ? contextTokens / context.contextWindow * 100 : null),
  };
}
