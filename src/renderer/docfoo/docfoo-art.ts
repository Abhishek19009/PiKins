import knowledgeScene from '../assets/docfoo/docfoo-animated.svg';
import scanScene from '../assets/docfoo/scan-animated-face.svg';
import productLogo from '../assets/docfoo/docfoo-laughing-fold-genie.svg';

const scenes = { docfoo: knowledgeScene, scan: scanScene, logo: productLogo };
let instance = 0;

function artwork(scene: keyof typeof scenes): HTMLSpanElement {
  const wrap = document.createElement('span');
  wrap.className = scene === 'logo' ? 'docfoo-heading-logo' : 'docfoo-heading-art';
  if (scene !== 'logo') wrap.dataset.anim = scene;
  wrap.setAttribute('aria-hidden', 'true');
  const graphic = new DOMParser().parseFromString(scenes[scene], 'image/svg+xml').documentElement;
  graphic.setAttribute('focusable', 'false');

  const prefix = `docfoo-${scene}-${++instance}-`, ids = new Map<string, string>();
  for (const item of graphic.querySelectorAll('[id]')) {
    const id = item.id, unique = prefix + id;
    ids.set(id, unique); item.id = unique;
  }
  for (const item of [graphic, ...graphic.querySelectorAll('*')]) for (const attr of [...item.attributes]) {
    if (attr.name === 'aria-labelledby') item.setAttribute(attr.name, attr.value.split(' ').map(id => ids.get(id) ?? id).join(' '));
    else if (attr.value.includes('url(#')) item.setAttribute(attr.name, attr.value.replace(/url\(#([^)]*)\)/g, (match, id: string) => ids.has(id) ? `url(#${ids.get(id)})` : match));
  }
  wrap.append(document.importNode(graphic, true));
  return wrap;
}

export function docfooAnimation(scene: 'docfoo' | 'scan'): HTMLSpanElement { return artwork(scene); }
export function docfooLogo(): HTMLSpanElement { return artwork('logo'); }
