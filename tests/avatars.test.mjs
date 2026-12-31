import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ANIMAL_SPECIES, avatarKey, avatarVariant, avatarVariantForSpecies, isAvatarVariant, nextAvatarVariant, refreshAvatarVariant } from '../dist/shared/avatars/avatar.js';
import { PIXEL_GRID, pixelAnimal, pixelPaths } from '../dist/renderer/avatars/pixel-avatar.js';
import { mascot } from '../dist/renderer/avatars/mascot.js';
import { Store, closeStores, profileText, readProfileDatabase, writeProfile } from './profile-fixture.mjs';

const preview = { id: 'draft-id', name: 'Pixel pal', color: '#59c3b0', avatarVariant: 123456 };
const selection = { modelKey: 'fixture/model', thinking: 'off' };
async function fixture(work) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-avatars-'));
  try { await work(root); } finally { await closeStores(root); rmSync(root, { recursive: true, force: true }); }
}

class Element {
  constructor(tag) {
    this.tagName = tag; this.attributes = {}; this.children = []; this.dataset = {}; this.className = '';
    this.style = { properties: {}, setProperty: (key, value) => { this.style.properties[key] = value; } };
    this.classList = { add: (...classes) => { this.className += ' ' + classes.join(' '); } };
  }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  append(...children) { this.children.push(...children); }
}
function withDocument(work) {
  const previous = globalThis.document;
  globalThis.document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag) };
  try { work(); } finally { if (previous === undefined) delete globalThis.document; else globalThis.document = previous; }
}
const allNodes = node => [node, ...node.children.flatMap(allNodes)];

test('refresh always changes the animal, stays locally seeded and handles old safe-integer variants', () => {
  for (const value of [0, 1, 2 ** 32, Number.MAX_SAFE_INTEGER]) assert.equal(isAvatarVariant(value), true);
  for (const value of [-1, .5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '2', null, undefined, {}, []]) assert.equal(isAvatarVariant(value), false);
  for (const before of [...Array.from({ length: 100 }, (_, i) => i), Number.MAX_SAFE_INTEGER]) {
    for (const entropy of [0, 1, 12, 123456789, 0xffffffff]) {
      const after = refreshAvatarVariant(before, entropy);
      assert.ok(isAvatarVariant(after)); assert.notEqual(after, before);
      assert.notEqual(after % ANIMAL_SPECIES.length, before % ANIMAL_SPECIES.length);
      assert.equal(after, refreshAvatarVariant(before, entropy));
    }
  }
  assert.equal(nextAvatarVariant([undefined, 0, 7]), 8);
  assert.ok(isAvatarVariant(nextAvatarVariant([Number.MAX_SAFE_INTEGER])));
  assert.equal(avatarVariant({ ...preview, avatarVariant: undefined }), avatarVariant({ ...preview, avatarVariant: undefined }));
  assert.notEqual(avatarKey(preview), avatarKey({ ...preview, avatarVariant: preview.avatarVariant + 1 }));
});

test('Persona selects each animal deterministically while preserving the seed group and safe-integer legacy variants', () => {
  for (const previous of [0, 2, 123456, 2 ** 32, Number.MAX_SAFE_INTEGER]) {
    assert.equal(avatarVariantForSpecies(previous, ANIMAL_SPECIES[previous % 12]), previous);
    for (const [index, species] of ANIMAL_SPECIES.entries()) {
      const selected = avatarVariantForSpecies(previous, species);
      assert.ok(isAvatarVariant(selected)); assert.equal(selected % 12, index);
      assert.equal(avatarVariantForSpecies(selected, species), selected);
      if (previous < Number.MAX_SAFE_INTEGER - 12) assert.equal(Math.floor(selected / 12), Math.floor(previous / 12));
      assert.equal(pixelAnimal(selected, preview.color).species, species);
    }
  }
  for (const previous of [-1, .5, NaN, Infinity, '2', null, undefined]) assert.throws(() => avatarVariantForSpecies(previous, 'cat'), /Invalid avatar persona/);
  for (const species of ['unknown', '', null, undefined]) assert.throws(() => avatarVariantForSpecies(2, species), /Invalid avatar persona/);
});

