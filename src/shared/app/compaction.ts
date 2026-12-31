export const COMPACTION_THRESHOLDS = [58_000, 116_000, 232_000, 464_000, 928_000] as const;
export type CompactionThreshold = typeof COMPACTION_THRESHOLDS[number];
export interface CompactionSettings { thresholdTokens: CompactionThreshold; }
export const DEFAULT_COMPACTION_TOKENS: CompactionThreshold = 232_000;

export function validCompactionThreshold(value: unknown): value is CompactionThreshold {
  return typeof value === 'number' && (COMPACTION_THRESHOLDS as readonly number[]).includes(value);
}
export function parseCompactionSettings(value: unknown): CompactionSettings | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const thresholdTokens = (value as Partial<CompactionSettings>).thresholdTokens;
  return validCompactionThreshold(thresholdTokens) ? { thresholdTokens } : null;
}
export function compactionSettings(value: unknown): CompactionSettings {
  return parseCompactionSettings(value) ?? { thresholdTokens: DEFAULT_COMPACTION_TOKENS };
}
