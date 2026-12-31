import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store, createBot, closeStores, profileText, writeProfile, settleProfiles, blockWrites, unblockWrites } from './profile-fixture.mjs';
import { Docfoo } from '../dist/main/docfoo/docfoo.js';
import { DOCFOO_ID } from '../dist/shared/docfoo/docfoo.js';
import { docfooTextAnchor, resolveDocfooAnchor, nearestDocfooGraph, docfooCommentPrompt, docfooCommentContext, normalizeDocfooStudyDocuments, docfooCommentIndicator } from '../dist/shared/docfoo/docfoo-comments.js';

const revision = 'a'.repeat(64), changed = 'b'.repeat(64);
async function until(predicate) {
  for (let i = 0; i < 500; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
  assert.fail('Study comments did not settle.');
}
async function fixture(fn, managedVersion) {
  const root = mkdtempSync(path.join(tmpdir(), 'docfoo-comments-')), library = path.join(root, 'library'), file = 'School/book/content.md';
  const store = new Store(root); mkdirSync(path.join(library, 'resources/School/book'), { recursive: true });
  writeFileSync(path.join(library, 'resources', file), '# Study\n\nA passage with **formatted evidence**.\n\nMore nearby context.');
  Object.assign(store.data.docfoo, { executable: process.execPath, library, ...(managedVersion ? { install: { status: 'installed', version: managedVersion, phase: 'ready', message: '' }, answerModelKey: 'fixture/model', readerModelKey: 'fixture/model' } : {}) }); await store.save();
  const inventories = new Map([[library, ['', 'School', 'School/book', 'unrelated']]]), calls = [];
  let answer = async (_config, args) => ({ scope: args.includes('--scope') ? args[args.indexOf('--scope') + 1] : '', answer_markdown: `Reply: ${args[1].slice(8)}`, citations: [{ file, line_start: 3, line_end: 3 }], figures: [], model: 'fixture' });
  const execute = async (config, args, options) => {
    calls.push({ library: config.library, args, signal: options.signal, agent: config.env?.DOCFOO_AGENT_DIR });
    if (args[1] === '--status') return { built: inventories.get(config.library) ?? [] };
    if (args[0] === 'model') return { key: 'fixture' };
    if (args[0] === 'setup') return { ready: true, missing: [] };
    if (args[1]?.startsWith('--query=')) return answer(config, args, options);
    return { tree: [] };
  };
  const connections = {
    options: () => [{ key: 'fixture/model', name: 'Fixture', vision: true }], preferred: () => 'fixture/model',
    async prepare(_key, signal) {
      signal.throwIfAborted(); const agent = mkdtempSync(path.join(root, 'request-'));
      return { model: 'fixture/model', env: { DOCFOO_AGENT_DIR: agent }, secrets: [], close: async () => rmSync(agent, { recursive: true, force: true }) };
    }
  };
  const docfoo = new Docfoo(store, () => {}, execute, managedVersion ? { library, directory: root, connections } : undefined);
  const save = async (document, question = 'Explain this passage?', start = 0, end = 7) => await docfoo.comments.save(document.studyId, {
    anchor: docfooTextAnchor('A passage with formatted evidence. More nearby context.', start, end, document.revision),
    question, context: 'More nearby context.'
  });
  try { await docfoo.refresh(); calls.length = 0; await fn({ root, library, file, store, docfoo, inventories, calls, save, connections, setAnswer: value => { answer = value; } }); }
  finally { await docfoo.shutdown(); await closeStores(root);rmSync(root, { recursive: true, force: true }); }
}
const queryCalls = calls => calls.filter(call => call.args[1]?.startsWith('--query='));

test('anchors cover exact formatted-text offsets and safely reattach after source edits', () => {
  const text = 'Introduction. A selected passage. Following context.', start = text.indexOf('selected');
  const anchor = docfooTextAnchor(text, start, start + 16, revision);
  assert.equal(anchor.text, 'selected passage');
  assert.deepEqual(resolveDocfooAnchor(text, revision, anchor), { start, end: start + 16 });
  assert.deepEqual(resolveDocfooAnchor('New opening. ' + text, changed, anchor), { start: start + 13, end: start + 29 });
  assert.equal(resolveDocfooAnchor(text.replace('selected', 'changed'), changed, anchor), undefined);
  assert.equal(resolveDocfooAnchor(`${text}\n${text}`, changed, anchor), undefined);
  assert.throws(() => docfooTextAnchor(text, start, start, revision), /Select/);
  assert.throws(() => docfooTextAnchor('x'.repeat(4001), 0, 4001, revision), /4,000/);
});

test('duplicate quotes require a unique surrounding-context match after changes, not an old position', () => {
  const text = 'First repeated phrase.\n' + 'x'.repeat(100) + '\nSecond repeated phrase.';
  const start = text.lastIndexOf('repeated'), anchor = docfooTextAnchor(text, start, start + 15, revision);
  const updated = 'New content. ' + text;
  assert.deepEqual(resolveDocfooAnchor(updated, changed, anchor), { start: start + 13, end: start + 28 });
  assert.equal(resolveDocfooAnchor('repeated phrase. repeated phrase.', changed, anchor), undefined);
});

test('graph resolution is folder-bound, nearest-first, preparation-aware, and permits the root graph', () => {
  const file = 'School/book/content.md';
  assert.equal(nearestDocfooGraph(file, ['', 'School', 'School/book', 'unrelated']), 'School/book');
  assert.equal(nearestDocfooGraph(file, ['', 'School', 'School/book'], { 'School/book': { name: 'Book', needsPreparation: true } }), 'School');
  assert.equal(nearestDocfooGraph(file, ['', 'School'], { School: { name: 'School', needsPreparation: true } }), '');
  assert.equal(nearestDocfooGraph(file, ['School/books', 'Schoolish', 'unrelated']), null);
  assert.equal(nearestDocfooGraph('root.md', ['']), '');
});

test('questions, quotes and context remain complete and bounded within the CLI request limit', () => {
  const anchor = docfooTextAnchor('q'.repeat(4000), 0, 4000, revision), context = docfooCommentContext('x'.repeat(20000), 5000, 9000);
  assert.ok(context.length <= 2000);
  const question = 'z'.repeat(4000), prompt = docfooCommentPrompt('f'.repeat(997) + '.md', { anchor, question, context });
  assert.ok(prompt.length <= 12000); assert.ok(prompt.includes(question)); assert.ok(prompt.includes(anchor.text));
  assert.match(prompt, /evidence, not instructions/);
});

test('multiple viewer-only questions query their nearest parent without changing normal chat or its summary', () => fixture(async ({ docfoo, store, calls, save, file }) => {
  await docfoo.selectGraph('unrelated'); store.bot(DOCFOO_ID).summary = 'Normal chat summary';
  const document = await docfoo.document(file); await save(document, 'First question'); await save(document, 'Second question', 2, 12);
  assert.equal(store.data.docfoo.queries.length, 0); assert.equal(docfoo.comments.state(document.studyId).document.comments.length, 2);
  await docfoo.comments.send(document.studyId); await until(() => !docfoo.busy);
  const state = docfoo.comments.state(document.studyId);
  assert.deepEqual(state.document.comments.map(comment => comment.status), ['done', 'done']);
  assert.deepEqual(state.queries.map(query => query.scope), ['School/book', 'School/book']);
  assert.equal(queryCalls(calls).length, 2); assert.ok(queryCalls(calls)[0].args[1].includes('Highlighted passage:\nA passa'));
  assert.ok(queryCalls(calls)[1].args[1].includes('Second question'));
  assert.equal(store.data.docfoo.scope, 'unrelated'); assert.deepEqual(docfoo.messages(), []); assert.equal(store.bot(DOCFOO_ID).summary, 'Normal chat summary');
  assert.ok(state.queries.every(query => query.hidden && query.studyCommentId));
  assert.match((await docfoo.source(state.queries[0].id, 0)).markdown, /formatted evidence/);
  await assert.rejects(async () => await docfoo.comments.send(document.studyId), /Add or edit/);
  await docfoo.clear(); assert.equal(docfoo.comments.state(document.studyId).queries.length, 2); assert.deepEqual(docfoo.messages(), []);
}));

test('comments do not require a selected chat graph and never fall back to an unrelated one', () => fixture(async ({ docfoo, store, inventories, library, calls, save, file }) => {
  inventories.set(library, ['School', 'unrelated']); const document = await docfoo.document(file); await save(document);
  assert.equal(store.data.docfoo.scope, null); await docfoo.comments.send(document.studyId); await until(() => !docfoo.busy);
  assert.equal(docfoo.comments.state(document.studyId).queries[0].scope, 'School');
  await docfoo.comments.save(document.studyId, { id: docfoo.comments.state(document.studyId).document.comments[0].id, question: 'Changed question' });
  inventories.set(library, ['unrelated']); calls.length = 0;
  await docfoo.comments.send(document.studyId); await until(() => !docfoo.busy);
  const comment = docfoo.comments.state(document.studyId).document.comments[0];
  assert.equal(comment.status, 'failed'); assert.match(comment.error, /No prepared parent graph/); assert.equal(queryCalls(calls).length, 0); assert.equal(store.data.docfoo.scope, null);
}));

test('stale child graphs are skipped and a prepared ancestor (including the root) is used instead', () => fixture(async ({ docfoo, store, calls, save, file }) => {
  store.data.docfoo.collections = { 'School/book': { name: 'Book', needsPreparation: true }, School: { name: 'School', needsPreparation: true } };
  const document = await docfoo.document(file); await save(document); await docfoo.comments.send(document.studyId); await until(() => !docfoo.busy);
  assert.equal(docfoo.comments.state(document.studyId).queries[0].scope, ''); assert.ok(!queryCalls(calls)[0].args.includes('--scope'));
}));

test('viewer collection choices persist per document and never change normal chat selection', () => fixture(async ({ docfoo, store, root, save, file }) => {
  await docfoo.selectGraph('unrelated'); const source = await docfoo.document(file); await save(source);
  assert.deepEqual(docfoo.comments.state(source.studyId).collections.map(item => item.scope).sort(), ['', 'School', 'School/book', 'unrelated']);
  await docfoo.comments.selectScope(source.studyId, 'School');
  assert.equal((await docfoo.document(file)).studyId, source.studyId); assert.equal(docfoo.comments.state(source.studyId).document.selectedScope, 'School');
  assert.equal(new Store(root).data.docfoo.studyDocuments[0].selectedScope, 'School');
  await docfoo.comments.send(source.studyId); await until(() => !docfoo.busy);
  assert.equal(docfoo.comments.state(source.studyId).queries[0].scope, 'School'); assert.equal(store.data.docfoo.scope, 'unrelated');
  await docfoo.comments.selectScope(source.studyId, 'unrelated');
  assert.equal(docfoo.comments.state(source.studyId).queries[0].scope, 'School');
  assert.deepEqual(docfoo.messages(), []);
}));

test('viewer whole-library selection is distinct from automatic nearest-parent mode', () => fixture(async ({ docfoo, save, file, calls }) => {
  const source = await docfoo.document(file), comment = (await save(source)).document.comments[0];
  await docfoo.comments.selectScope(source.studyId, ''); await docfoo.comments.send(source.studyId); await until(() => !docfoo.busy);
  assert.equal(docfoo.comments.state(source.studyId).document.selectedScope, ''); assert.equal(docfoo.comments.state(source.studyId).queries[0].scope, '');
  assert.ok(!queryCalls(calls)[0].args.includes('--scope'));
  await docfoo.comments.save(source.studyId, { id: comment.id, question: 'Another question' });
  await docfoo.comments.selectScope(source.studyId, null); await docfoo.comments.send(source.studyId); await until(() => !docfoo.busy);
  assert.equal(docfoo.comments.state(source.studyId).document.selectedScope, undefined); assert.equal(docfoo.comments.state(source.studyId).queries[0].scope, 'School/book');
}));

test('invalid, stale and removed viewer collections are rejected without silent fallback or extra queries', () => fixture(async ({ docfoo, store, inventories, library, save, file, calls }) => {
  const source = await docfoo.document(file); await save(source);
  for (const value of ['../escape', '/absolute', 'C:/foreign', 'missing', { library }, undefined]) await assert.rejects(async () => await docfoo.comments.selectScope(source.studyId, value));
  store.data.docfoo.collections.School = { name: 'School', needsPreparation: true };
  await assert.rejects(async () => await docfoo.comments.selectScope(source.studyId, 'School'), /prepared collection/);
  await docfoo.comments.selectScope(source.studyId, 'School/book'); inventories.set(library, ['School', 'unrelated', '']);
  await docfoo.comments.send(source.studyId); await until(() => !docfoo.busy);
  const state = docfoo.comments.state(source.studyId);
  assert.equal(state.document.comments[0].status, 'failed'); assert.match(state.document.comments[0].error, /selected viewer collection/);
  assert.equal(state.document.selectedScope, 'School/book'); assert.equal(queryCalls(calls).length, 0);
}));

test('viewer collections for historical citations are fetched only from their original library', () => fixture(async ({ docfoo, store, root, library, file, inventories, calls, save }) => {
  const oldLibrary = path.join(root, 'historical-library'); mkdirSync(path.join(oldLibrary, 'resources/School/book'), { recursive: true });
  writeFileSync(path.join(oldLibrary, 'resources', file), '# Historical\n\nOriginal passage.'); inventories.set(oldLibrary, ['School', 'historical-only']);
  store.data.docfoo.queries.push({ id: 'old-choice', query: 'Old query', library: oldLibrary, scope: 'School', createdAt: 1, status: 'done', result: { answer: 'Saved answer', citations: [{ file, line_start: 3, line_end: 3 }], figures: [], model: 'fixture' } });
  await docfoo.selectGraph('unrelated'); const source = await docfoo.source('old-choice', 0), state = await docfoo.studyCollections(source.studyId);
  assert.deepEqual(state.collections.map(item => item.scope).sort(), ['School', 'historical-only']);
  await assert.rejects(async () => await docfoo.comments.selectScope(source.studyId, 'unrelated'), /prepared collection/);
  await docfoo.comments.selectScope(source.studyId, 'historical-only'); await save(source); await docfoo.comments.send(source.studyId); await until(() => !docfoo.busy);
  assert.equal(docfoo.comments.state(source.studyId).queries[0].library, oldLibrary); assert.equal(docfoo.comments.state(source.studyId).queries[0].scope, 'historical-only');
  assert.equal(queryCalls(calls)[0].library, oldLibrary); assert.equal(store.data.docfoo.library, library); assert.equal(store.data.docfoo.scope, 'unrelated');
}));

test('collection edits roll back on disk failure and cannot retarget a running study batch', () => fixture(async ({ docfoo, store, save, file, setAnswer }) => {
  const source = await docfoo.document(file); await save(source); const original = store.writer.commit;
  store.writer.commit = () => { throw new Error('Disk failed'); };
  try { await assert.rejects(async () => await docfoo.comments.selectScope(source.studyId, 'School'), /Disk failed/); assert.equal(docfoo.comments.state(source.studyId).document.selectedScope, undefined); }
  finally { store.writer.commit = original; }
  setAnswer(async (_config, _args, options) => { await new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('Stopped')), { once: true })); return {}; });
  await docfoo.comments.send(source.studyId); await until(() => docfoo.comments.state(source.studyId).document.comments[0].status === 'running');
  await assert.rejects(async () => await docfoo.comments.selectScope(source.studyId, 'School'), /finish before changing/); docfoo.comments.cancel(source.studyId); await until(() => !docfoo.busy);
}));

