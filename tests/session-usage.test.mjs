import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateTokens } from '@earendil-works/pi-coding-agent';
import { sessionUsage } from '../dist/main/chat/session-usage.js';

const user = text => ({ role: 'user', content: text, timestamp: 1 });
const summary = text => ({ role: 'compactionSummary', summary: text, tokensBefore: 50000, timestamp: 2 });
function fixture(messages, contextUsage, cost = .123) {
  return { messages, getSessionStats: () => ({ tokens: { input: 50000, output: 20000 }, cost, contextUsage }) };
}

test('Context uses current SDK context, not cumulative input/output totals', () => {
  const usage = sessionUsage(fixture([user('Current request')], { tokens: 2345, contextWindow: 10000, percent: 23.45 }));
  assert.equal(usage.contextTokens, 2345); assert.equal(usage.contextEstimated, false);
  assert.equal(usage.input + usage.output, 70000); assert.equal(usage.cost, .123);
});

test('immediately after compaction, only the rebuilt summary and retained messages are estimated', () => {
  const retained = { role: 'assistant', content: [{ type: 'text', text: 'Kept answer' }], timestamp: 3, stopReason: 'stop', usage: { totalTokens: 70000 } };
  const messages = [summary('Short summary.'), user('Retained request'), retained];
  const usage = sessionUsage(fixture(messages, { tokens: null, contextWindow: 10000, percent: null }));
  assert.equal(usage.contextTokens, messages.reduce((sum, message) => sum + estimateTokens(message), 0));
  assert.equal(usage.contextEstimated, true); assert.ok(usage.contextTokens < 100);
  assert.equal(usage.cost, .123); assert.equal(usage.contextPercent, usage.contextTokens / 10000 * 100);
});

test('subsequent compactions replace context while preserving the cumulative price', () => {
  const first = sessionUsage(fixture([summary('First summary. '.repeat(40)), user('Recent request')], { tokens: null, contextWindow: 10000, percent: null }, .145));
  const second = sessionUsage(fixture([summary('Smaller summary'), user('Recent request')], { tokens: null, contextWindow: 10000, percent: null }, .167));
  assert.ok(second.contextTokens < first.contextTokens); assert.equal(second.cost, .167);
  assert.equal(second.input + second.output, 70000);
});

test('the next provider-reported context replaces the post-compaction estimate', () => {
  const messages = [summary('Current summary'), user('Next request')];
  const before = sessionUsage(fixture(messages, { tokens: null, contextWindow: 10000, percent: null }));
  const after = sessionUsage(fixture(messages, { tokens: 512, contextWindow: 10000, percent: 5.12 }, .15));
  assert.equal(before.contextEstimated, true); assert.equal(after.contextEstimated, false);
  assert.equal(after.contextTokens, 512); assert.equal(after.cost, .15);
});

test('empty context is zero even if the session has paid history, while fresh chats have zero price', () => {
  const undone = sessionUsage(fixture([], { tokens: 70000, contextWindow: 10000, percent: null }));
  assert.equal(undone.contextTokens, 0); assert.equal(undone.contextEstimated, false); assert.equal(undone.cost, .123);
  const fresh = sessionUsage(fixture([], undefined, 0));
  assert.equal(fresh.contextTokens, 0); assert.equal(fresh.cost, 0);
});

test('background memory usage contributes once to cumulative price, not current context',()=>{
  const session=fixture([summary('Current summary'),user('Recent request')],{tokens:512,contextWindow:10000,percent:5.12},.15);
  const archive={input:1000,output:100,cost:.3},memory={input:200,output:50,cost:.02};
  const usage=sessionUsage(session,archive,memory);assert.equal(usage.input,51200);assert.equal(usage.output,20150);assert.ok(Math.abs(usage.cost-.47)<1e-10);assert.equal(usage.contextTokens,512);assert.equal(usage.contextPercent,5.12);
  const archiveTotals=sessionUsage(session,archive);assert.ok(Math.abs(archiveTotals.cost-.45)<1e-10);
});

test('missing or zero provider counts fall back to Pi estimates without reusing cumulative tokens', () => {
  for (const context of [undefined, { tokens: 0, contextWindow: 10000, percent: null }]) {
    const usage = sessionUsage(fixture([user('12345678')], context));
    assert.equal(usage.contextTokens, 2); assert.equal(usage.contextEstimated, true); assert.equal(usage.cost, .123);
  }
});
