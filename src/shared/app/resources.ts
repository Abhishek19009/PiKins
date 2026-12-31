export interface ResourceSettings { piSleepMinutes: number; browserIdleMinutes: number; }
export const DEFAULT_RESOURCES: Readonly<ResourceSettings> = { piSleepMinutes: 1, browserIdleMinutes: 10 };
export function validMinutes(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 1440;
}
export function parseMinutes(text: string): number | null {
  return /^[0-9]+$/.test(text) && validMinutes(Number(text)) ? Number(text) : null;
}
export function resourceSettings(value?: Partial<ResourceSettings>): ResourceSettings {
  return {
    piSleepMinutes: validMinutes(value?.piSleepMinutes) ? value.piSleepMinutes : DEFAULT_RESOURCES.piSleepMinutes,
    browserIdleMinutes: validMinutes(value?.browserIdleMinutes) ? value.browserIdleMinutes : DEFAULT_RESOURCES.browserIdleMinutes,
  };
}
export function validateResources(value: unknown): ResourceSettings {
  const input = value as Partial<ResourceSettings> | null;
  if (!input || !validMinutes(input.piSleepMinutes) || !validMinutes(input.browserIdleMinutes)) throw new Error("Both timeouts must be whole-number minutes from 1 to 1440.");
  return { piSleepMinutes: input.piSleepMinutes, browserIdleMinutes: input.browserIdleMinutes };
}
