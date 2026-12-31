import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';

const css = readFileSync(new URL('../src/renderer/styles/sketch.css', import.meta.url), 'utf8');
const local = name => new URL(`../src/renderer/assets/${name}`, import.meta.url);
const bundled = name => new URL(`../dist/renderer/assets/${name}`, import.meta.url);

test('sketch typography is locally bundled upright Patrick Hand, with license and unmodified font bytes', () => {
  const font = readFileSync(local('fonts/patrick-hand/PatrickHand-Regular.ttf'));
  assert.equal(font.readUInt32BE(0), 0x00010000);
  assert.equal(createHash('sha256').update(font).digest('hex'), '0f173b3e6cb6d1af25babf7f0057c5ac4ee11f9992b0469bb817e967ef4ad0fc');
  assert.deepEqual(readFileSync(bundled('fonts/patrick-hand/PatrickHand-Regular.ttf')), font);
  const license = readFileSync(bundled('fonts/patrick-hand/OFL.txt'), 'utf8');
  assert.match(license, /Copyright \(c\) 2010-2012 Patrick Wagesreiter/); assert.match(license, /SIL OPEN FONT LICENSE Version 1\.1/);
  assert.match(css, /font-family:PatrickHand;[^}]*font-style:normal/);
  assert.match(css, /font-family:PatrickHand,Inter,'Segoe UI',sans-serif/);
  assert.match(css, /font-variant-ligatures:none/);
  assert.doesNotMatch(css, /Excalifont|url\(['"]?https?:/i);
  assert.equal(existsSync(bundled('fonts/excalifont')), false, 'Incremental builds must retire the previous font');
});

test('light/dark pen outlines share real curved geometry and use existing muted shades', () => {
  const outlines = ['light','dark'].map(theme => readFileSync(local(`sketch/outline-${theme}.svg`), 'utf8'));
  const curves = outlines.map(svg => svg.match(/<path d="([^"]+)"/)[1]);
  assert.equal(curves[0], curves[1]); assert.ok((curves[0].match(/C|S/g) ?? []).length >= 8);
  assert.match(outlines[0], /stroke="#4c584f"/); assert.match(outlines[1], /stroke="#9b9b9b"/);
  for (const [index, svg] of outlines.entries()) {
    assert.match(svg, /width="100" height="100" viewBox="0 0 100 100"/);
    assert.match(svg, /fill="none"/); assert.match(svg, /stroke-width="1\.1"/);
    assert.doesNotMatch(svg, /<(?:script|filter|animate|image|foreignObject)\b|href=|#fff/i);
    assert.equal(readFileSync(bundled(`sketch/outline-${index === 0 ? 'light' : 'dark'}.svg`), 'utf8'), svg);
  }
});

test('wiggles are border-only decoration, not content distortion or additional DOM', () => {
  assert.match(css, /:where\(\.app,/);
  assert.match(css, /border-image-source:none;border-color:transparent/);
  assert.match(css, /border-image-slice:20/); assert.match(css, /border-image-width:var\(--sketch-edge\)/);
  assert.match(css, /-webkit-mask-box-image-slice:20/); assert.match(css, /-webkit-mask-box-image-width:var\(--sketch-edge\)/);
  assert.match(css, /pointer-events:none/);
  assert.doesNotMatch(css, /(?:^|[;{}\s])(?:filter|transform|animation)\s*:/);
  assert.match(css, /\.collaboration-thread/); assert.doesNotMatch(css, /\.collaboration-card/);
  assert.match(css, /:focus-visible\{outline:2px solid var\(--link\)/);
  assert.match(css, /\.markdown code,\.markdown pre[^}]+monospace/);
});

test('user messages have a soft orange/warm-brown surface with readable original ink', () => {
  const luminance = hex => { const v=hex.match(/\w{2}/g).map(n=>parseInt(n,16)/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4);return v[0]*.2126+v[1]*.7152+v[2]*.0722; };
  for(const [theme,ink] of [['light','303833'],['dark','c9c9c9']]){
    const fill=css.match(new RegExp(`data-theme=excalidraw-${theme}\\]\\{[^}]*--sketch-user-fill:#([a-f0-9]{6})`))[1];
    const channels=fill.match(/\w{2}/g).map(n=>parseInt(n,16));assert.ok(channels[0]>channels[1]&&channels[1]>channels[2],'Warm orange must replace the greenish-grey tint');
    const a=luminance(fill),b=luminance(ink);assert.ok((Math.max(a,b)+.05)/(Math.min(a,b)+.05)>=4.5);
    assert.ok(a<.8,'Do not introduce a bright-white surface');
    if(theme==='light'){assert.ok(a<=.65,'Peach must stay dimmer than the original Light canvas');assert.ok(channels[0]-channels[2]<=35,'Keep the peach muted, not a saturated orange');}
  }
  assert.match(css, /\.message\.user \.bubble\{--sketch-ink:var\(--attention\);background:var\(--sketch-user-fill\)/);
});

test('static local whisker rays decorate assistant replies only, without any leaves', () => {
  const rays=readFileSync(local('sketch/whiskers.svg'),'utf8');
  assert.equal((rays.match(/<path d="([^"]+)"/)[1].match(/M/g)??[]).length,3);
  assert.doesNotMatch(rays,/<(?:script|filter|animate|image|foreignObject)\b|href=|#fff/i);
  assert.equal(readFileSync(bundled('sketch/whiskers.svg'),'utf8'),rays);
  assert.match(css,/\.transcript \.message\.assistant>\.bubble::before\{[^}]*content:''[^}]*pointer-events:none[^}]*user-select:none[^}]*left:-26px[^}]*whiskers\.svg/);
  assert.match(css,/\.transcript\{padding-left:max\(32px/);
  assert.doesNotMatch(css,/(?:\.message\.user|\.send|\.stop|\.composer|\.collaboration-thread|\.subagent-summary)[^{}]*::before|sketch-leaf|leaf-.*\.svg/);
  for(const theme of ['light','dark']){assert.equal(existsSync(local(`sketch/leaf-${theme}.svg`)),false);assert.equal(existsSync(bundled(`sketch/leaf-${theme}.svg`)),false);}
});

test('sketch drawing and typography selectors do not leak into ordinary themes', () => {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [...withoutComments.matchAll(/([^{}]+)\{/g)].map(match => match[1].trim()).filter(selector => !selector.startsWith('@'));
  assert.ok(selectors.length > 20);
  assert.ok(selectors.every(selector => selector.startsWith(':root[data-theme')));
  assert.equal(/\.bot-row[^{}]+::after/.test(withoutComments), false, 'Sidebar selection marks keep their existing pseudo-element');
});