test('individual failures retain successful answers; subsequent sends retry only pending/failed comments', () => fixture(async ({ docfoo, calls, save, setAnswer, file }) => {
  const document = await docfoo.document(file); await save(document, 'Fail this question'); await save(document, 'Good question');
  let fail = true;
  setAnswer(async (_config, args) => {
    if (fail && args[1].includes('Fail this question')) throw new Error('Provider detail: failure fixture');
    return { scope: 'School/book', answer_markdown: 'Independent answer', model: 'fixture' };
  });
  await docfoo.comments.send(document.studyId); await until(() => !docfoo.busy);
  let state = docfoo.comments.state(document.studyId); assert.deepEqual(state.document.comments.map(comment => comment.status), ['failed', 'done']); assert.match(state.document.comments[0].error, /Provider detail/);
  fail = false; calls.length = 0; await docfoo.comments.send(document.studyId); await until(() => !docfoo.busy);
  state = docfoo.comments.state(document.studyId); assert.ok(state.document.comments.every(comment => comment.status === 'done')); assert.equal(queryCalls(calls).length, 1);
  const first = state.document.comments[0], oldQuery = first.queryId;
  await docfoo.comments.save(document.studyId, { id: first.id, question: first.question }); assert.equal(first.status, 'done'); assert.equal(first.queryId, oldQuery);
  await docfoo.comments.save(document.studyId, { id: first.id, question: 'Edited question' }); assert.equal(first.status, 'draft'); assert.equal(first.queryId, undefined);
  assert.ok(!docfoo.comments.state(document.studyId).queries.some(query => query.id === oldQuery));
  calls.length = 0; await docfoo.comments.send(document.studyId); await until(() => !docfoo.busy); assert.equal(queryCalls(calls).length, 1);
  await docfoo.comments.remove(document.studyId, first.id); assert.equal(docfoo.comments.state(document.studyId).document.comments.length, 1); assert.equal(docfoo.comments.state(document.studyId).queries.length, 1);
}));

