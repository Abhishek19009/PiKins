import test from 'node:test';
import assert from 'node:assert/strict';
import { activityPhase, activityActionLabel, activityLabel, activityDetail, updateActivityCue, updateStateIndicator, createActivityPill } from '../dist/renderer/agents/activity-cue.js';

const bot = { id: 'companion', name: 'Companion', color: '#59c3b0', avatarVariant: 2 };

test('one working cue covers waiting, thinking and tools; only current reply writing uses dots', () => {
  for (const activity of ['I am waiting for a response…', 'I am thinking…', 'I am preparing an action…', 'Opening example.com…', 'An action failed; I am waiting for a response…', 'DocFoo · querying paper']) {
    assert.equal(activityPhase({ activity, draft: { responseState: 'streaming' } }, 'working'), 'working');
  }
  for (const activity of ['I am writing a reply…', 'I am writing a reply...', 'Writing the answer…', 'DocFoo · Writing the answer…']) {
    assert.equal(activityPhase({ activity }, 'working'), 'writing');
    for (const state of ['idle', 'approval', 'qna']) assert.equal(activityPhase({ activity }, state), state);
  }
  assert.equal(activityPhase(undefined, 'working'), 'working');
});

test('human decision prompts remain distinct from routine activity, including pending setup', () => {
  for (const phase of ['idle', 'working', 'writing']) assert.equal(activityActionLabel(undefined, phase), '');
  assert.equal(activityActionLabel(undefined, 'approval'), 'Approval needed');
  assert.equal(activityActionLabel(undefined, 'qna'), 'Answers needed');
  assert.equal(activityActionLabel({ subagentSetups: [{ status: 'pending' }] }, 'qna'), 'Subagent setup needed');
  assert.equal(activityActionLabel({ subagentSetups: [{ status: 'saved' }] }, 'qna'), 'Answers needed');
});

test('neutral labels suit casual messages and preserve real tool activity', () => {
  const view = { busy: true, activitySince: null };
  for (const [activity, label] of [
    ['I am waiting for a response…', 'Responding'],
    ['I am thinking…', 'Thinking'],
    ['I am writing a reply…', 'Writing a reply'],
    ['I am writing a reply...', 'Writing a reply'],
    ['DocFoo · Writing the answer…', 'Writing a reply'],
    ['I am preparing an action…', 'Preparing an action'],
    ['I am connecting…', 'Connecting'],
    ['Working in Gmail…', 'Working in Gmail'],
    ['Reading the page…', 'Reading the page'],
  ]) {
    const current = { ...view, activity };
    assert.equal(activityLabel(current, activityPhase(current, 'working')), label);
    assert.equal(activityDetail(current), label);
  }
  const waiting = { ...view, activity: 'I am waiting for a response…', activitySince: 1000 };
  assert.equal(activityLabel(waiting, 'working', 66000), 'Responding');
  assert.equal(activityLabel(waiting, 'working', 6000), 'Responding');
  assert.equal(activityLabel(undefined, 'idle'), '');
  assert.equal(activityLabel({ ...waiting, activity: 'I am writing a reply…' }, 'approval'), 'Approval needed');
  assert.equal(activityLabel(waiting, 'qna'), 'Answers needed');
  assert.equal(activityLabel({ ...waiting, subagentSetups: [{ status: 'pending' }] }, 'qna'), 'Subagent setup needed');
  assert.match(activityLabel({ ...view, activity: 'An action failed; I am waiting for a response…' }, 'working'), /An action failed/);
});

test('hover details retain the safe operation and elapsed time without inventing progress', () => {
  const view = { activity: 'I am waiting for a response…', busy: true, activitySince: 1000 };
  assert.equal(activityDetail(view, 4000), 'Responding');
  assert.equal(activityDetail(view, 6000), 'Responding · 5s');
  assert.equal(activityDetail(view, 66000), 'Responding · 1m 05s');
  assert.equal(activityDetail({ ...view, activity: 'Working in Gmail…' }, 66000), 'Working in Gmail · 1m 05s');
  assert.equal(activityDetail({ ...view, busy: false }, 66000), 'Responding');
  assert.equal(activityDetail({ ...view, activitySince: null }, 66000), 'Responding');
  assert.equal(activityDetail(view, 0), 'Responding');
});

