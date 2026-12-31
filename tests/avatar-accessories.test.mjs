import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HAT_STYLES, GLASSES_STYLES, OUTFIT_STYLES, DEFAULT_ACCESSORIES, accessoriesKey, normalizeAccessories, parseAccessories } from '../dist/shared/avatars/avatar-accessories.js';
import { avatarKey } from '../dist/shared/avatars/avatar.js';
import { PIXEL_GRID, pixelAnimal, pixelPaths } from '../dist/renderer/avatars/pixel-avatar.js';
import { pixelDocfoo } from '../dist/renderer/avatars/pixel-docfoo.js';
import { glassesLayer, hatLayer } from '../dist/renderer/avatars/pixel-accessories.js';
import { Store, closeStores, profileText, readProfileDatabase, writeProfile } from './profile-fixture.mjs';
import { Collaboration } from '../dist/main/agents/collaboration.js';

const gear = { hat: 'wizard', glasses: 'black-goggles', outfit: 'lab-coat' };
const selection = { modelKey: 'fixture/model', thinking: 'off' };
async function fixture(work) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-accessories-'));
  try { await work(root); } finally { await closeStores(root); rmSync(root, { recursive: true, force: true }); }
}

test('accessory migration defaults safely while IPC rejects incomplete, unknown, extra and wrongly typed selections', () => {
  assert.deepEqual(normalizeAccessories(undefined), DEFAULT_ACCESSORIES);
  assert.deepEqual(normalizeAccessories({ hat: 'cap', glasses: 'opaque-shades', outfit: 1 }), { hat: 'cap', glasses: 'none', outfit: 'none' });
  assert.deepEqual(normalizeAccessories({hat:'beanie',glasses:'square',outfit:'hoodie'}),DEFAULT_ACCESSORIES);
  assert.deepEqual(parseAccessories(gear), gear);
  assert.deepEqual(HAT_STYLES,['none','cap','wizard']);assert.deepEqual(GLASSES_STYLES,['none','round','black-goggles']);assert.deepEqual(OUTFIT_STYLES,['none','lab-coat']);
  assert.equal(parseAccessories({...gear,outfit:'detective-coat'}),null);
  assert.deepEqual(normalizeAccessories({...gear,outfit:'detective-coat'}),{...gear,outfit:'none'});
  for (const invalid of [undefined, null, [], {}, 'hat', { hat: 'cap' }, { ...gear, hat: 'remote-image' }, { ...gear, glasses: 'shades' }, { ...gear, outfit: null }, { ...gear, url: 'https://example.com' }]) assert.equal(parseAccessories(invalid), null);
  assert.equal(accessoriesKey(undefined), accessoriesKey(DEFAULT_ACCESSORIES));
  const bot = { id: 'one', name: 'One', color: '#59c3b0', avatarVariant: 2 };
  assert.equal(avatarKey(bot), avatarKey({ ...bot, accessories: DEFAULT_ACCESSORIES }));
  assert.notEqual(avatarKey(bot), avatarKey({ ...bot, accessories: gear }));
});

test('None preserves the approved bare-animal geometry and motion exactly', () => {
  const art = Array.from({ length: 144 }, (_, i) => {
    const value = pixelAnimal(i, '#59c3b0', DEFAULT_ACCESSORIES);
    assert.deepEqual(value, pixelAnimal(i, '#59c3b0'));
    return { layers: value.layers, motion: value.motion, delay: value.delay, period: value.period };
  });
  assert.equal(createHash('sha256').update(JSON.stringify(art)).digest('hex'), '773be5747237fc494f3ed02c671abe5444d301199157d75d0aab57be0fd9104e');
});

