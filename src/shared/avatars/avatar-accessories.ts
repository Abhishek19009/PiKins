export const HAT_STYLES = ['none', 'cap', 'wizard'] as const;
export const GLASSES_STYLES = ['none', 'round', 'black-goggles'] as const;
export const OUTFIT_STYLES = ['none', 'lab-coat'] as const;
export interface AvatarAccessories {
  hat: typeof HAT_STYLES[number];
  glasses: typeof GLASSES_STYLES[number];
  outfit: typeof OUTFIT_STYLES[number];
}
export type AccessorySlot = keyof AvatarAccessories;
export const DEFAULT_ACCESSORIES: Readonly<AvatarAccessories> = Object.freeze({ hat: 'none', glasses: 'none', outfit: 'none' });
export const ACCESSORY_OPTIONS: ReadonlyArray<{ slot: AccessorySlot; label: string; styles: ReadonlyArray<{ value: string; label: string }> }> = [
  { slot: 'hat', label: 'Hat', styles: HAT_STYLES.map(value => ({ value, label: ({ none: 'None', cap: 'Cap', wizard: 'Wizard hat' })[value] })) },
  { slot: 'glasses', label: 'Eyewear', styles: GLASSES_STYLES.map(value => ({ value, label: ({ none: 'None', round: 'Round glasses', 'black-goggles': 'Black goggles' })[value] })) },
  { slot: 'outfit', label: 'Coat', styles: OUTFIT_STYLES.map(value => ({ value, label: ({ none: 'None', 'lab-coat': 'Lab coat' })[value] })) },
];
const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const allowed = <T extends string>(styles: readonly T[], value: unknown): value is T => typeof value === 'string' && (styles as readonly string[]).includes(value);

export function normalizeAccessories(input: unknown): AvatarAccessories {
  const value = record(input);
  return {
    hat: allowed(HAT_STYLES, value.hat) ? value.hat : 'none',
    glasses: allowed(GLASSES_STYLES, value.glasses) ? value.glasses : 'none',
    outfit: allowed(OUTFIT_STYLES, value.outfit) ? value.outfit : 'none',
  };
}
export function parseAccessories(input: unknown): AvatarAccessories | null {
  const value = record(input), keys = Object.keys(value).sort();
  if (keys.join(',') !== 'glasses,hat,outfit' || !allowed(HAT_STYLES, value.hat) || !allowed(GLASSES_STYLES, value.glasses) || !allowed(OUTFIT_STYLES, value.outfit)) return null;
  return { hat: value.hat, glasses: value.glasses, outfit: value.outfit };
}
export function accessoriesKey(input: unknown): string {
  const value = normalizeAccessories(input);
  return `${value.hat}:${value.glasses}:${value.outfit}`;
}