class Element {
  constructor(tag) {
    this.tagName = tag; this.children = []; this.dataset = {}; this.attributes = {}; this.className = ''; this.parent = null;
    this.style = { setProperty() {} };
    this.classList = {
      add: (...values) => { this.className = [...new Set([...this.className.split(' ').filter(Boolean), ...values])].join(' '); },
      toggle: (value, enabled) => { this.className = this.className.split(' ').filter(item => item !== value).join(' '); if (enabled) this.classList.add(value); },
    };
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  append(...nodes) { for (const node of nodes) { node.parent = this; this.children.push(node); } }
  prepend(node) { node.parent = this; this.children.unshift(node); }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  replaceWith(node) { const index = this.parent.children.indexOf(this); node.parent = this.parent; this.parent.children[index] = node; this.parent = null; }
  querySelector(selector) {
    for (const child of this.children) {
      if (child.className.split(' ').includes(selector.slice(1))) return child;
      const nested = child.querySelector(selector); if (nested) return nested;
    }
    return null;
  }
  set innerHTML(value) { this.children = []; this.markup = value; }
  get innerHTML() { return this.markup ?? ''; }
}
function withDocument(work) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  globalThis.document = { createElement: tag => new Element(tag), createElementNS: (_namespace, tag) => new Element(tag) };
  try { work(); } finally { if (previous) Object.defineProperty(globalThis, 'document', previous); else delete globalThis.document; }
}

test('phase and timer updates reuse one avatar/action slot; only identity edits replace artwork', () => withDocument(() => {
  const cue = new Element('span'); updateActivityCue(cue, bot, 'working', 'Responding');
  const avatar = cue.querySelector('.avatar'), badge = cue.querySelector('.activity-action');
  assert.equal(cue.children.length, 2);
  assert.equal(avatar.attributes['aria-hidden'], 'true'); assert.equal(avatar.title, '');
  for (const [phase, detail] of [['working', 'Thinking'], ['working', 'Working in Gmail · 5s'], ['writing', 'Writing a reply'], ['approval', 'Approval needed'], ['qna', 'Answers needed'], ['working', 'Responding']]) {
    updateActivityCue(cue, bot, phase, detail);
    assert.equal(cue.querySelector('.avatar'), avatar); assert.equal(cue.querySelector('.activity-action'), badge);
    assert.equal(cue.dataset.phase, phase); assert.equal(cue.dataset.state, phase === 'writing' ? 'working' : phase);
    assert.equal(cue.attributes['aria-label'], `Companion · ${detail}`); assert.equal(cue.title, detail);
  }
  updateActivityCue(cue, { ...bot, avatarVariant: 7 }, 'working', 'Responding');
  assert.notEqual(cue.querySelector('.avatar'), avatar); assert.equal(cue.children.length, 2);
}));

test('the quiet status pill separates live copy from decorative animated dots', () => withDocument(() => {
  const pill = createActivityPill(), label = pill.querySelector('.working-label'), dots = pill.querySelector('.status-dots');
  assert.equal(pill.attributes.role, 'status'); assert.equal(dots.attributes['aria-hidden'], 'true'); assert.equal(dots.children.length, 3);
  label.textContent = 'Responding'; const first = dots.children[0]; label.textContent = 'Writing a reply';
  assert.equal(pill.querySelector('.status-dots'), dots); assert.equal(dots.children[0], first);
}));

test('sidebar working badges are empty until writing, and setup labels update without rebuilding', () => withDocument(() => {
  const signal = new Element('span'); updateStateIndicator(signal, 'working');
  assert.equal(signal.children.length, 0); assert.equal(signal.dataset.phase, 'working');
  updateStateIndicator(signal, 'working', false, true); const dots = signal.querySelector('.state-dots');
  assert.equal(dots.children.length, 3); assert.equal(signal.dataset.phase, 'writing');
  updateStateIndicator(signal, 'working', false, true); assert.equal(signal.querySelector('.state-dots'), dots);
  updateStateIndicator(signal, 'qna'); assert.equal(signal.attributes['aria-label'], 'Answers needed');
  const markup = signal.innerHTML; updateStateIndicator(signal, 'qna', true);
  assert.equal(signal.attributes['aria-label'], 'Subagent setup needed'); assert.equal(signal.innerHTML, markup);
  updateStateIndicator(signal, 'idle'); assert.equal(signal.dataset.state, 'idle'); assert.equal(signal.children.length, 0);
}));
