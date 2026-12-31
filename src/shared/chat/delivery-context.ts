export type DeliverySource = 'app' | 'telegram';
export interface DeliveryContext { source: DeliverySource; timestamp: number; }
export const DELIVERY_CONTEXT = 'pikins.delivery-context';
export const DELIVERY_NOTES: Readonly<Record<DeliverySource, string>> = {
  telegram: '[App event: Telegram delivery. Until the next delivery event, use basic Markdown; share files/images as attachments, not local links.]',
  app: '[App event: PiKins app delivery. Until the next delivery event, use normal Markdown; Telegram restrictions no longer apply.]',
};
export function deliveryContext(value: unknown): DeliveryContext | undefined {
  if (!value || typeof value !== 'object') return;
  const v = value as Partial<DeliveryContext>;
  if ((v.source === 'app' || v.source === 'telegram') && typeof v.timestamp === 'number' && Number.isFinite(v.timestamp)) return { source: v.source, timestamp: v.timestamp };
}
export function deliverySourceForNote(text: string): DeliverySource | undefined {
  return (['app', 'telegram'] as const).find(source => DELIVERY_NOTES[source] === text);
}
