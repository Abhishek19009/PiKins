import type { BotSelection, ModelInfo } from "../contracts/ipc.js";
import { initialSelection } from '../../../pikins-model/defaults.mjs';

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

export function modelThinkingLevels(model: { reasoning: boolean; thinkingLevelMap?: Partial<Record<typeof THINKING_LEVELS[number], string | null>> }): string[] {
  if (!model.reasoning) return ["off"];
  return THINKING_LEVELS.filter(level => {
    const mapped = model.thinkingLevelMap?.[level];
    return mapped !== null && (level !== "xhigh" && level !== "max" || mapped !== undefined);
  });
}

export function thinkingLevels(model: ModelInfo | undefined): readonly string[] {
  return model ? model.levels ?? THINKING_LEVELS : [];
}

export function validateBotSelection(models: readonly ModelInfo[], modelKey: unknown, thinking: unknown): BotSelection {
  if (typeof modelKey !== "string" || !modelKey) throw new Error("Select a model before creating a bot.");
  const model = models.find(item => item.key === modelKey);
  if (!model) throw new Error("Model unavailable. Connect its provider in Settings first.");
  if (typeof thinking !== "string" || !thinking) throw new Error("Select a thinking level before creating a bot.");
  if (!thinkingLevels(model).includes(thinking)) throw new Error("Thinking level not supported by this model.");
  return { modelKey, thinking };
}

export function initialBotSelection(last: BotSelection | null | undefined, models: readonly ModelInfo[]): BotSelection {
  return initialSelection(last, models);
}
