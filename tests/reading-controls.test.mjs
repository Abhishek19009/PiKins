import test from 'node:test';
import assert from 'node:assert/strict';
import { fontWheelDelta, panelShortcut, stepFontSlider, installReadingControls } from '../dist/renderer/app/reading-controls.js';

const plain = { ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, defaultPrevented: false };
const key = { ...plain, key: 'c', repeat: false, isComposing: false };

test('Ctrl+wheel uses direction, not magnitude, and ignores ordinary/modified/horizontal input', () => {
  for (const deltaY of [-1, -120, -.25]) assert.equal(fontWheelDelta({ ...plain, ctrlKey: true, deltaY }), 1);
  for (const deltaY of [1, 120, .25]) assert.equal(fontWheelDelta({ ...plain, ctrlKey: true, deltaY }), -1);
  assert.equal(fontWheelDelta({ ...plain, deltaY: -120 }), 0);
  for (const deltaY of [0, NaN, Infinity, -Infinity]) assert.equal(fontWheelDelta({ ...plain, ctrlKey: true, deltaY }), 0);
  for (const modifier of ['altKey', 'metaKey', 'shiftKey', 'defaultPrevented']) assert.equal(fontWheelDelta({ ...plain, ctrlKey: true, deltaY: -120, [modifier]: true }), 0);
});

test('C/S/O/F are case-insensitive but never consume modified, repeated, composing or handled keys', () => {
  for (const letter of ['c', 'C']) assert.equal(panelShortcut({ ...key, key: letter }), 'teammates');
  for (const letter of ['s', 'S']) assert.equal(panelShortcut({ ...key, key: letter }), 'space');
  for (const letter of ['o', 'O']) assert.equal(panelShortcut({ ...key, key: letter }), 'outline');
  for (const letter of ['f', 'F']) assert.equal(panelShortcut({ ...key, key: letter }), 'expand');
  for (const letter of ['a', 'Escape', ' ', 'ArrowDown']) assert.equal(panelShortcut({ ...key, key: letter }), undefined);
  for (const letter of ['c', 's', 'o', 'f']) for (const flag of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey', 'repeat', 'isComposing', 'defaultPrevented']) assert.equal(panelShortcut({ ...key, key: letter, [flag]: true }), undefined);
});

class Slider extends EventTarget {
  value = '16'; disabled = false; inert = false; protected = false; isContentEditable = false; clicks = 0;
  click() { this.clicks++; }
  closest(selector) { return selector === '[inert]' ? this.inert ? this : null : this.protected ? this : null; }
}

test('text sliders preview one-pixel steps, clamp at 14–40 and do not emit redundant input/change events', () => {
  const input = new Slider(); let previews = 0, saves = 0;
  input.addEventListener('input', event => { previews++; assert.equal(event.bubbles, true); });
  input.addEventListener('change', () => saves++);
  stepFontSlider(input, 1); assert.equal(input.value, '17');
  stepFontSlider(input, -1); assert.equal(input.value, '16');
  input.value = '39'; stepFontSlider(input, 1); stepFontSlider(input, 1); assert.equal(input.value, '40');
  input.value = '15'; stepFontSlider(input, -1); stepFontSlider(input, -1); assert.equal(input.value, '14');
  stepFontSlider(input, 0); assert.equal(previews, 4); assert.equal(saves, 0);
});

function fixture() {
  const saved = ['document', 'window', 'HTMLElement'].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  const win = new EventTarget(), chat = new Slider(), source = new Slider(), figures = new Slider(), outline = new Slider(), expand = new Slider(); figures.value = '60';
  const doc = { hidden: false, designMode: 'off', activeElement: null, viewer: false, overlay: false,
    querySelector: selector => selector.includes('docfoo-source-font') ? doc.viewer ? source : null
      : selector.includes('docfoo-outline-toggle') ? doc.viewer ? outline : null
      : selector.includes('docfoo-source-expand') ? doc.viewer ? expand : null
      : selector === '#font-slider' ? chat : doc.overlay ? outline : null,
  };
  let blocked = false; const toggles = [];
  Object.assign(globalThis, { window: win, document: doc, HTMLElement: Slider });
  const dispose = installReadingControls({ blocked: () => blocked, teammates: () => toggles.push('c'), space: () => toggles.push('s') });
  const dispatch = (type, properties) => {
    const event = new Event(type, { cancelable: true });
    for (const [name, value] of Object.entries(properties)) Object.defineProperty(event, name, { value });
    win.dispatchEvent(event); return event;
  };
  return { doc, chat, source, figures, outline, expand, toggles, set blocked(value) { blocked = value; },
    wheel: (properties = {}) => dispatch('wheel', { ctrlKey: true, deltaY: -120, ...properties }),
    key: (properties = {}) => dispatch('keydown', { key: 'c', ...properties }),
    close: () => { dispose(); for (const [name, descriptor] of saved) if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name]; },
  };
}

