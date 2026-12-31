import { ANIMAL_SPECIES, avatarHash, isAvatarVariant, type AnimalSpecies } from '../../shared/avatars/avatar.js';
import { normalizeAccessories, type AvatarAccessories } from '../../shared/avatars/avatar-accessories.js';
import { outfitLayer, hatLayer, glassesLayer } from './pixel-accessories.js';
import { Raster, type PixelLayer, type PixelTone } from './pixel-raster.js';
export { PIXEL_GRID, pixelPaths } from './pixel-raster.js';
export type { PixelLayer, PixelTone } from './pixel-raster.js';

export interface PixelAnimal {
  species: AnimalSpecies; layers: PixelLayer[]; palette: Record<PixelTone, string>; grid?: number;
  motion: 'bob' | 'hop' | 'peek'; delay: number; period: number;
}

function mix(color: string, other: string, amount: number): string {
  const channels = [1, 3, 5].map(offset => Math.round(parseInt(color.slice(offset, offset + 2), 16) * (1 - amount) + parseInt(other.slice(offset, offset + 2), 16) * amount));
  return '#' + channels.map(channel => channel.toString(16).padStart(2, '0')).join('');
}
export function pixelPalette(color: string): Record<PixelTone, string> {
  const body = /^#[a-f\d]{6}$/i.test(color) ? color.toLowerCase() : '#59c3b0';
  return {
    body, ink: mix('#232431', body, .12), eye: '#171923', cream: '#fff1d8', screen: '#081924', logo: '#ffffff', brown: '#4b3026', white: '#ffffff', black: '#000000',
    'brown-light': '#775443', 'brown-shade': '#33251f', lens: '#343d46', 'lens-shade': '#20272e', reflection: '#8c9aa5',
    shade: mix(body, '#28243b', .25), deep: mix(body, '#252437', .62),
    light: mix(body, '#fff1d8', .3), highlight: mix(body, '#fff1d8', .6),
  };
}

