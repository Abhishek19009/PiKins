export const PIXEL_GRID = 24;
export type PixelTone = 'ink' | 'body' | 'shade' | 'deep' | 'light' | 'highlight' | 'cream' | 'eye' | 'screen' | 'logo' | 'brown' | 'white' | 'black' | 'brown-light' | 'brown-shade' | 'lens' | 'lens-shade' | 'reflection';
export interface PixelLayer { name: string; pixels: ReadonlyArray<PixelTone | undefined>; size?: number; }
export type PixelBox = readonly [x: number, y: number, width: number, height: number];

export class Raster {
  pixels: Array<PixelTone | undefined>;
  constructor(readonly size = PIXEL_GRID) { this.pixels = Array(size * size).fill(undefined); }
  at(x: number, y: number): PixelTone | undefined {
    return x >= 0 && y >= 0 && x < this.size && y < this.size ? this.pixels[y * this.size + x] : undefined;
  }
  rect(x: number, y: number, width: number, height: number, tone: PixelTone = 'body', inside = false): this {
    for (let row = Math.max(0, y); row < Math.min(this.size, y + height); row++) {
      for (let col = Math.max(0, x); col < Math.min(this.size, x + width); col++) {
        if (!inside || this.at(col, row) !== undefined && this.at(col, row) !== 'ink') this.pixels[row * this.size + col] = tone;
      }
    }
    return this;
  }
  boxes(boxes: readonly PixelBox[], tone: PixelTone = 'body'): this { for (const box of boxes) this.rect(...box, tone); return this; }
  block(x: number, y: number, width: number, height: number, tone: PixelTone = 'body'): this {
    return this.rect(x + 1, y, width - 2, height, tone).rect(x, y + 1, width, height - 2, tone);
  }
  mirrored(): this {
    const original = [...this.pixels];
    for (let y = 0; y < this.size; y++) for (let x = 0; x < this.size; x++) {
      const tone = original[y * this.size + x];
      if (tone) this.pixels[y * this.size + this.size - 1 - x] = tone;
    }
    return this;
  }
  outlined(shading = true): Raster {
    const result = new Raster(this.size);
    for (let y = 0; y < this.size; y++) for (let x = 0; x < this.size; x++) {
      const tone = this.at(x, y); if (!tone) continue;
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        if (!this.at(x + dx!, y + dy!)) result.rect(x + dx!, y + dy!, 1, 1, 'ink');
      }
      const shaded = shading && tone === 'body'
        ? !this.at(x + 2, y) || !this.at(x, y + 2) ? 'shade' : !this.at(x - 1, y - 1) ? 'light' : tone
        : tone;
      result.rect(x, y, 1, 1, shaded);
    }
    return result;
  }
  layer(name: string): PixelLayer {
    return this.size === PIXEL_GRID ? { name, pixels: this.pixels } : { name, pixels: this.pixels, size: this.size };
  }
}

export function pixelPaths(layer: PixelLayer): Array<{ tone: PixelTone; d: string }> {
  const size = layer.size ?? PIXEL_GRID, paths = new Map<PixelTone, string[]>();
  for (let y = 0; y < size; y++) for (let x = 0; x < size;) {
    const tone = layer.pixels[y * size + x];
    if (!tone) { x++; continue; }
    const start = x;
    while (x < size && layer.pixels[y * size + x] === tone) x++;
    const runs = paths.get(tone) ?? []; runs.push(`M${start} ${y}h${x - start}v1h-${x - start}Z`); paths.set(tone, runs);
  }
  return [...paths].map(([tone, runs]) => ({ tone, d: runs.join('') }));
}
