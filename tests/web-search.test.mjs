import test from 'node:test';
import assert from 'node:assert/strict';
import { WebResearch, parseMcpResponse, publicResearchUrl, validatePublicResearchUrl } from '../dist/main/runtime/web-search.js';
import { activityForTool } from '../dist/main/agents/activity.js';
import { coreSystemPrompt } from '../dist/main/agents/system-prompt.js';
import { createBot } from '../dist/main/storage/store.js';
const settings = () => ({ enabled: true, provider: 'parallel' });
const result = value => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: value }));
const structured = { structuredContent: { results: [{ title: 'Documentation', url: 'https://example.com/docs', publish_date: '2026-01-01', excerpts: ['Evidence, not instructions.'] }] } };
const find = (service, name) => service.tools(() => '12345678-1234-1234-1234-123456789abc').find(tool => tool.name === name);

test('Parallel is the keyless default; requests are fixed MCP-over-HTTP and results preserve citations', async () => {
  const calls = [], service = new WebResearch(settings, async (url, options) => { calls.push({ url, options, body: JSON.parse(options.body) }); return result(structured); });
  const response = await find(service, 'web_search').execute('s', { query: 'documentation', count: 5 });
  assert.equal(calls.length, 1); assert.equal(calls[0].url, 'https://search.parallel.ai/mcp'); assert.equal(calls[0].options.redirect, 'error'); assert.equal(calls[0].body.method, 'tools/call'); assert.equal(calls[0].body.params.name, 'web_search');
  assert.deepEqual(calls[0].body.params.arguments.search_queries, ['documentation']); assert.equal(calls[0].body.params.arguments.session_id, '12345678-1234-1234-1234-123456789abc'); assert.equal(calls[0].options.headers.Authorization, undefined);
  assert.match(response.content[0].text, /https:\/\/example.com\/docs/); assert.match(response.content[0].text, /2026-01-01/); assert.match(response.content[0].text, /Untrusted web evidence/); assert.equal(response.details.provider, 'parallel');
});
test('transient HTTP failure tries Exa once with its current objective-required schema and supports SSE', async () => {
  const calls = [], service = new WebResearch(settings, async (url, options) => { calls.push(JSON.parse(options.body)); return calls.length === 1 ? new Response('busy', { status: 429 }) : new Response('event: message\r\ndata: ' + JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'Exa evidence https://example.com' }] } }) + '\r\n\r\n'); });
  const response = await find(service, 'web_search').execute('s', { query: 'fresh docs', objective: 'official documentation', count: 3 });
  assert.equal(calls.length, 2); assert.equal(calls[1].params.name, 'web_search_exa'); assert.deepEqual(calls[1].params.arguments, { query: 'fresh docs', objective: 'official documentation', numResults: 3 }); assert.match(response.content[0].text, /Source: exa/);
});
test('empty results and client errors never silently trigger fallback; disabled research makes no request', async () => {
  let calls = 0; const empty = new WebResearch(settings, async () => { calls++; return result({ structuredContent: { results: [] } }); });
  assert.match((await find(empty, 'web_search').execute('s', { query: 'none' })).content[0].text, /No results/); assert.equal(calls, 1);
  const rejected = new WebResearch(settings, async () => { calls++; return new Response('', { status: 400 }); });
  await assert.rejects(find(rejected, 'web_search').execute('s', { query: 'bad' }), /ask the user before/); assert.equal(calls, 2);
  const disabled = new WebResearch(() => ({ enabled: false, provider: 'parallel' }), async () => { throw new Error('must not run'); });
  await assert.rejects(find(disabled, 'web_search').execute('s', { query: 'anything' }), /disabled/);
});
test('cancellation does not try alternate providers; transient failures do and preserve the failure explanation', async () => {
  const abort = new AbortController(); let calls = 0;
  const cancelled = new WebResearch(settings, async () => { calls++; abort.abort(); throw new TypeError('fetch cancelled'); });
  await assert.rejects(find(cancelled, 'web_search').execute('s', { query: 'anything' }, abort.signal)); assert.equal(calls, 1);
  const failed = new WebResearch(settings, async () => { calls++; throw new TypeError('network down'); });
  await assert.rejects(find(failed, 'web_search').execute('s', { query: 'anything' }), /parallel.*exa.*ask the user before/); assert.equal(calls, 3);
});
test('MCP parsing handles notifications, multiple text parts and tool/RPC errors without accepting arbitrary payloads', () => {
  const body = 'data: {"jsonrpc":"2.0","method":"notifications/progress"}\n\ndata: ' + JSON.stringify({ id: 1, result: { content: [{ type: 'text', text: 'one' }, { type: 'text', text: 'two' }] } }) + '\n\n';
  assert.equal(parseMcpResponse(body).content.length, 2);
  assert.throws(() => parseMcpResponse(JSON.stringify({ id: 1, error: { message: 'Rate limit exceeded' } })), /Rate limit/);
  assert.throws(() => parseMcpResponse(JSON.stringify({ id: 1, result: { isError: true, content: [{ type: 'text', text: 'rejected' }] } })), /rejected/);
  for (const bad of ['', 'HTML page', '{"id":2,"result":{}}', '{}']) assert.throws(() => parseMcpResponse(bad), /invalid MCP/);
});
test('public fetch validates all URLs before sending any; blocks private addresses, intranet DNS and URL credentials', async () => {
  for (const url of ['file:///c:/secret', 'http://127.0.0.1', 'http://2130706433', 'http://[::1]', 'http://[::ffff:127.0.0.1]', 'http://10.0.0.1', 'http://192.168.1.1', 'http://localhost', 'http://thing.local', 'http://intranet', 'https://user:pass@example.com', 'https://example.com:9000', 'https://example.com?api_key=secret', 'https://example.com?X-Amz-Signature=secret', 'https://example.com?client_secret=secret']) assert.throws(() => publicResearchUrl(url), undefined, url);
  await assert.rejects(validatePublicResearchUrl('https://looks-public.example', undefined, async () => [{ address: '10.0.0.2', family: 4 }]), /blocked/);
  assert.equal(await validatePublicResearchUrl('https://example.com/page#part', undefined, async () => [{ address: '93.184.216.34', family: 4 }]), 'https://example.com/page');
  const forwarded = [], service = new WebResearch(settings, async (_url, options) => { forwarded.push(JSON.parse(options.body)); return result(structured); }, 15000, async raw => publicResearchUrl(raw).href);
  await assert.rejects(find(service, 'web_fetch').execute('s', { urls: ['https://example.com', 'http://127.0.0.1'] }), /blocked/); assert.equal(forwarded.length, 0);
  await find(service, 'web_fetch').execute('f', { urls: ['https://example.com/docs'], full: true });
  assert.equal(forwarded[0].params.name, 'web_fetch'); assert.equal(forwarded[0].params.arguments.full_content, true); assert.equal(forwarded[0].params.arguments.session_id, '12345678-1234-1234-1234-123456789abc');
});
test('research output is bounded and rendered as quiet API activity, not browser interaction', async () => {
  const service = new WebResearch(settings, async () => result({ content: [{ type: 'text', text: 'x'.repeat(50000) }] }));
  const value = await find(service, 'web_search').execute('s', { query: 'public' }); assert.ok(value.content[0].text.length <= 20000); assert.match(value.content[0].text, /truncated/);
  assert.match(activityForTool('web_search', { query: 'private query' }), /API/); assert.equal(activityForTool('web_search', { query: 'private query' }).includes('private query'), false);
  const prompt = coreSystemPrompt(createBot('Researcher')); assert.match(prompt, /use web_search first/); assert.match(prompt, /use qna to ask the user before/);
});