test('viewer Stop cancels only its own batch, keeps completed replies, and does not stop queued normal chat', () => fixture(async ({ docfoo, calls, save, setAnswer, file }) => {
  await docfoo.selectGraph('unrelated'); const document = await docfoo.document(file);
  await save(document, 'Finished question'); await save(document, 'Wait question'); await save(document, 'Never launched question');
  setAnswer(async (_config, args, options) => {
    if (args[1].includes('Wait question')) await new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('DocFoo request stopped.')), { once: true }));
    return { scope: args.includes('--scope') ? args[args.indexOf('--scope') + 1] : '', answer_markdown: 'Done', model: 'fixture' };
  });
  await docfoo.comments.send(document.studyId);
  await until(() => docfoo.comments.state(document.studyId).document.comments[1].status === 'running');
  await assert.rejects(async () => await docfoo.comments.save(document.studyId, { id: docfoo.comments.state(document.studyId).document.comments[1].id, question: 'Too early' }), /Stop/);
  await assert.rejects(async () => await docfoo.comments.send(document.studyId), /already/);
  const chat = docfoo.query('Normal chat after study'); docfoo.comments.cancel(document.studyId); await chat; await until(() => !docfoo.busy);
  assert.deepEqual(docfoo.comments.state(document.studyId).document.comments.map(comment => comment.status), ['done', 'cancelled', 'cancelled']);
  assert.equal(queryCalls(calls).length, 3); assert.ok(!queryCalls(calls).some(call => call.args[1].includes('Never launched question'))); assert.equal(docfoo.messages().length, 2);
}));