test('every combination fits each species; round glasses preserve eyes and black goggles cover them completely', () => {
  for (let species = 0; species < 12; species++) {
    const bare = pixelAnimal(species, '#59c3b0');
    for (const hat of HAT_STYLES) for (const glasses of GLASSES_STYLES) for (const outfit of OUTFIT_STYLES) {
      const value = pixelAnimal(species, '#59c3b0', { hat, glasses, outfit });
      assert.deepEqual(value.layers.filter(layer=>layer.name.startsWith('eye-')), bare.layers.slice(-2));
      assert.equal(value.motion, bare.motion); assert.equal(value.period, bare.period);
      const equipped = value.layers.filter(layer => layer.name.startsWith('accessory-'));
      assert.equal(equipped.length, [hat, glasses, outfit].filter(style => style !== 'none').length);
      const owners = Array(PIXEL_GRID ** 2).fill('');
      for (const layer of value.layers) {
        assert.equal(layer.pixels.length, PIXEL_GRID ** 2);
        layer.pixels.forEach((tone, index) => { if (tone) { assert.ok(value.palette[tone]); owners[index] = layer.name; } });
        for (const part of pixelPaths(layer)) assert.match(part.d, /^(?:M\d+ \d+h\d+v1h-\d+Z)+$/);
      }
      for (const layer of equipped) assert.ok(owners.filter(owner => owner === layer.name).length >= 3, `${value.species} hides ${layer.name}`);
      for(const eye of bare.layers.slice(-2))eye.pixels.forEach((tone,index)=>{if(tone)assert.equal(owners[index],glasses==='black-goggles'?'accessory-glasses':eye.name);});
      for(const layer of value.layers.filter(layer=>layer.name.startsWith('accessory-')))for(const tone of layer.pixels.filter(Boolean))assert.ok(['brown','white','black','brown-light','brown-shade','lens','lens-shade','reflection'].includes(tone));
      assert.ok(value.layers.reduce((count, layer) => count + pixelPaths(layer).length, 0) < 90);
    }
    const original = pixelAnimal(species, '#000000', gear), recolored = pixelAnimal(species, '#ffffff', gear);
    assert.deepEqual(original.layers, recolored.layers);
    assert.equal(original.palette.eye, '#171923'); assert.equal(recolored.palette.cream, '#fff1d8');
    for(const tone of ['brown','white','black','brown-light','brown-shade','lens','lens-shade','reflection'])assert.equal(original.palette[tone],recolored.palette[tone]);
    assert.equal(original.palette.brown,'#4b3026');assert.equal(original.palette.white,'#ffffff');assert.equal(original.palette.black,'#000000');
  }
});

test('black goggles have two round lenses separated above and below a single thin bridge',()=>{
  for(const eyeY of [6,8,9]){
    const layer=glassesLayer(eyeY,'black-goggles'),at=(x,y)=>layer.pixels[y*PIXEL_GRID+x];
    for(let row=0;row<5;row++){
      const y=eyeY-1+row,expected=[3,5,5,5,3][row];
      for(const start of [6,13])assert.equal(Array.from({length:5},(_,i)=>at(start+i,y)).filter(Boolean).length,expected);
      for(const x of [11,12])assert.equal(at(x,y),y===eyeY+1?'black':undefined);
    }
    for (const x of [6,13]) {
      assert.equal(at(x+1,eyeY),'reflection'); assert.equal(at(x+2,eyeY+1),'lens'); assert.equal(at(x+2,eyeY+2),'lens-shade');
      assert.equal(at(x,eyeY+1),'black'); assert.equal(at(x+4,eyeY+1),'black');
    }
    assert.equal(layer.pixels.filter(tone=>tone==='reflection').length,2);
  }
});

test('wizard hats have a bent tip, wide brim and fixed brown shading without covering eyes', () => {
  for (const eyeY of [6,8,9]) {
    const layer = hatLayer(eyeY,'wizard'), at = (x,y) => layer.pixels[y*PIXEL_GRID+x], brim = eyeY-2;
    assert.equal(at(14,0),'brown'); assert.equal(at(17,1),'brown'); assert.equal(at(12,0),'black');
    assert.ok(['brown','brown-light'].includes(at(4,brim))); assert.equal(at(19,brim),'brown');
    assert.ok(layer.pixels.includes('brown-light')); assert.ok(layer.pixels.includes('brown-shade'));
    for (let y=eyeY;y<PIXEL_GRID;y++) assert.ok(layer.pixels.slice(y*PIXEL_GRID,(y+1)*PIXEL_GRID).every(tone=>!tone));
  }
});

test('accessories persist on profiles, deleted-bot mention identities and restarts without aliasing the draft', () => fixture(async root => {
  const store = new Store(root), draft = { ...gear }, bot = await store.addBot('Dressed pal', '#59c3b0', '', selection, 2, draft);
  draft.hat = 'none'; assert.deepEqual(bot.accessories, gear);
  assert.deepEqual(store.data.botIdentities[bot.id].accessories, gear);
  assert.deepEqual(readProfileDatabase(store.file).bots.find(item=>item.id===bot.id).accessories, gear);
  bot.accessories.hat = 'cap'; assert.equal(store.data.botIdentities[bot.id].accessories.hat, 'wizard');
  store.data.bots = store.data.bots.filter(item => item.id !== bot.id); await store.save();
  assert.deepEqual(new Store(root).data.botIdentities[bot.id].accessories, gear);
  const before = profileText(store.file), count = store.data.bots.length;
  for (const value of [null, {}, { ...gear, hat: 'upload' }]) assert.throws(() => store.addBot('Bad', '#59c3b0', '', selection, 2, value), /Invalid avatar accessories/);
  assert.equal(profileText(store.file), before); assert.equal(store.data.bots.length, count);
}));

