import test from 'node:test';
import assert from 'node:assert/strict';
import { cancelled } from '../dist/main/agents/collaboration.js';
import { chatFailureMessage } from '../dist/main/chat/chat-failure.js';

test('intentional stops have neutral user copy while keeping model retry instructions internal', () => {
  const internal = cancelled(); assert.match(internal.message, /Do not automatically retry/);
  for (const error of [internal, new DOMException('Cancelled', 'AbortError'), new Error('This operation was aborted.'), new Error('DocFoo request stopped. Do not automatically retry.'), new Error('Project task stopped. Completed external actions are not undone. Do not automatically retry.')]) assert.equal(chatFailureMessage(error), 'Task stopped.');
});
test('real failures still report safely rather than masquerading as cancellations', () => {
  assert.equal(chatFailureMessage(new Error('Disk full')), "Couldn't finish: Disk full");
  assert.equal(chatFailureMessage(''), "Couldn't finish that response.");
  assert.ok(!chatFailureMessage(new Error('api_key=private-secret')).includes('private-secret'));
  assert.ok(chatFailureMessage(new Error('x'.repeat(500))).length < 220);
});