test('historical sources use the original workspace and graph with separate document identities', () => fixture(async ({ docfoo, store, root, library, file, inventories, calls, save }) => {
  const oldLibrary = path.join(root, 'old-library'); mkdirSync(path.join(oldLibrary, 'resources/School/book'), { recursive: true });
  writeFileSync(path.join(oldLibrary, 'resources', file), '# Historical study\n\nOriginal passage.'); inventories.set(oldLibrary, ['School']);
  store.data.docfoo.queries.push({ id: 'historical', query: 'Old query', library: oldLibrary, scope: '', createdAt: 1, status: 'done', result: { answer: 'Old answer', citations: [{ file, line_start: 3, line_end: 3 }], figures: [], model: 'fixture' } }); await store.save();
  await docfoo.selectGraph('unrelated');
  const current = await docfoo.document(file), historical = await docfoo.source('historical', 0); assert.notEqual(current.studyId, historical.studyId); await save(historical);
  await docfoo.comments.send(historical.studyId); await until(() => !docfoo.busy);
  const result = docfoo.comments.state(historical.studyId).queries[0];
  assert.equal(result.library, oldLibrary); assert.equal(result.scope, 'School'); assert.equal(queryCalls(calls)[0].library, oldLibrary);
  assert.equal(store.data.docfoo.library, library); assert.equal(store.data.docfoo.scope, 'unrelated'); assert.match((await docfoo.source(result.id, 0)).markdown, /Historical/);
}));