test('older and malformed saves default to None without changing animal seeds, colors or appearance preferences', () => fixture(root => {
  const store = new Store(root), data = readProfileDatabase(store.file), bot = data.bots[0];
  bot.avatarVariant = 123456; bot.color = '#eb81a9'; bot.accessories = { hat: 'cap', glasses: 'unknown' }; data.appearance.animations = false;
  writeProfile(store.file, data);
  const reopened = new Store(root), saved = reopened.bot(bot.id);
  assert.deepEqual(saved.accessories, { hat: 'cap', glasses: 'none', outfit: 'none' });
  assert.equal(saved.avatarVariant, 123456); assert.equal(saved.color, '#eb81a9'); assert.equal(reopened.data.appearance.animations, false);
  assert.deepEqual(reopened.data.bots.find(item => item.id === 'builtin-docfoo').accessories, DEFAULT_ACCESSORIES);
}));

test('teammate exchange snapshots retain independently selected accessories', () => fixture(async root => {
  const store = new Store(root), from = store.data.bots[0], to = await store.addBot('Specialist', '#59c3b0', '', selection, 2, gear);
  const collaboration = new Collaboration(store, async () => 'Done', () => {}, () => {}), task = collaboration.task(from.id);
  collaboration.begin(task);
  try {
    const { exchange } = await collaboration.request(from.id, to.id, 'Check this', new AbortController().signal);
    assert.deepEqual(exchange.to.accessories, gear);
    to.accessories.hat = 'none'; assert.equal(exchange.to.accessories.hat, 'wizard');
  } finally { collaboration.finish(task); }
}));

test('DocFoo production logo exactly matches the approved monochrome pixel Genie asset', () => {
  const mark = pixelDocfoo().layers.find(layer => layer.name === 'screen-logo');
  const svg = readFileSync(new URL('../src/renderer/assets/docfoo/docfoo-laughing-fold-genie-pixel.svg', import.meta.url), 'utf8');
  const d = svg.match(/\bd="([^"]+)"/)[1], expected = Array(32 ** 2).fill(undefined);
  for (const [, x, y, width] of d.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+Z/g)) {
    for (let col = Number(x); col < Number(x) + Number(width); col++) expected[(Number(y) + 5) * 32 + col + 6] = 'logo';
  }
  assert.deepEqual(mark.pixels, expected, 'no visual drift between the approved asset and live avatars');
});

test('DocFoo keeps its cyan pixel owl and motion while adopting the complete Genie mark', () => {
  const value = pixelDocfoo(); assert.equal(value.species, 'owl'); assert.equal(value.grid, 32);
  assert.equal(value.palette.body, '#76d9e8'); assert.equal(value.palette.logo, '#ffffff');
  assert.equal(value.layers.filter(layer => layer.name.startsWith('eye-')).length, 0);
  assert.equal(value.layers.filter(layer => layer.name.startsWith('accessory-')).length, 0);
  assert.deepEqual(value.layers.map(layer => layer.name), ['ears', 'body', 'wings', 'feet', 'head', 'screen', 'screen-logo']);
  const mark = value.layers.find(layer => layer.name === 'screen-logo');
  assert.ok(mark.pixels.filter(tone => tone === 'logo').length > 50);
  assert.ok(mark.pixels.filter(Boolean).every(tone => tone === 'logo'), 'one color for the face, hook and wisps');
  const at = (x, y) => mark.pixels[(y + 5) * 32 + x + 6];
  for (const [x, y] of [[14, 0], [3, 9], [18, 14], [11, 19]]) assert.equal(at(x, y), 'logo', 'hook, side wisps and bottom curl are present');
  for (const [x, y] of [[7, 6], [12, 6], [9, 9], [10, 18], [11, 18]]) assert.equal(at(x, y), undefined, 'facial cutouts and the curl remain hollow');
  const accessoryTones = new Set(['brown-light','brown-shade','lens','lens-shade','reflection']);
  const body = { ...value, palette: Object.fromEntries(Object.entries(value.palette).filter(([tone]) => !accessoryTones.has(tone))), layers: value.layers.filter(layer => layer.name !== 'screen-logo') };
  assert.equal(createHash('sha256').update(JSON.stringify(body)).digest('hex'), '1bb85eff874369f9fe6ff887c20be13f87013208d81ebffeb46384d567ec4f68', 'owl anatomy, colors and motion are unchanged');
  assert.ok(value.layers.some(layer => layer.name === 'screen' && layer.pixels.includes('screen')));
  for (const layer of value.layers) { assert.equal(layer.size, 32); for (const part of pixelPaths(layer)) assert.match(part.d, /^(?:M\d+ \d+h\d+v1h-\d+Z)+$/); }
  assert.deepEqual(pixelDocfoo(), value);
});
