import { accessoriesKey, type AvatarAccessories } from './avatar-accessories.js';

export interface AvatarIdentity { name: string; color: string; id?: string; avatarVariant?: number; accessories?: AvatarAccessories; }
export const ANIMAL_SPECIES = ['cat', 'dog', 'fox', 'rabbit', 'bear', 'panda', 'raccoon', 'owl', 'penguin', 'frog', 'turtle', 'axolotl'] as const;
export type AnimalSpecies = typeof ANIMAL_SPECIES[number];
export const ANIMAL_NAMES: Readonly<Record<AnimalSpecies, string>> = Object.freeze({
  cat: 'Cat', dog: 'Dog', fox: 'Fox', rabbit: 'Rabbit', bear: 'Bear', panda: 'Panda',
  raccoon: 'Raccoon', owl: 'Owl', penguin: 'Penguin', frog: 'Frog', turtle: 'Turtle', axolotl: 'Axolotl',
});

export function isAvatarVariant(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
export function avatarHash(value: string): number {
  let result = 2166136261;
  for (let i = 0; i < value.length; i++) result = Math.imul(result ^ value.charCodeAt(i), 16777619);
  result ^= result >>> 16; result = Math.imul(result, 0x7feb352d);
  result ^= result >>> 15; result = Math.imul(result, 0x846ca68b);
  return (result ^ (result >>> 16)) >>> 0;
}
export function avatarVariant(bot: AvatarIdentity): number {
  return isAvatarVariant(bot.avatarVariant) ? bot.avatarVariant : avatarHash(bot.id || bot.name);
}
export function avatarKey(bot: AvatarIdentity): string {
  return JSON.stringify([bot.id || '', bot.name, bot.color, avatarVariant(bot), accessoriesKey(bot.accessories)]);
}
export function avatarVariantForSpecies(previous: number, species: AnimalSpecies): number {
  const index = ANIMAL_SPECIES.indexOf(species), count = ANIMAL_SPECIES.length;
  if (!isAvatarVariant(previous) || index < 0) throw new Error('Invalid avatar persona.');
  const base = previous - previous % count;
  return (index <= Number.MAX_SAFE_INTEGER - base ? base : base - count) + index;
}

export function nextAvatarVariant(variants: ReadonlyArray<number | undefined>): number {
  const last = variants.reduce<number>((max, value) => isAvatarVariant(value) ? Math.max(max, value) : max, -1);
  return last < Number.MAX_SAFE_INTEGER ? last + 1 : refreshAvatarVariant(last);
}

export function refreshAvatarVariant(previous: number, entropy = globalThis.crypto.getRandomValues(new Uint32Array(1))[0]!): number {
  const roll = entropy >>> 0, count = ANIMAL_SPECIES.length;
  const species = ((isAvatarVariant(previous) ? previous % count : 0) + 1 + roll % (count - 1)) % count;
  return Math.floor(roll / count) * count + species;
}
