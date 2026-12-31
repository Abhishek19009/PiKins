import { app, BrowserWindow } from 'electron';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOCFOO_LOGO_TRANSFORM, pixelDocfoo } from '../dist/renderer/avatars/pixel-docfoo.js';
import { pixelPaths } from '../dist/renderer/avatars/pixel-raster.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(root, 'docs/design');
const genie = !process.argv.includes('--original');
const stem = genie ? 'docfoo-laughing-fold-genie' : 'docfoo-laughing-fold';
const width = 1000, height = 800;
const svg = readFileSync(path.join(root, `src/renderer/assets/docfoo/${stem}.svg`), 'utf8');
const pixel = readFileSync(path.join(root, `src/renderer/assets/docfoo/${stem}-pixel.svg`), 'utf8');
const small = genie ? svg : pixel;
const profile = mkdtempSync(path.join(os.tmpdir(), 'docfoo-logo-preview-'));
app.setPath('userData', profile);

function owlPreview() {
  const animal = pixelDocfoo();
  const layers = animal.layers.filter(layer => genie || layer.name !== 'screen-logo').map(layer => {
    const attrs = layer.name === 'screen-logo'
      ? ` data-preview-logo="pixel" transform="${DOCFOO_LOGO_TRANSFORM}" shape-rendering="crispEdges"` : '';
    return `<g${attrs}>${pixelPaths(layer).map(({ d, tone }) => `<path d="${d}" fill="${animal.palette[tone]}"/>`).join('')}</g>`;
  }).join('');
  const logo = genie ? '' : `<g data-preview-logo="pixel" transform="translate(10 9) scale(.75)" shape-rendering="crispEdges"><path d="${pixel.match(/<path\b[^>]*\bd="([^"]+)"/)[1]}" fill="#ffffff"/></g>`;
  return `<svg viewBox="0 0 34 34" role="img" aria-label="Pixel ${genie ? 'Genie' : 'Laughing Fold'} mark in the DocFoo owl" shape-rendering="crispEdges"><g transform="translate(1 1)">${layers}${logo}</g></svg>`;
}

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>DocFoo — Laughing Fold${genie ? ' Genie' : ''} concept</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#e9eceb;color:#13232b;font-family:"Segoe UI",sans-serif;padding:38px 44px}
header{display:flex;justify-content:space-between;align-items:baseline;margin-bottom:24px}h1{font-size:27px;letter-spacing:-1px;margin:0}header p{font-size:12px;letter-spacing:2px;text-transform:uppercase;color:#617077;margin:0}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:18px}.tile{border-radius:20px;padding:24px;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:346px;border:1px solid #d6dcda;background:#fff;color:#13232b}.dark{background:#081924;color:#fff;border-color:#081924}.hero{width:250px;height:250px}.hero svg,.sample svg{width:100%;height:100%}.wordmark{font-size:31px;font-weight:650;letter-spacing:-1.4px;margin-top:-4px}.caption{font-size:11px;letter-spacing:1.5px;text-transform:uppercase;opacity:.55;margin-top:12px}
footer{display:grid;grid-template-columns:1.1fr 1fr;gap:18px;margin-top:18px}.detail{height:214px;background:#f8faf9;border:1px solid #d6dcda;border-radius:20px;padding:22px 26px}.detail h2{font-size:12px;font-weight:600;letter-spacing:1.2px;text-transform:uppercase;color:#617077;margin:0 0 18px}.sizes{display:flex;align-items:center;gap:30px;height:110px}.sample{text-align:center}.sample span{display:block;font-size:11px;color:#617077;margin-top:12px}.owl-row{display:flex;gap:32px;align-items:center}.owl-row svg{height:118px;width:118px}.owl-small svg{height:47px;width:47px}.note{font-size:12px;color:#617077;margin:19px 0 0;line-height:1.5}
</style></head><body>
<header><h1>DocFoo / ${genie ? 'Genie touch' : 'Laughing Fold'}</h1><p>${genie ? 'Native curves · restrained magic' : 'Product mark · first concept'}</p></header>
<main class="grid"><section class="tile dark"><div class="hero">${svg}</div><div class="wordmark">DocFoo</div><div class="caption">White on midnight</div></section><section class="tile"><div class="hero">${svg}</div><div class="wordmark">DocFoo</div><div class="caption">Single-color / transparent cutouts</div></section></main>
<footer><section class="detail"><h2>${genie ? 'Native SVG at small sizes' : 'Small-size pixel cut'}</h2><div class="sizes"><div class="sample" style="width:88px"><div style="width:80px;height:80px">${small}</div><span>Enlarged</span></div><div class="sample"><div style="width:32px;height:32px">${small}</div><span>32 px</span></div><div class="sample"><div style="width:24px;height:24px">${small}</div><span>24 px</span></div><div class="sample"><div style="width:16px;height:16px">${small}</div><span>16 px</span></div></div></section><section class="detail"><h2>Owl preview · ${genie ? 'pixel-art genie curl' : 'original pixel cut'}</h2><div class="owl-row"><div>${owlPreview()}</div><div class="owl-small">${owlPreview()}</div></div></section></footer>
<p class="note">${genie ? 'Same monochrome genie mark: smooth native curves for the product, stepped pixel curves inside the owl.' : 'Original plain-mask concept retained for reference.'}<br>${genie ? 'The pixel Genie mark is now used for every DocFoo avatar in PiKins.' : 'The live app uses the approved Genie revision.'}</p>
</body></html>`;

let instance = 0;
const preview = html.replace(/<svg\b[\s\S]*?<\/svg>/g, markup => {
  const prefix = `preview-${++instance}-`;
  return markup.replace(/\bid="([^"]+)"/g, (_, id) => `id="${prefix}${id}"`)
    .replace(/aria-labelledby="([^"]+)"/g, (_, ids) => `aria-labelledby="${ids.split(' ').map(id => prefix + id).join(' ')}"`);
});

app.whenReady().then(async () => {
  mkdirSync(output, { recursive: true });
  const page = path.join(output, `${stem}.html`);
  writeFileSync(page, preview);
  const win = new BrowserWindow({ width, height, useContentSize: true, show: false, frame: false, webPreferences: { sandbox: true, offscreen: true } });
  try {
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(preview)}`);
    await win.webContents.executeJavaScript('document.fonts.ready.then(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))');
    const pixelOnly = await win.webContents.executeJavaScript(String.raw`(()=>{
      const marks=[...document.querySelectorAll('.owl-row [data-preview-logo="pixel"]')];
      return marks.length===2&&marks.every(mark=>{
        const b=mark.getBBox(),m=mark.transform.baseVal.consolidate().matrix;
        const tl=new DOMPoint(b.x,b.y).matrixTransform(m),br=new DOMPoint(b.x+b.width,b.y+b.height).matrixTransform(m);
        return tl.x>=6&&tl.y>=8&&br.x<=26&&br.y<=22&&mark.getAttribute('shape-rendering')==='crispEdges'&&
          [...mark.querySelectorAll('path')].every(path=>/^(?:M\d+ \d+h\d+v1h-\d+Z)+$/.test(path.getAttribute('d')));
      });
    })()`);
    if (!pixelOnly) throw new Error('The owl mockup must keep its pixel-art logo inside the display.');
    const image = (await win.webContents.capturePage()).resize({ width, height, quality: 'best' });
    if (image.isEmpty()) throw new Error('Could not render the logo preview.');
    const png = path.join(output, `${stem}-preview.png`);
    writeFileSync(png, image.toPNG());
    console.log(`Preview: ${png}\nReview page: ${page}`);
  } finally { win.webContents.stopPainting(); win.destroy(); }
  await Promise.race([
    rm(profile, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 }).catch(() => {}),
    new Promise(resolve => setTimeout(resolve, 500)),
  ]);
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
