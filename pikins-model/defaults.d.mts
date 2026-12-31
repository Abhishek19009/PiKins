import type { Bot, BotSelection, ModelInfo } from '../src/shared/contracts/ipc.js';
export function defaultThinking(levels?: readonly string[]): string;
export function initialSelection(last: BotSelection | null | undefined, models: readonly ModelInfo[]): BotSelection;
export function applyUnsetDefaults(bots: Bot[]): void;
export function applyDocfooDefaults(data: import('../src/shared/docfoo/docfoo.js').DocfooData, models: readonly import('../src/shared/docfoo/docfoo.js').DocfooModelOption[], preferred: string | null): boolean;
