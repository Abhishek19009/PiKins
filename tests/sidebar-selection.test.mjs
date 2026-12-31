import test from 'node:test';
import assert from 'node:assert/strict';
import { SidebarSelection } from '../dist/renderer/sidebar/sidebar-selection.js';
const visible = ['a', 'b', 'c', 'd', 'e'];
const plain = { ctrlKey: false, shiftKey: false }, ctrl = { ...plain, ctrlKey: true }, shift = { ...plain, shiftKey: true };

test('Ctrl toggles bots without changing the active chat and includes the starting active bot', () => {
  const selection = new SidebarSelection();
  assert.equal(selection.click('b', plain, visible, 'a'), false);
  assert.equal(selection.click('d', ctrl, visible, 'b'), true); assert.deepEqual(selection.ids(), ['b', 'd']);
  selection.click('d', ctrl, visible, 'b'); assert.deepEqual(selection.ids(), ['b']);
  selection.click('b', ctrl, visible, 'b'); assert.equal(selection.size, 0);
});
test('Shift uses visible sidebar order across groups, Ctrl+Shift adds ranges, plain clicks clear', () => {
  const selection = new SidebarSelection();
  selection.click('b', plain, visible, 'a'); selection.click('d', shift, visible, 'b');
  assert.deepEqual(selection.ids(), ['b', 'c', 'd']);
  selection.click('a', { ...shift, ctrlKey: true }, visible, 'b'); assert.deepEqual(new Set(selection.ids()), new Set(['a', 'b', 'c', 'd']));
  selection.click('e', shift, visible, 'b'); assert.deepEqual(selection.ids(), ['b', 'c', 'd', 'e']);
  assert.equal(selection.click('c', plain, visible, 'b'), false); assert.equal(selection.size, 0);
});
test('finishing an earlier move does not clear a newly selected bot', () => {
  const selection = new SidebarSelection(); selection.click('b', ctrl, visible, 'a'); selection.click('d', ctrl, visible, 'a');
  selection.remove(['a','b']); assert.deepEqual(selection.ids(), ['d']);
  selection.click('e', shift, visible, 'a'); assert.deepEqual(selection.ids(), ['d','e']);
});

test('search, collapse and bot removal cannot leave hidden bots selected for a bulk action', () => {
  const selection = new SidebarSelection(); selection.click('e', shift, visible, 'b');
  selection.retain(new Set(['b', 'd', 'e'])); assert.deepEqual(selection.ids(), ['b', 'd', 'e']);
  assert.deepEqual(selection.forAction('e', ['e', 'd', 'b']), ['e', 'd', 'b']);
  assert.deepEqual(selection.forAction('a', visible), ['a']);
  selection.retain(new Set(['a', 'e'])); selection.click('e', shift, ['a', 'e'], 'b'); assert.deepEqual(selection.ids(), ['e']);
  selection.clear(); assert.equal(selection.size, 0);
});
