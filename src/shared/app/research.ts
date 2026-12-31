export interface ResearchSettings { enabled: boolean; provider: 'parallel' | 'exa'; }
export const DEFAULT_RESEARCH: Readonly<ResearchSettings> = { enabled: true, provider: 'parallel' };
export function parseResearchSettings(raw: unknown): ResearchSettings | null {
  const value = raw as Partial<ResearchSettings> | null;
  return value && typeof value.enabled === 'boolean' && (value.provider === 'parallel' || value.provider === 'exa')
    ? { enabled: value.enabled, provider: value.provider } : null;
}
export function researchSettings(raw: unknown): ResearchSettings { return parseResearchSettings(raw) ?? { ...DEFAULT_RESEARCH }; }
