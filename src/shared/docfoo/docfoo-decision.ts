export const DOCFOO_DECISION_CAPABILITY = 'kg.decision-model/1';
export const DEFAULT_DOCFOO_DECISION_MODEL = 'typesafe/jev-1.13';
export interface DocfooDecisionModel { id: string; name: string; }
export interface DocfooDecisionState { model: string; models: DocfooDecisionModel[]; configured: boolean; updatedAt?: number; error?: string; }
export function validDecisionModelId(value: unknown): value is string {
  return typeof value==='string' && value.length<=200 && /^~?[a-zA-Z0-9][a-zA-Z0-9._~:/+\-]*$/.test(value);
}