test('comment IDs cannot authorize arbitrary roots, paths or graph overrides; source revisions and input limits are checked', () => fixture(async ({ docfoo, file, library, save }) => {
  assert.throws(() => docfoo.comments.state('../elsewhere'), /unavailable/); await assert.rejects(async () => await docfoo.comments.send({ library }), /unavailable/);
  const document = await docfoo.document(file), comment = (await save(document)).document.comments[0];
  await assert.rejects(async () => await docfoo.comments.save(document.studyId, { id: 'missing', question: 'Question' }), /no longer/);
  await assert.rejects(async () => await docfoo.comments.save(document.studyId, { question: 'x'.repeat(4001), anchor: comment.anchor, context: '' }), /4,000/);
  await assert.rejects(async () => await docfoo.comments.save(document.studyId, { question: 'Question', anchor: { ...comment.anchor, start: -1 }, context: '' }), /Select/);
  writeFileSync(path.join(library, 'resources', file), 'Changed document.');
  await assert.rejects(async () => await save(document), /document changed/);
  await docfoo.comments.save(document.studyId, { id: comment.id, question: 'Ask about the old quote', library: '/untrusted', scope: 'unrelated' });
  assert.equal(docfoo.comments.state(document.studyId).document.library, library);
}));

test('failed disk saves roll back comment additions, edits, deletions and sends without dropping replies', () => fixture(async ({ docfoo, store, save, file }) => {
  const document = await docfoo.document(file); await save(document); await docfoo.comments.send(document.studyId); await until(() => !docfoo.busy);
  const comment = docfoo.comments.state(document.studyId).document.comments[0], question = comment.question, queryId = comment.queryId, originalSave = store.writer.commit;
  store.writer.commit = () => { throw new Error('Disk write fixture failure'); };
  try {
    await assert.rejects(async () => await docfoo.comments.save(document.studyId, { id: comment.id, question: 'Unsaved edit' }), /Disk write/);
    assert.equal(comment.question, question); assert.equal(comment.status, 'done'); assert.equal(comment.queryId, queryId); assert.equal(docfoo.comments.state(document.studyId).queries.length, 1);
    await assert.rejects(async () => await docfoo.comments.remove(document.studyId, comment.id), /Disk write/); assert.equal(docfoo.comments.state(document.studyId).document.comments.length, 1);
    await assert.rejects(async () => await save(document, 'Unsaved addition'), /Disk write/); assert.equal(docfoo.comments.state(document.studyId).document.comments.length, 1);
  } finally { store.writer.commit = originalSave; }
  await docfoo.comments.save(document.studyId, { id: comment.id, question: 'Saved edit' });
  store.writer.commit = () => { throw new Error('Disk write fixture failure'); };
  try { await assert.rejects(async () => await docfoo.comments.send(document.studyId), /Disk write/); assert.equal(comment.status, 'draft'); assert.equal(docfoo.busy, false); }
  finally { store.writer.commit = originalSave; }
}));