test('all twelve species have two unobscured, high-contrast eyes even with black or white tints', () => {
  assert.equal(ANIMAL_SPECIES.length, 12);
  for (let variant = 0; variant < 240; variant++) for (const color of ['#000000', '#ffffff', '#eb81a9']) {
    const art = pixelAnimal(variant, color);
    assert.equal(art.species, ANIMAL_SPECIES[variant % 12]);
    const eyes = art.layers.filter(layer => layer.name.startsWith('eye-'));
    assert.deepEqual(eyes.map(layer => layer.name), ['eye-0', 'eye-1']);
    assert.deepEqual(art.layers.slice(-2), eyes);
    for (const eye of eyes) {
      assert.equal(eye.pixels.length, PIXEL_GRID ** 2);
      assert.ok(eye.pixels.filter(tone => tone === 'eye').length >= 5);
      assert.ok(eye.pixels.filter(tone => tone === 'cream').length >= 6);
    }
    assert.equal(art.palette.eye, '#171923'); assert.equal(art.palette.cream, '#fff1d8');
    assert.equal(art.palette.body, color);
    assert.ok(art.layers.some(layer => layer.pixels.includes('body')));
  }
});

test('procedural anatomy varies within each species; recoloring changes only its palette', () => {
  for (let species = 0; species < ANIMAL_SPECIES.length; species++) {
    const forms = new Set(Array.from({ length: 40 }, (_, i) => JSON.stringify(pixelAnimal(species + i * 12, '#59c3b0').layers)));
    assert.ok(forms.size >= 4, `${ANIMAL_SPECIES[species]} only has ${forms.size} forms`);
  }
  const original = pixelAnimal(preview.avatarVariant, preview.color), recolored = pixelAnimal(preview.avatarVariant, '#eb81a9');
  assert.deepEqual(pixelAnimal(preview.avatarVariant, preview.color), original);
  assert.deepEqual(recolored.layers, original.layers);
  assert.equal(recolored.species, original.species); assert.equal(recolored.motion, original.motion);
  assert.equal(recolored.delay, original.delay); assert.equal(recolored.period, original.period);
  assert.notDeepEqual(recolored.palette, original.palette);
  for (const layer of original.layers) for (const part of pixelPaths(layer)) {
    assert.match(part.d, /^(?:M\d+ \d+h\d+v1h-\d+Z)+$/);
  }
});

