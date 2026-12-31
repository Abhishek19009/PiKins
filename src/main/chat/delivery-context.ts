import type { AgentSession, SessionEntry } from '@earendil-works/pi-coding-agent';
import { DELIVERY_CONTEXT, DELIVERY_NOTES, deliveryContext, type DeliveryContext, type DeliverySource } from '../../shared/chat/delivery-context.js';
import { TRANSCRIPT_BOUNDARY, transcriptBoundary } from '../../shared/chat/transcript.js';

export function latestDeliveryContext(entries: readonly SessionEntry[]): DeliveryContext | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    const context = entry.type === 'custom_message' && entry.customType === DELIVERY_CONTEXT ? deliveryContext(entry.details)
      : entry.type === 'custom' && entry.customType === TRANSCRIPT_BOUNDARY ? transcriptBoundary(entry.data)?.delivery : undefined;
    if (context) return context;
  }
}
const event = (context: DeliveryContext) => ({ customType: DELIVERY_CONTEXT, content: DELIVERY_NOTES[context.source], display: true, details: context });

export async function ensureDeliveryContext(session: Pick<AgentSession, 'sessionManager' | 'sendCustomMessage'>, source: DeliverySource): Promise<void> {
  if (latestDeliveryContext(session.sessionManager.getBranch())?.source === source) return;
  await session.sendCustomMessage(event({ source, timestamp: Date.now() }), { triggerTurn: false });
}

export function restoreDeliveryContext(messages: AgentSession['messages'], context: DeliveryContext | undefined): AgentSession['messages'] {
  if (!context) return messages;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role === 'custom' && message.customType === DELIVERY_CONTEXT && deliveryContext(message.details)?.source === context.source) return messages;
    if (message.role === 'custom' && message.customType === DELIVERY_CONTEXT) return [...messages, { role: 'custom', ...event(context), timestamp: context.timestamp }];
  }
  let start = 0;
  while (start < messages.length && (messages[start]!.role === 'system' || messages[start]!.role === 'compactionSummary')) start++;
  return [...messages.slice(0, start), { role: 'custom', ...event(context), timestamp: context.timestamp }, ...messages.slice(start)];
}