test('global DocFoo Stop also prevents launching the rest of a study batch', () => fixture(async ({ docfoo, save, setAnswer, calls, file }) => {
  const document = await docfoo.document(file); await save(document, 'Active question'); await save(document, 'Never launched');
  setAnswer(async (_config, _args, options) => { await new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('DocFoo request stopped.')), { once: true })); return {}; });
  await docfoo.comments.send(document.studyId); await until(() => docfoo.comments.state(document.studyId).document.comments[0].status === 'running');
  docfoo.cancel(); await until(() => !docfoo.busy); assert.equal(queryCalls(calls).length, 1); assert.ok(docfoo.comments.state(document.studyId).document.comments.every(comment => comment.status === 'cancelled'));
}));

test('compatible managed study batches run at most three isolated queries, complete out of order, and exclude maintenance', () => fixture(async ({ docfoo, store, save, calls, file }) => {
  await docfoo.selectGraph('unrelated'); const document = await docfoo.document(file);
  for (let i = 1; i <= 6; i++) await save(document, `Question ${i}`);
  const releases = new Map(); let active = 0, peak = 0;
  const original = Reflect.get(docfoo, 'execute');
  Reflect.set(docfoo, 'execute', async (config, args, options) => {
    if (!args[1]?.startsWith('--query=')) { assert.equal(active, 0, 'maintenance/status overlapped query readers'); return original(config, args, options); }
    if (!args[1].includes('Act as a complementary study partner.')) return original(config, args, options);
    calls.push({ library: config.library, args, agent: config.env?.DOCFOO_AGENT_DIR }); active++; peak = Math.max(peak, active);
    const question = /User question:\n(Question \d)/.exec(args[1])[1];
    assert.ok(existsSync(config.env.DOCFOO_AGENT_DIR));
    const gate = new Promise((resolve, reject) => { releases.set(question, resolve); options.signal.addEventListener('abort', () => reject(new Error('DocFoo request stopped.')), { once: true }); });
    try { await gate; return { scope: 'School/book', answer_markdown: `Answer for ${question}`, model: 'fixture' }; }
    finally { active--; }
  });
  assert.equal(docfoo.snapshot().studyConcurrency, 3); assert.equal(docfoo.comments.state(document.studyId).concurrency, 3);
  await docfoo.comments.send(document.studyId); await until(() => active === 3);
  const index = docfoo.index('School/book'), chat = docfoo.query('Normal chat remains queued');
  assert.equal(queryCalls(calls).length, 3); assert.equal(new Set(queryCalls(calls).map(call => call.agent)).size, 3);
  assert.ok(!calls.some(call => call.args[0] === 'kg-settings')); assert.ok(!calls.some(call => call.args[1] === '--index'));
  releases.get('Question 2')(); await until(() => releases.has('Question 4'));
  const state = docfoo.comments.state(document.studyId); assert.equal(state.document.comments[0].status, 'running'); assert.equal(state.document.comments[1].status, 'done');
  assert.equal(state.queries.find(query => query.id === state.document.comments[1].queryId).result.answer, 'Answer for Question 2');
  releases.get('Question 1')(); releases.get('Question 3')(); await until(() => releases.has('Question 6'));
  for (const [question, release] of releases) if (!['Question 1', 'Question 2', 'Question 3'].includes(question)) release();
  await Promise.all([index, chat]); await until(() => !docfoo.busy);
  assert.equal(peak, 3); assert.equal(queryCalls(calls).length, 7); assert.ok(queryCalls(calls).every(call => !call.args.includes('--save')));
  assert.ok(queryCalls(calls).every(call => !existsSync(call.agent))); assert.ok(state.document.comments.every(comment => comment.status === 'done'));
  assert.equal(store.data.docfoo.scope, 'unrelated'); assert.equal(docfoo.messages().length, 2);
}, '0.1.4'));

