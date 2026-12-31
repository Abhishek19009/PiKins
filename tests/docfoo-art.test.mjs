import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const asset = file => readFileSync(new URL(`../src/renderer/assets/docfoo/${file}`, import.meta.url), 'utf8');

test('DocFoo heading scenes are local, CSP-safe SVGs with the original mask and props', () => {
  for (const [file, scene, prop, count] of [
    ['docfoo-animated.svg', 'knowledge', 'chip', 4],
    ['scan-animated-face.svg', 'scan', 'doc', 3],
  ]) {
    const svg = asset(file);
    assert.match(svg, new RegExp(`^<svg[^>]*class="docfoo-${scene}-scene"`));
    assert.match(svg, /viewBox="64 -180 384 660"/);
    assert.match(svg, /M120 120 L392 120/);
    assert.match(svg, /class="smile"/);
    assert.equal([...svg.matchAll(new RegExp(`class="${prop}(?: |")`, 'g'))].length, count);
    assert.doesNotMatch(svg, /<\s*(?:script|style|foreignObject|iframe|image|use|a)\b|\bon[a-z]+\s*=|\b(?:href|src|style)\s*=/i);
    const ids = new Set([...svg.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]));
    for (const [, url] of svg.matchAll(/url\(([^)]+)\)/g)) {
      assert.match(url, /^#[\w-]+$/);
      assert.ok(ids.has(url.slice(1)), `unresolved paint or clip: ${url}`);
    }
    assert.equal(readFileSync(new URL(`../dist/renderer/assets/docfoo/${file}`, import.meta.url), 'utf8'), svg);
  }
  assert.match(asset('scan-animated-face.svg'), /<clipPath id="headClip">/);
  assert.match(asset('scan-animated-face.svg'), /<linearGradient id="beamGrad"/);
});

test('Laughing Fold product marks and original concepts are accessible, transparent and CSP-safe', () => {
  for (const [file, viewBox, paths] of [
    ['docfoo-laughing-fold.svg', '0 0 512 512', 1],
    ['docfoo-laughing-fold-genie.svg', '0 0 512 512', 2],
    ['docfoo-laughing-fold-genie-pixel.svg', '0 0 20 20', 1],
    ['docfoo-laughing-fold-pixel.svg', '0 0 16 16', 1],
  ]) {
    const svg = asset(file);
    assert.match(svg, new RegExp(`viewBox="${viewBox}"`));
    assert.match(svg, /role="img" aria-labelledby="[\w-]+ [\w-]+"/);
    assert.match(svg, /<title id="[\w-]+">DocFoo: Laughing Fold/);
    assert.match(svg, /<desc id="[\w-]+">/);
    assert.equal([...svg.matchAll(/<path\b/g)].length, paths);
    assert.match(svg, /fill="currentColor"/);
    assert.doesNotMatch(svg, /<\s*(?:script|style|foreignObject|iframe|image|use|a|rect|circle)\b|\bon[a-z]+\s*=|\b(?:href|src|style|stroke)\s*=|url\(/i);
    const ids = new Set([...svg.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]));
    for (const id of svg.match(/aria-labelledby="([^"]+)"/)[1].split(' ')) assert.ok(ids.has(id));
    assert.equal(readFileSync(new URL(`../dist/renderer/assets/docfoo/${file}`, import.meta.url), 'utf8'), svg);
  }
  const mark = asset('docfoo-laughing-fold.svg');
  assert.match(mark, /fill-rule="evenodd"/);
  assert.equal([...mark.matchAll(/\bM\d+ \d+/g)].length, 4, 'one silhouette and three transparent facial cutouts');
  const pixel = asset('docfoo-laughing-fold-pixel.svg');
  assert.match(pixel, /shape-rendering="crispEdges"/);
  assert.match(pixel.match(/\bd="([^"]+)"/)[1], /^(?:M\d+ \d+h\d+v1h-\d+Z)+$/);
});

