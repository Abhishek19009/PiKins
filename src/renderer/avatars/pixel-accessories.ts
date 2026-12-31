import type { AvatarAccessories } from '../../shared/avatars/avatar-accessories.js';
import type { AnimalSpecies } from '../../shared/avatars/avatar.js';
import { Raster, type PixelLayer, type PixelTone } from './pixel-raster.js';

function accessory(raster: Raster, name: string): PixelLayer {
  const layer = raster.outlined(false).layer(name);
  return { ...layer, pixels: layer.pixels.map(tone => tone === 'ink' ? 'black' : tone) };
}
function coatLeft(species: AnimalSpecies, narrow: number): number {
  return species === 'turtle' || species === 'frog' ? 5 : 6 - narrow;
}

export function outfitLayer(species: AnimalSpecies, narrow: number, style: AvatarAccessories['outfit']): PixelLayer | undefined {
  if (style === 'none') return;
  const coat = new Raster(), left = coatLeft(species, narrow), width = 24 - left * 2;
  coat.block(left, 15, width, 6, 'white');
  coat.rect(12, 17, 1, 1, 'black').rect(12, 19, 1, 1, 'black');
  coat.rect(8, 18, 2, 1, 'black').rect(15, 18, 2, 1, 'black');
  return accessory(coat, 'accessory-outfit');
}

export function hatLayer(eyeY: number, style: AvatarAccessories['hat']): PixelLayer | undefined {
  if (style === 'none') return;
  const hat = new Raster(), brim = eyeY - 2;
  if (style === 'cap') {
    hat.block(7, Math.max(1, brim - 3), 10, 3, 'brown').rect(5, brim, 15, 1, 'brown');
  } else {
    hat.rect(14, 0, 3, 1, 'brown').rect(12, 1, 6, 1, 'brown').rect(17, 2, 1, 1, 'brown-shade');
    for (let y = 2; y < brim; y++) {
      const width = Math.min(11, 4 + y), left = 12 - Math.floor(width / 2);
      hat.rect(left, y, width, 1, 'brown').rect(left, y, 1, 1, 'brown-light').rect(left + width - 2, y, 2, 1, 'brown-shade');
    }
    hat.rect(7, brim - 1, 11, 1, 'brown-shade').rect(4, brim, 16, 1, 'brown');
    hat.rect(5, brim, 4, 1, 'brown-light').rect(16, brim, 3, 1, 'brown-shade');
  }
  return accessory(hat, 'accessory-hat');
}

function frame(raster: Raster, x: number, y: number, tone: PixelTone): void {
  raster.rect(x + 1, y, 3, 1, tone).rect(x + 1, y + 5, 3, 1, tone);
  raster.rect(x, y + 1, 1, 4, tone).rect(x + 4, y + 1, 1, 4, tone);
}

export function glassesLayer(eyeY: number, style: AvatarAccessories['glasses']): PixelLayer | undefined {
  if (style === 'none') return;
  const glasses = new Raster(), y = eyeY - 1;
  if (style === 'black-goggles') {
    for (const x of [6, 13]) {
      glasses.block(x, y, 5, 5, 'black').rect(x + 1, eyeY, 3, 3, 'lens');
      glasses.rect(x + 1, eyeY + 2, 3, 1, 'lens-shade').rect(x + 1, eyeY, 1, 1, 'reflection');
    }
    glasses.rect(11, eyeY + 1, 2, 1, 'black').rect(4, eyeY + 1, 2, 1, 'black').rect(18, eyeY + 1, 2, 1, 'black');
  } else {
    frame(glasses, 6, y, 'black'); frame(glasses, 13, y, 'black');
    glasses.rect(11, eyeY + 1, 2, 1, 'black').rect(4, eyeY + 1, 2, 1, 'black').rect(18, eyeY + 1, 2, 1, 'black');
  }
  return glasses.layer('accessory-glasses');
}
