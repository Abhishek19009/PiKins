import test from 'node:test';
import assert from 'node:assert/strict';
import { dismissOnBackdrop } from '../dist/renderer/components/dialogs.js';

function fixture() {
  const backdrop = new EventTarget(), content = new EventTarget();
  let dismissed = 0;
  const dispose = dismissOnBackdrop(backdrop, () => dismissed++);
  const dispatch = (type, properties = {}) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    for (const [key, value] of Object.entries({ target: backdrop, pointerId: 1, isPrimary: true, button: 0, detail: 1, ...properties })) {
      Object.defineProperty(event, key, { value });
    }
    backdrop.dispatchEvent(event);
    assert.equal(event.defaultPrevented, false, 'text selection and native input behavior must remain available');
  };
  return { backdrop, content, dispatch, dispose, get dismissed() { return dismissed; } };
}

const clickOutside = f => {
  f.dispatch('pointerdown'); f.dispatch('pointerup'); f.dispatch('click');
};

test('a primary press and release on the backdrop dismiss exactly once', () => {
  for (const pointerType of ['mouse', 'touch', 'pen']) {
    const f = fixture();
    f.dispatch('pointerdown', { pointerType }); f.dispatch('pointerup', { pointerType }); f.dispatch('click');
    assert.equal(f.dismissed, 1);
    f.dispatch('click'); assert.equal(f.dismissed, 1, 'a stale release cannot dismiss again');
    f.dispose();
  }
});

test('text-selection drag from dialog to backdrop does not dismiss on the retargeted click', () => {
  const f = fixture();
  f.dispatch('pointerdown', { target: f.content }); f.dispatch('pointerup'); f.dispatch('click');
  assert.equal(f.dismissed, 0);
  clickOutside(f); assert.equal(f.dismissed, 1, 'a subsequent genuine outside click still works');
  f.dispose();
});

test('a drag from backdrop to dialog and clicks inside the dialog do not dismiss', () => {
  const f = fixture();
  f.dispatch('pointerdown'); f.dispatch('pointerup', { target: f.content }); f.dispatch('click');
  f.dispatch('pointerdown', { target: f.content }); f.dispatch('pointerup', { target: f.content }); f.dispatch('click', { target: f.content });
  f.dispatch('click', { target: f.content, detail: 0 });
  assert.equal(f.dismissed, 0);
  f.dispose();
});

test('cancelled, secondary, non-primary and mismatched pointer sequences do not dismiss', () => {
  const f = fixture();
  f.dispatch('pointerdown'); f.dispatch('pointercancel'); f.dispatch('pointerup'); f.dispatch('click');
  f.dispatch('pointerdown', { button: 2 }); f.dispatch('pointerup', { button: 2 }); f.dispatch('click');
  f.dispatch('pointerdown', { isPrimary: false }); f.dispatch('pointerup', { isPrimary: false }); f.dispatch('click');
  f.dispatch('pointerdown', { pointerId: 1 }); f.dispatch('pointerup', { pointerId: 2 }); f.dispatch('click');
  f.dispatch('pointerdown'); f.dispatch('click');
  assert.equal(f.dismissed, 0);
  clickOutside(f); assert.equal(f.dismissed, 1);
  f.dispose();
});

test('a fresh pointer press replaces a previous gesture instead of reusing its release', () => {
  const f = fixture();
  f.dispatch('pointerdown'); f.dispatch('pointerup');
  f.dispatch('pointerdown', { target: f.content }); f.dispatch('pointerup'); f.dispatch('click');
  assert.equal(f.dismissed, 0);
  f.dispose();
});

test('non-pointer activation is preserved and disposal removes all listeners', () => {
  const f = fixture();
  f.dispatch('click', { detail: 0 }); assert.equal(f.dismissed, 1);
  f.dispose();
  clickOutside(f); f.dispatch('click', { detail: 0 });
  assert.equal(f.dismissed, 1);
});
