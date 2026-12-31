import { pixelPalette, type PixelAnimal } from './pixel-avatar.js';
import { Raster } from './pixel-raster.js';

export const DOCFOO_LOGO_TRANSFORM = 'translate(16 15) scale(0.65) translate(-16 -15)';

const GENIE_MARK = [
  '..............###...',
  '.............##.##..',
  '.............##.....',
  '....##.......###....',
  '....####....####....',
  '....############....',
  '....###.####.###....',
  '....##...##...##....',
  '.....##########.....',
  '...#.##......##.....',
  '..#..###....###.....',
  '..#...########......',
  '...#...######...##..',
  '....##..####......#.',
  '......##.##.......#.',
  '................##..',
  '.............###....',
  '..........###.......',
  '.........#..#.......',
  '..........###.......',
] as const;

function logo(): Raster {
  const mark = new Raster(GENIE_MARK.length);
  for (const [y, row] of GENIE_MARK.entries()) for (let x = 0; x < row.length; x++) {
    if (row[x] === '#') mark.rect(x, y, 1, 1, 'logo');
  }
  return mark;
}

export function pixelDocfoo(): PixelAnimal {
  const ears = new Raster(32).boxes([[3, 1, 2, 3], [4, 3, 3, 3], [5, 5, 4, 2]]).mirrored().outlined();
  ears.rect(4, 2, 1, 3, 'highlight', true).rect(27, 2, 1, 3, 'highlight', true);
  const body = new Raster(32).boxes([[8, 20, 16, 6], [10, 26, 12, 3], [12, 29, 8, 1]]).outlined();
  body.block(12, 24, 8, 4, 'light').rect(13, 26, 1, 1, 'shade').rect(18, 26, 1, 1, 'shade');
  const wings = new Raster(32).boxes([[3, 20, 5, 4], [4, 24, 5, 3], [6, 27, 3, 1]]).mirrored().outlined();
  const feet = new Raster(32).boxes([[9, 30, 5, 1], [18, 30, 5, 1]], 'brown').outlined(false);
  const head = new Raster(32).boxes([[8, 5, 16, 1], [5, 6, 22, 2], [3, 8, 26, 12], [5, 20, 22, 3], [8, 23, 16, 1]]).outlined();
  head.rect(7, 6, 7, 1, 'highlight', true).rect(4, 9, 1, 10, 'light', true);
  const screen = new Raster(32).block(5, 7, 22, 16, 'ink').block(6, 8, 20, 14, 'screen');
  const glyph = logo(), face = new Raster(32);
  for (let y = 0; y < glyph.size; y++) for (let x = 0; x < glyph.size; x++) {
    const tone = glyph.at(x, y); if (tone) face.rect(x + 6, y + 5, 1, 1, tone);
  }
  return {
    species: 'owl', grid: 32, palette: pixelPalette('#76d9e8'), motion: 'bob', delay: -2.4, period: 7.8,
    layers: [ears.layer('ears'), body.layer('body'), wings.layer('wings'), feet.layer('feet'), head.layer('head'), screen.layer('screen'), face.layer('screen-logo')],
  };
}