export function pixelAnimal(variant: number, color: string, accessories?: AvatarAccessories): PixelAnimal {
  const value = isAvatarVariant(variant) ? variant : 0, seed = avatarHash(String(value)), gear = normalizeAccessories(accessories);
  const species = ANIMAL_SPECIES[value % ANIMAL_SPECIES.length]!, layers: PixelLayer[] = [];
  const bit = (shift: number) => (seed >>> shift) & 1, narrow = bit(2), earHeight = bit(4);
  const tail = new Raster(), ears = new Raster();
  switch (species) {
    case 'cat':
      tail.boxes(bit(5) ? [[19, 14, 2, 6], [20, 13, 2, 2], [21, 12, 1, 3]] : [[18, 19, 4, 2], [21, 16, 2, 4], [20, 15, 2, 2]]);
      ears.boxes([[5, 3 - earHeight, 1, 2], [5, 5 - earHeight, 2, 2], [5, 6 - earHeight, 4, 2]]).mirrored();
      break;
    case 'dog':
      tail.boxes([[18, 17, 4, 2], [20, 14 + bit(5), 2, 4]]);
      ears.block(3, 7, 4, 7 + earHeight, 'deep').mirrored();
      break;
    case 'fox':
      tail.boxes([[18, 16, 4, 5], [20, 13, 3, 7], [21, 12, 2, 2]]).rect(21, 12, 2, 4, 'cream').rect(20, 13, 1, 2, 'cream');
      ears.boxes([[4, 2 + earHeight, 2, 3], [4, 5, 4, 3], [5, 4, 2, 2]]).mirrored();
      break;
    case 'rabbit':
      ears.block(6, 1 + earHeight, 3, 8 - earHeight).mirrored().rect(7, 2 + earHeight, 1, 5, 'highlight').rect(16, 2 + earHeight, 1, 5, 'highlight');
      tail.block(19, 18, 3, 3, 'cream');
      break;
    case 'bear': case 'panda':
      ears.block(4, 4, 4, 4, species === 'panda' ? 'deep' : 'body').mirrored();
      ears.rect(5, 5, 2, 2, 'highlight').rect(17, 5, 2, 2, 'highlight');
      break;
    case 'raccoon':
      ears.boxes([[5, 3 + earHeight, 2, 3], [4, 5, 4, 3]], 'deep').mirrored();
      tail.boxes([[18, 17, 4, 4], [20, 14, 3, 5]]).rect(18, 19, 4, 1, 'deep').rect(20, 16, 3, 1, 'deep').rect(21, 14, 2, 1, 'cream');
      break;
    case 'owl':
      ears.boxes([[4, 3 + earHeight, 2, 4], [5, 5, 3, 3]]).mirrored();
      break;
    case 'axolotl':
      ears.boxes([[3, 7, 2, 8], [1, 6 + earHeight, 3, 2], [1, 10, 3, 1], [2, 13, 2, 2]]).mirrored();
      tail.boxes([[18, 18, 5, 2], [21, 17, 2, 2]], 'light');
      break;
  }
  if (tail.pixels.some(Boolean)) layers.push(tail.outlined().layer('tail'));
  if (ears.pixels.some(Boolean)) {
    const finished = ears.outlined();
    if (species === 'cat' || species === 'fox' || species === 'raccoon') {
      finished.rect(6, 5, 1, 2, 'highlight', true).rect(17, 5, 1, 2, 'highlight', true);
    }
    layers.push(finished.layer('ears'));
  }

  const body = new Raster(), feet = new Raster(), wings = new Raster();
  if (species === 'frog') {
    body.block(7, 14, 10, 7).block(4, 17, 5, 4).block(15, 17, 5, 4);
    feet.boxes([[3, 21, 6, 1], [15, 21, 6, 1]], 'light');
  } else if (species === 'turtle') {
    body.block(4, 14, 16, 7);
    feet.boxes([[3, 18, 3, 3], [18, 18, 3, 3], [6, 21, 3, 1], [15, 21, 3, 1]], 'light');
  } else {
    body.block(7 - narrow, 13, 10 + narrow * 2, 8);
    feet.boxes([[6 - narrow, 20, 5, 2], [13, 20, 5 + narrow, 2]], species === 'panda' ? 'deep' : species === 'penguin' || species === 'owl' ? 'light' : 'body');
  }
  const torso = body.outlined();
  torso.block(9, 15, 6, 5, species === 'penguin' || species === 'fox' || species === 'panda' ? 'cream' : 'light');
  if (species === 'turtle') {
    torso.rect(6, 16, 3, 3, 'deep', true).rect(15, 16, 3, 3, 'deep', true).rect(10, 15, 4, 5, 'highlight', true).rect(11, 16, 2, 3, 'shade');
  } else if (species === 'owl') {
    torso.rect(9, 16, 1, 1, 'shade').rect(14, 16, 1, 1, 'shade').rect(10, 18, 1, 1, 'shade').rect(13, 18, 1, 1, 'shade');
  } else {
    torso.rect(7 - narrow, 16, 2, 3, 'shade', true).rect(15 + narrow, 16, 2, 3, 'shade', true);
    torso.rect(8 - narrow, 19, 2, 1, 'highlight', true).rect(14 + narrow, 19, 2, 1, 'highlight', true);
  }
  layers.push(torso.layer('body'), feet.outlined().layer('feet'));
  if (species === 'owl' || species === 'penguin') {
    wings.boxes(species === 'owl' ? [[4, 14, 3, 5], [17, 14, 3, 5]] : [[4, 14, 2, 5], [18, 14, 2, 5]]);
    layers.push(wings.outlined().layer('wings'));
  }

  const outfit = outfitLayer(species, narrow, gear.outfit);
  if (outfit) layers.push(outfit);
  const head = new Raster();
  let eyeY = 8;
  if (species === 'frog') {
    head.block(4, 7, 16, 8).block(5, 5, 5, 5).block(14, 5, 5, 5); eyeY = 6;
  } else if (species === 'turtle') {
    head.block(6, 7, 12, 8); eyeY = 9;
  } else if (species === 'rabbit') {
    head.block(5 + narrow, 7, 14 - narrow * 2, 10); eyeY = 9;
  } else if (species === 'penguin') {
    head.block(6, 5, 12, 12);
  } else if (species === 'owl') {
    head.block(4, 5, 16, 11);
  } else {
    head.block(4 + narrow, 6, 16 - narrow * 2, 10);
    if (species === 'fox') head.rect(3, 10, 18, 3).rect(5, 13, 14, 2);
  }
  const face = head.outlined();
  if (species === 'fox') {
    face.rect(4, 11, 4, 2, 'cream', true).rect(16, 11, 4, 2, 'cream', true).rect(6, 12, 12, 2, 'cream', true).rect(9, 14, 6, 1, 'cream', true);
  } else if (species === 'panda') {
    face.block(6, 7, 5, 6, 'deep').block(13, 7, 5, 6, 'deep').block(9, 12, 6, 3, 'cream');
  } else if (species === 'raccoon') {
    face.rect(5, 8, 14, 4, 'deep', true).rect(10, 8, 4, 1, 'body').block(9, 12, 6, 3, 'cream');
  } else if (species === 'owl') {
    face.block(5, 7, 6, 6, 'cream').block(13, 7, 6, 6, 'cream');
  } else if (species === 'penguin') {
    face.rect(7, 8, 10, 7, 'cream').rect(8, 15, 8, 2, 'cream').rect(11, 7, 2, 3, 'body');
  } else if (species === 'dog') {
    face.block(bit(7) ? 5 : 13, 7, 6, 6, 'deep').block(9, 12, 6, 3, 'cream');
  } else if (species === 'bear' || species === 'cat' || species === 'rabbit') {
    face.block(9, eyeY + 4, 6, 3, 'cream');
    if (species === 'cat') {
      if (bit(8)) face.rect(10, 6, 1, 2, 'deep').rect(13, 6, 1, 2, 'deep');
      face.rect(4 + narrow, 12, 2, 1, 'deep', true).rect(18 - narrow, 12, 2, 1, 'deep', true);
    }
  }
  face.rect(7 + narrow, species === 'rabbit' ? 7 : 6, 3, 1, 'highlight', true);
  if (species !== 'frog') face.rect(5 + narrow, eyeY + 4, 2, 1, 'light', true).rect(17 - narrow, eyeY + 4, 2, 1, 'light', true);
  const mouthY = species === 'frog' ? 12 : eyeY + 5;
  if (species === 'owl' || species === 'penguin') {
    face.rect(11, 12, 2, 1, 'deep').rect(11, 13, 2, 1, 'light');
  } else if (species === 'frog' || species === 'axolotl' || species === 'turtle') {
    face.rect(9, mouthY, 1, 1, 'eye').rect(10, mouthY + 1, 4, 1, 'eye').rect(14, mouthY, 1, 1, 'eye');
    if (bit(9) && species === 'frog') face.rect(6, 12, 1, 1, 'deep').rect(17, 12, 1, 1, 'deep');
  } else {
    face.rect(11, mouthY - 1, 2, 1, 'eye');
    if (bit(9)) face.rect(10, mouthY, 1, 1, 'eye').rect(11, mouthY + 1, 2, 1, 'eye').rect(13, mouthY, 1, 1, 'eye');
    else face.rect(11, mouthY, 1, 1, 'eye').rect(10, mouthY + 1, 1, 1, 'eye').rect(12, mouthY + 1, 2, 1, 'eye');
    if (species === 'dog' && bit(10)) face.rect(11, mouthY + 1, 2, 1, 'highlight');
  }
  layers.push(face.layer('head'));
  const hat = hatLayer(eyeY, gear.hat), glasses = glassesLayer(eyeY, gear.glasses);
  if (hat) layers.push(hat);
  if (glasses && gear.glasses !== 'black-goggles') layers.push(glasses);

  for (const [index, x] of [7, 14].entries()) {
    const pupil = x + bit(12), eye = new Raster();
    eye.rect(x, eyeY, 3, 4, 'cream').rect(pupil, eyeY + 1, 2, 3, 'eye').rect(pupil, eyeY + 1, 1, 1, 'cream');
    layers.push(eye.layer(`eye-${index}`));
  }
  if (glasses && gear.glasses === 'black-goggles') layers.push(glasses);
  return {
    species, layers, palette: pixelPalette(color), motion: (['bob', 'hop', 'peek'] as const)[(seed >>> 16) % 3]!,
    delay: -((seed >>> 19) % 130) / 10, period: 5.6 + ((seed >>> 24) % 36) / 10,
  };
}