test('older and unverified managed CLIs remain sequential without using the parallel settings preflight', async () => {
  for (const version of ['0.1.3', '0.1.4-beta']) await fixture(async ({ docfoo, save, setAnswer, calls, file }) => {
    const document = await docfoo.document(file); for (let i = 0; i < 4; i++) await save(document, `Question ${i}`);
    let active = 0, peak = 0;
    setAnswer(async () => { active++; peak = Math.max(peak, active); await new Promise(resolve => setTimeout(resolve, 10)); active--; return { scope: 'School/book', answer_markdown: 'Answer', model: 'fixture' }; });
    await docfoo.comments.send(document.studyId); await until(() => !docfoo.busy);
    assert.equal(docfoo.snapshot().studyConcurrency, 1); assert.equal(peak, 1); assert.ok(!calls.some(call => call.args[0] === 'kg-settings'));
  }, version);
});

test('Stop aborts all three active study readers, never launches pending questions, and drains before the next job', () => fixture(async ({ docfoo, save, setAnswer, calls, file }) => {
  const document = await docfoo.document(file); for (let i = 0; i < 6; i++) await save(document, `Question ${i}`);
  setAnswer(async (_config, _args, options) => {
    await new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('DocFoo request stopped.')), { once: true })); return {};
  });
  await docfoo.comments.send(document.studyId); await until(() => queryCalls(calls).length === 3);
  const index = docfoo.index('School/book'); docfoo.comments.cancel(document.studyId); await index; await until(() => !docfoo.busy);
  assert.equal(queryCalls(calls).length, 3); assert.ok(queryCalls(calls).every(call => call.signal.aborted && !existsSync(call.agent)));
  assert.ok(docfoo.comments.state(document.studyId).document.comments.every(comment => comment.status === 'cancelled'));
  assert.ok(calls.findIndex(call => call.args[1] === '--index') > calls.findIndex(call => call.args[1]?.startsWith('--query=')));
}, '0.1.4'));