test('real SVGs are accessible, batched, animated and identical in creation previews and saved identities', () => withDocument(() => {
  const draft = mascot(preview, 'large'), saved = mascot({ ...preview, id: 'saved-id', name: 'Renamed' });
  assert.equal(JSON.stringify(draft.children), JSON.stringify(saved.children));
  assert.equal(draft.attributes.role, 'img'); assert.match(draft.attributes['aria-label'], /pixel .* avatar/);
  assert.match(draft.className, /pixel-mascot motion-(?:bob|hop|peek)/);
  assert.equal(draft.dataset.avatarKey, avatarKey(preview)); assert.equal(draft.dataset.color, preview.color);
  assert.equal(draft.children[0].attributes['shape-rendering'], 'crispEdges');
  const nodes = allNodes(draft), eyes = nodes.filter(node => /^mascot-eye eye-/.test(node.attributes.class ?? ''));
  assert.equal(eyes.length, 2); assert.ok(eyes.every(eye => eye.children.length === 2));
  assert.ok(nodes.filter(node => node.tagName === 'path').length < 70);
  assert.ok(nodes.every(node => !['image', 'script', 'foreignObject', 'use'].includes(node.tagName)));
  const docfoo = mascot({ ...preview, id: 'builtin-docfoo' });
  assert.match(docfoo.className, /docfoo-avatar/); assert.match(docfoo.className, /pixel-mascot/);
  assert.equal(docfoo.dataset.species, 'owl');
  assert.equal(docfoo.children[0].attributes.viewBox, '0 0 34 34');
  assert.equal(allNodes(docfoo).filter(node => /^mascot-eye eye-/.test(node.attributes.class ?? '')).length, 0);
  assert.equal(docfoo.attributes['aria-label'], 'DocFoo · pixel owl with a genie logo screen face');
  const genie = allNodes(docfoo).find(node => node.attributes['data-part'] === 'screen-logo');
  assert.equal(genie.attributes['data-logo'], 'genie');
  assert.equal(genie.attributes.transform, 'translate(16 15) scale(0.65) translate(-16 -15)');
  assert.equal(genie.children.length, 1);
  assert.equal(genie.children[0].attributes['data-tone'], 'logo');
  assert.equal(genie.children[0].attributes.fill, '#ffffff');
  assert.match(genie.children[0].attributes.d, /^(?:M\d+ \d+h\d+v1h-\d+Z)+$/);
  assert.ok(genie.children[0].attributes.d.includes('M16 24h3v1h-3Z'), 'the bottom genie curl is rendered');
  assert.ok(!allNodes(docfoo).some(node => node.attributes['data-logo'] === 'globe'));
  assert.ok(!allNodes(docfoo).some(node => node.attributes.class === 'docfoo-mask-expression'));
  const largeDocfoo = mascot({ ...preview, id: 'builtin-docfoo', color: '#000000', avatarVariant: 99 }, 'large');
  assert.equal(JSON.stringify(docfoo.children), JSON.stringify(largeDocfoo.children));
  assert.ok(allNodes(docfoo).every(node => !['image', 'script', 'foreignObject', 'use'].includes(node.tagName)));
}));

test('creation commits the exact preview seed and tint to both profiles and mention identities across restarts', () => fixture(async root => {
  const store = new Store(root), chosen = avatarVariantForSpecies(0xfedcba98, 'axolotl');
  const bot = await store.addBot('Pixel pal', '#eb81a9', 'Be helpful', selection, chosen);
  assert.equal(bot.avatarVariant, chosen); assert.equal(store.data.botIdentities[bot.id].avatarVariant, chosen);
  const saved = new Store(root).bot(bot.id);
  assert.equal(saved.avatarVariant, chosen); assert.equal(saved.color, '#eb81a9');
  assert.deepEqual(pixelAnimal(saved.avatarVariant, saved.color), pixelAnimal(chosen, '#eb81a9'));
  const before = profileText(store.file), count = store.data.bots.length;
  for (const value of [-1, .1, NaN, Infinity, '3', null]) assert.throws(() => store.addBot('Bad', '#eb81a9', '', selection, value), /Invalid avatar/);
  assert.equal(store.data.bots.length, count); assert.equal(profileText(store.file), before);
}));

test('older bots are restyled without changing saved colors, seeds or reduced-motion preferences', () => fixture(async root => {
  const store = new Store(root), bot = store.data.bots[0];
  bot.avatarVariant = Number.MAX_SAFE_INTEGER; bot.color = '#123456'; store.data.appearance.animations = false; await store.save();
  const reopened = new Store(root);
  assert.equal(reopened.bot(bot.id).avatarVariant, Number.MAX_SAFE_INTEGER); assert.equal(reopened.bot(bot.id).color, '#123456');
  assert.equal(reopened.data.appearance.animations, false);
  assert.ok(isAvatarVariant((await reopened.addBot('New', '#123456', '', selection)).avatarVariant));
  const old = readProfileDatabase(store.file);
  delete old.bots[0].avatarVariant; delete old.appearance; writeProfile(store.file, old);
  const migrated = new Store(root);
  assert.ok(isAvatarVariant(migrated.bot(bot.id).avatarVariant)); assert.equal(migrated.bot(bot.id).color, '#123456');
  assert.equal(migrated.data.appearance.animations, true);
}));