test('wheel routes to the active reader without touching figures; consumes events even at limits', () => {
  const f = fixture();
  try {
    assert.equal(f.wheel().defaultPrevented, true); assert.equal(f.chat.value, '17');
    f.doc.viewer = true;
    assert.equal(f.wheel().defaultPrevented, true); assert.equal(f.source.value, '17'); assert.equal(f.chat.value, '17'); assert.equal(f.figures.value, '60');
    f.source.value = '40'; assert.equal(f.wheel().defaultPrevented, true); assert.equal(f.source.value, '40');
    assert.equal(f.wheel({ ctrlKey: false }).defaultPrevented, false);
    assert.equal(f.wheel({ deltaY: 0 }).defaultPrevented, false);
    f.doc.hidden = true; assert.equal(f.wheel().defaultPrevented, false);
  } finally { f.close(); }
});

for (const [letter, action] of [['o', 'outline'], ['f', 'expand']]) test(`${letter.toUpperCase()} belongs only to an active source viewer, not the blocked app or annotation/Info layers`, () => {
  const f = fixture(), toggle = f[action];
  try {
    assert.equal(f.key({ key: letter }).defaultPrevented, false); assert.equal(toggle.clicks, 0);
    f.blocked = true; f.doc.viewer = true;
    assert.equal(f.key({ key: letter }).defaultPrevented, true); assert.equal(toggle.clicks, 1);
    f.key({ key: 'c' }); f.key({ key: 's' }); assert.deepEqual(f.toggles, []);
    f.doc.overlay = true; assert.equal(f.key({ key: letter }).defaultPrevented, false); f.doc.overlay = false;
    toggle.disabled = true; assert.equal(f.key({ key: letter }).defaultPrevented, false); toggle.disabled = false;
    toggle.inert = true; assert.equal(f.key({ key: letter }).defaultPrevented, false); toggle.inert = false;
    const editor = new Slider(); editor.isContentEditable = true; f.doc.activeElement = editor;
    assert.equal(f.key({ key: letter }).defaultPrevented, false);
    editor.isContentEditable = false; editor.protected = true; assert.equal(f.key({ key: letter }).defaultPrevented, false);
    f.doc.activeElement = null; assert.equal(f.key({ key: letter, composedPath: () => [editor] }).defaultPrevented, false);
    f.doc.hidden = true; assert.equal(f.key({ key: letter }).defaultPrevented, false);
    assert.equal(toggle.clicks, 1);
  } finally { f.close(); }
});

test('single-letter panel shortcuts respect blocked layers, active editors, widgets and event paths', () => {
  const f = fixture();
  try {
    assert.equal(f.key().defaultPrevented, true); assert.deepEqual(f.toggles, ['c']);
    f.key({ key: 's' }); assert.deepEqual(f.toggles, ['c', 's']);
    f.blocked = true; assert.equal(f.key().defaultPrevented, false); f.blocked = false;
    const editor = new Slider(); editor.isContentEditable = true; f.doc.activeElement = editor;
    assert.equal(f.key().defaultPrevented, false);
    editor.isContentEditable = false; editor.protected = true; assert.equal(f.key().defaultPrevented, false);
    f.doc.activeElement = null; assert.equal(f.key({ composedPath: () => [editor] }).defaultPrevented, false);
    f.doc.designMode = 'on'; assert.equal(f.key().defaultPrevented, false);
    assert.deepEqual(f.toggles, ['c', 's']);
  } finally { f.close(); }
});