test('the Genie revision preserves the original mask and hook and uses native curved wisps', () => {
  const paths = file => [...asset(file).matchAll(/<path\b[^>]*\bd="([^"]+)"/g)].map(match => match[1].replace(/\s+/g, ' ').trim());
  const original = paths('docfoo-laughing-fold.svg'), genie = paths('docfoo-laughing-fold-genie.svg');
  assert.equal(genie[1], original[0], 'the entire mask, including the eyes, grin and upper-right hook, remains unchanged');
  assert.equal([...genie[0].matchAll(/\bM\d+ \d+/g)].length, 2, 'one wisp emerges on either side of the mask');
  assert.match(genie[0], /\bC\d+/);
  assert.doesNotMatch(genie[0], /[hHvV]/, 'the wisp is not drawn from pixel rectangles');
  const svg = asset('docfoo-laughing-fold-genie.svg');
  assert.equal([...svg.matchAll(/fill="currentColor"/g)].length, 2, 'the mask and wisp always share the same color');
  assert.doesNotMatch(svg, /fill="(?:#[a-f\d]+|var\()/i, 'there is no separate accent color');
  assert.match(svg, /shape-rendering="geometricPrecision"/);
});

test('the pixel Genie keeps the original mask and includes stepped wisps and a curled tail', () => {
  const cells = file => {
    const svg = asset(file), d = svg.match(/\bd="([^"]+)"/)[1];
    assert.match(svg, /shape-rendering="crispEdges"/);
    assert.match(d, /^(?:M\d+ \d+h\d+v1h-\d+Z)+$/);
    return new Set([...d.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+Z/g)].flatMap(([, x, y, width]) =>
      Array.from({ length: Number(width) }, (_, i) => `${Number(x) + i},${y}`)));
  };
  const original = cells('docfoo-laughing-fold-pixel.svg'), genie = cells('docfoo-laughing-fold-genie-pixel.svg');
  for (const cell of original) {
    const [x, y] = cell.split(',').map(Number);
    assert.ok(genie.has(`${x + 2},${y}`), `original mask pixel retained at ${x},${y}`);
  }
  for (const cell of genie) {
    const [x, y] = cell.split(',').map(Number);
    assert.ok(x >= 0 && x < 20 && y >= 0 && y < 20, `pixel fits the 20px grid: ${cell}`);
  }
  for (const [y, holes] of [[6, [5, 10]], [7, [4, 5, 6, 9, 10, 11]], [9, [5, 6, 7, 8, 9, 10]], [10, [6, 7, 8, 9]]]) {
    for (const x of holes) assert.ok(!genie.has(`${x + 2},${y}`), 'the wisps do not fill the facial cutouts');
  }
  for (const cell of ['3,9', '2,10', '18,14', '16,15', '13,16', '10,17', '9,18', '12,18', '11,19']) {
    assert.ok(genie.has(cell), `stepped wisp and curl are present at ${cell}`);
  }
  for (const cell of ['10,18', '11,18']) assert.ok(!genie.has(cell), 'the curl retains its hollow center');
});

test('heading animation styles cannot override other avatars and remain legible without motion', () => {
  const css = asset('animations.css');
  for (const [, name] of css.matchAll(/@keyframes\s+([\w-]+)/g)) assert.ok(name.startsWith('docfoo-'), name);
  assert.doesNotMatch(css, /(?:^|\n)(?:svg|\.(?:eye|smile|face|doc|chip|link|lid|beam|glint))\s*\{/);
  assert.match(css, /:root\[data-animations=off\] \.docfoo-heading-art \*\{animation:none!important\}/);
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)/);
  assert.match(css, /stroke-dasharray:1;stroke-dashoffset:0/);
  for (const prop of ['pulse', 'spark', 'beam', 'glint']) assert.match(css, new RegExp(`\\.${prop}\\{[^}]*opacity:0`));
  assert.equal(readFileSync(new URL('../dist/renderer/assets/docfoo/animations.css', import.meta.url), 'utf8'), css);
});
