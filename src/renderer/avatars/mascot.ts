import { ANIMAL_NAMES, avatarKey, avatarVariant, type AvatarIdentity } from '../../shared/avatars/avatar.js';
import { isDocfoo } from '../../shared/docfoo/docfoo.js';
import { PIXEL_GRID, pixelAnimal, pixelPaths } from './pixel-avatar.js';
import { DOCFOO_LOGO_TRANSFORM, pixelDocfoo } from './pixel-docfoo.js';
import { accessoriesKey } from '../../shared/avatars/avatar-accessories.js';

const SVG = 'http://www.w3.org/2000/svg';
function svg(tag: string, attrs: Record<string, string> = {}): SVGElement {
  const item = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) item.setAttribute(key, value);
  return item;
}

export function mascot(bot: AvatarIdentity, size: 'normal' | 'large' = 'normal'): HTMLSpanElement {
  const wrap = document.createElement('span');
  wrap.className = `avatar mascot${size === 'large' ? ' mascot-large' : ''}`;
  wrap.dataset.avatarKey = avatarKey(bot); wrap.dataset.color = bot.color;
  wrap.title = bot.name; wrap.setAttribute('role', 'img');
  const docfoo = isDocfoo(bot.id || ''), variant = docfoo ? 0 : avatarVariant(bot);
  const animal = docfoo ? pixelDocfoo() : pixelAnimal(variant, bot.color, bot.accessories);
  if (docfoo) { wrap.classList.add('docfoo-avatar'); wrap.title = 'DocFoo · knowledge graph'; }
  wrap.classList.add('pixel-mascot', `motion-${animal.motion}`);
  wrap.dataset.shape = String(variant); wrap.dataset.species = animal.species;
  wrap.dataset.accessories = accessoriesKey(docfoo ? undefined : bot.accessories);
  wrap.setAttribute('aria-label', docfoo ? 'DocFoo · pixel owl with a genie logo screen face' : `${bot.name} · pixel ${ANIMAL_NAMES[animal.species].toLowerCase()} avatar`);
  wrap.style.setProperty('--mascot-delay', `${animal.delay}s`);
  wrap.style.setProperty('--mascot-period', `${animal.period}s`);
  const grid = animal.grid ?? PIXEL_GRID, extent = grid + 2;
  const graphic = svg('svg', { viewBox: `0 0 ${extent} ${extent}`, 'shape-rendering': 'crispEdges', 'aria-hidden': 'true', focusable: 'false' });
  const shadow = svg('g', { class: 'mascot-shadow', fill: animal.palette.ink, opacity: '.24' });
  shadow.append(svg('rect', { x: docfoo ? '9' : '7', y: String(grid), width: docfoo ? '16' : '12', height: '1' }));
  graphic.append(shadow);
  const figure = svg('g', { class: 'mascot-character' }), pixels = svg('g', { transform: 'translate(1 1)' });
  for (const layer of animal.layers) {
    const cls = layer.name.startsWith('eye-') ? `mascot-eye ${layer.name}` : `mascot-${layer.name}`;
    const part = svg('g', { class: cls, 'data-part': layer.name });
    if (docfoo && layer.name === 'screen-logo') {
      part.setAttribute('transform', DOCFOO_LOGO_TRANSFORM);
      part.setAttribute('data-logo', 'genie');
    }
    for (const path of pixelPaths(layer)) part.append(svg('path', { d: path.d, fill: animal.palette[path.tone], 'data-tone': path.tone }));
    pixels.append(part);
  }
  figure.append(pixels); graphic.append(figure); wrap.append(graphic);
  return wrap;
}