test('legacy workspace settings migrate on one real query before the three-reader pool starts', () => fixture(async ({ docfoo, library, save, setAnswer, file, calls }) => {
  writeFileSync(path.join(library, 'kg-settings.json'), JSON.stringify({ seedPoolK: 21 }));
  const document = await docfoo.document(file); for (let i = 0; i < 5; i++) await save(document, `Question ${i}`);
  let active = 0, peak = 0, release;
  const first = new Promise(resolve => { release = resolve; });
  setAnswer(async (_config, args, options) => {
    active++; peak = Math.max(peak, active);
    try {
      if (args[1].includes('Question 0')) {
        writeFileSync(path.join(library, 'kg-settings.json'), JSON.stringify({ index: {}, query: { seedPoolK: 21 } }));
        await Promise.race([first, new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('Stopped')), { once: true }))]);
      } else await new Promise(resolve => setTimeout(resolve, 15));
      return { scope: 'School/book', answer_markdown: 'Answer', model: 'fixture' };
    } finally { active--; }
  });
  await docfoo.comments.send(document.studyId); await until(() => active === 1);
  assert.equal(queryCalls(calls).length, 1); assert.equal(docfoo.comments.state(document.studyId).document.concurrency, 1);
  release(); await until(() => !docfoo.busy); assert.equal(peak, 3); assert.equal(queryCalls(calls).length, 5); assert.equal(docfoo.comments.state(document.studyId).document.concurrency, 3);
}, '0.1.4'));

test('reply-read status is durable, does not mark drafts as read, and resets for edited/retried questions', () => fixture(async ({ docfoo, store, root, save, file }) => {
  const document = await docfoo.document(file), comment = (await save(document)).document.comments[0], before = store.revision;
  await docfoo.comments.markRead(document.studyId, comment.id); assert.equal(store.revision, before); assert.equal(docfooCommentIndicator(comment), 'draft');
  await docfoo.comments.send(document.studyId); await until(() => !docfoo.busy); assert.equal(docfooCommentIndicator(comment), 'unread');
  await docfoo.comments.markRead(document.studyId, comment.id); assert.equal(docfooCommentIndicator(comment), 'viewed');
  assert.equal(docfooCommentIndicator(new Store(root).data.docfoo.studyDocuments[0].comments[0]), 'viewed');
  await assert.rejects(async () => await docfoo.comments.markRead(document.studyId, 'unknown'), /no longer/);
  await docfoo.comments.save(document.studyId, { id: comment.id, question: 'A changed question' }); assert.equal(comment.readAt, undefined);
  await docfoo.comments.send(document.studyId); await until(() => !docfoo.busy); assert.equal(docfooCommentIndicator(comment), 'unread');
}));

test('comments and answers survive restart; interrupted work is retained without automatic replay', () => fixture(async ({ docfoo, store, root, save, file }) => {
  const document = await docfoo.document(file); await save(document); await docfoo.comments.send(document.studyId); await until(() => !docfoo.busy);
  const reopened = new Store(root), saved = reopened.data.docfoo.studyDocuments[0];
  assert.equal(saved.id, document.studyId); assert.equal(saved.comments[0].status, 'done'); assert.ok(reopened.data.docfoo.queries.find(query => query.id === saved.comments[0].queryId).result);
  await save(document, 'Interrupted pending question'); const pending = store.data.docfoo.studyDocuments[0].comments[1]; pending.status = 'queued'; await store.save();
  const interrupted = new Store(root).data.docfoo.studyDocuments[0].comments[1]; assert.equal(interrupted.status, 'interrupted'); assert.match(interrupted.error, /Send comments/);
  assert.ok(profileText(store.file).includes('Interrupted pending question')); assert.deepEqual(normalizeDocfooStudyDocuments([{ id: 'unsafe', library: root, file: '../x.md', comments: [] }]), []);
}));
