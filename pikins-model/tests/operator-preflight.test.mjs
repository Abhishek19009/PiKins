import { test } from 'node:test';
import assert from 'node:assert/strict';
import { preflight } from '../operator/preflight.mjs';
import { variables } from '../operator/switcher.mjs';
import { readFile } from 'node:fs/promises';

const vars = variables(await readFile(new URL('../wrangler.toml', import.meta.url), 'utf8'));
const connection = { model: {}, key: 'preflight-test-key', headers: { 'x-tenant': 'preflight-private-header' } };
const response = { model: vars.UPSTREAM_MODEL, choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } };

test('live preflight exercises actual Worker and Pi wire conversion without any production deployment', async () => {
  const calls = [];
  const result = await preflight(connection, vars, { env: {}, request: async (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, 'manual'); assert.equal(options.headers.get('authorization'), 'Bearer preflight-test-key');
    if (url.endsWith('/models')) return Response.json({ data: [] });
    const body = JSON.parse(options.body);
    assert.equal(body.model, vars.UPSTREAM_MODEL); assert.equal(body.max_tokens, 128);
    assert.deepEqual(body.chat_template_kwargs, { thinking: false });
    assert.equal(options.headers.get('x-tenant'), 'preflight-private-header');
    return Response.json(response);
  } });
  assert.deepEqual(result, { inputTokens: 5, outputTokens: 2 });
  assert.equal(calls.filter(url => url.endsWith('/chat/completions')).length, 1);
});

test('HTTP/billing failures are actionable, sanitized and stop before activation', async () => {
  await assert.rejects(preflight(connection, vars, { env: {}, request: async url => url.endsWith('/models') ? Response.json({ data: [] }) : Response.json({ error: { message: 'Insufficient account balance preflight-test-key preflight-private-header' } }, { status: 402 }) }), error => {
    assert.match(error.message, /HTTP 402.*Insufficient account balance/);
    assert.ok(!error.message.includes(connection.key)); assert.ok(!error.message.includes(connection.headers['x-tenant']));
    assert.match(error.message, /Production has not changed/); return true;
  });
});

for (const name of ['empty', 'length', 'network', 'malformed']) test(`bad ${name} preflight cannot pass`, async () => {
  await assert.rejects(preflight(connection, vars, { env: {}, request: async url => {
    if (url.endsWith('/models')) return Response.json({ data: [] });
    if (name === 'network') throw new Error('preflight-test-key');
    if (name === 'malformed') return new Response('Not JSON');
    return Response.json({ ...response, choices: [{ message: { role: 'assistant', content: name === 'empty' ? '' : 'Partial' }, finish_reason: name === 'length' ? 'length' : 'stop' }] });
  } }), error => { assert.match(error.message, /Live model check failed/); assert.ok(!error.message.includes(connection.key)); return true; });
});
