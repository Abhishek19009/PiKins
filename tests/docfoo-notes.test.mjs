import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store, closeStores } from './profile-fixture.mjs';
import { Docfoo } from '../dist/main/docfoo/docfoo.js';
import { docfooTextAnchor } from '../dist/shared/docfoo/docfoo-comments.js';
import { nativeDocfooNoteAnchor, resolveDocfooNote } from '../dist/shared/docfoo/docfoo-notes.js';
import { docfooNoteImageFiles } from '../dist/main/docfoo/docfoo-notes.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5V8AAAAASUVORK5CYII=', 'base64');
const upload = { name: 'Remember this.png', data: png.toString('base64') };
async function fixture(run) {
  const root = mkdtempSync(path.join(tmpdir(), 'docfoo-notes-')), library = path.join(root, 'library'), file = 'School/book/content.md';
  mkdirSync(path.join(library, 'resources/School/book'), { recursive: true });
  const markdown = '# Book\n\nA selected passage with **formatting**.\n\nOther context.';
  const sourceFile = path.join(library, 'resources', file); writeFileSync(sourceFile, markdown);
  const store = new Store(root); Object.assign(store.data.docfoo, { executable: process.execPath, library }); await store.save();
  const calls = [], docfoo = new Docfoo(store, () => {}, async (_config, args) => { calls.push(args); throw new Error('Notes must not invoke the CLI or a model.'); });
  const source = await docfoo.document(file), text = 'Book\n\nA selected passage with formatting.\n\nOther context.', start = text.indexOf('selected');
  const anchor = docfooTextAnchor(text, start, start + 'selected passage'.length, source.revision);
  const nativeFile = path.join(library, 'notes.json');
  const save = (input = {}) => docfoo.notes.save(source.studyId, { text: 'Revisit this later.', anchor, sourceLine: 3, imagePaths: [], files: [], ...input });
  const map = () => JSON.parse(readFileSync(nativeFile, 'utf8'));
  try { await run({ root, library, file, store, docfoo, source, anchor, text, markdown, sourceFile, nativeFile, calls, save, map }); }
  finally { await docfoo.shutdown(); await closeStores(root); rmSync(root, { recursive: true, force: true }); }
}

test('native passage notes persist without queries, profile copies, Markdown changes or a selected graph', () => fixture(async ({ docfoo, source, save, map, file, sourceFile, markdown, calls, store, nativeFile }) => {
  assert.deepEqual(docfoo.notes.state(source.studyId), { notes: [] });
  const state = await save(), note = state.notes[0], native = map()[file][0];
  assert.equal(native.type, 'NOTE'); assert.equal(native.filePath, file); assert.equal(native.text, 'Revisit this later.'); assert.equal(native.originalText, 'selected passage');
  assert.equal(native.created, native.updated); assert.equal(native.sourceLine, 3);
  assert.deepEqual(native.anchor, { startLine: 2, startCol: 2, endLine: 2, endCol: 18 });
  assert.ok(native.piKins.textAnchor); assert.ok(note.version); assert.equal(note.id, native.id);
  assert.equal(readFileSync(sourceFile, 'utf8'), markdown); assert.deepEqual(calls, []); assert.deepEqual(store.data.docfoo.queries, []); assert.equal(store.data.docfoo.scope, null);
  assert.deepEqual(docfoo.comments.state(source.studyId).document.comments, []);
  assert.ok(!JSON.stringify(store.data).includes('Revisit this later.'));
  await docfoo.clear(); assert.equal(docfoo.notes.state(source.studyId).notes[0].text, native.text);
  const restarted = new Docfoo(store, () => {}, async () => { throw new Error('No model'); });
  try { const reopened = await restarted.document(file); assert.equal(restarted.notes.state(reopened.studyId).notes[0].id, note.id); }
  finally { await restarted.shutdown(); }
  assert.ok(readFileSync(nativeFile, 'utf8').endsWith('\n'));
}));

test('existing native notes are visible and edits preserve creation, anchors, extra fields and all other entries', () => fixture(async ({ docfoo, source, nativeFile, file, save, map }) => {
  const original = { id: 'ann-1', type: 'NOTE', text: 'Native note', originalText: 'selected passage', created: 123, sourceLine: 3, anchor: { startLine: 2, startCol: 2, endLine: 2, endCol: 18 }, color: 'blue', custom: { keep: ['all', 'fields'] }, piKins: { foreign: true }, images: [] };
  const foreign = { id: 'highlight-1', type: 'HIGHLIGHT', text: 'Not a note', other: 1 }, malformed = { preserved: true };
  writeFileSync(nativeFile, JSON.stringify({ [file]: [original, foreign, malformed, { id: 'general', text: 'Existing document note' }], 'Other/content.md': [{ id: 'other', text: 'Untouched' }], extraNativeData: { keep: true } }));
  const state = docfoo.notes.state(source.studyId); assert.deepEqual(state.notes.map(note => note.id), ['ann-1', 'general']);
  const note = state.notes[0];
  await save({ id: note.id, version: note.version, text: 'Edited here', anchor: undefined });
  const saved = map()[file][0];
  assert.equal(saved.created, 123); assert.deepEqual(saved.anchor, original.anchor); assert.deepEqual(saved.custom, original.custom); assert.deepEqual(saved.piKins, original.piKins); assert.equal(saved.color, 'blue');
  assert.deepEqual(map()[file].slice(1), [foreign, malformed, { id: 'general', text: 'Existing document note' }]);
  assert.deepEqual(map()['Other/content.md'], [{ id: 'other', text: 'Untouched' }]); assert.deepEqual(map().extraNativeData, { keep: true });
  await assert.rejects(save({ id: 'highlight-1', text: 'Do not edit this type' }), /no longer exists/);
}));

test('formatting/math use rendered-text coordinates without inventing native Markdown ranges', () => {
  assert.deepEqual(nativeDocfooNoteAnchor('# Heading\n\nSome plain text.', 'plain text'), { startLine: 2, startCol: 5, endLine: 2, endCol: 15 });
  assert.equal(nativeDocfooNoteAnchor('**formatted** text', 'formatted text'), undefined);
  assert.equal(nativeDocfooNoteAnchor('same same', 'same'), undefined);
  const revision = 'a'.repeat(64), text = 'Repeated quote. Other context.', anchor = docfooTextAnchor(text, 0, 14, revision);
  assert.deepEqual(resolveDocfooNote(text, revision, { originalText: anchor.text, textAnchor: anchor }), { start: 0, end: 14 });
  assert.deepEqual(resolveDocfooNote('New. ' + text, 'b'.repeat(64), { originalText: anchor.text, textAnchor: anchor }), { start: 5, end: 19 });
  assert.equal(resolveDocfooNote('Repeated quote. Repeated quote.', 'b'.repeat(64), { originalText: anchor.text, textAnchor: anchor }), undefined);
  assert.equal(resolveDocfooNote('native native', revision, { originalText: 'native' }), undefined);
  assert.deepEqual(resolveDocfooNote('unique native', revision, { originalText: 'native' }), { start: 7, end: 13 });
  assert.equal(resolveDocfooNote('Book', revision, { originalText: '' }), undefined);
  assert.deepEqual(resolveDocfooNote(text, revision, { originalText: 'Other context.', textAnchor: anchor }), { start: 16, end: 30 });
});

test('image-only notes copy validated images into the native workspace and require note-bound reads', () => fixture(async ({ docfoo, source, save, map, file, library, store }) => {
  const inspection = docfoo.notes.inspectImages(source.studyId, [upload]); assert.equal(inspection[0].mimeType, 'image/png'); assert.equal(inspection[0].bytes, png.length);
  assert.ok(!existsSync(path.join(library, 'notes-images')));
  const state = await save({ text: '', files: [upload] }), note = state.notes[0], relative = note.images[0].path;
  assert.match(relative, /^notes-images\/pikins-[a-f0-9-]+\.png$/); assert.deepEqual(readFileSync(path.join(library, relative)), png);
  assert.equal(map()[file][0].images[0].path, relative); assert.deepEqual(Buffer.from(docfoo.notes.image(source.studyId, note.id, relative).data, 'base64'), png);
  assert.throws(() => docfoo.notes.image(source.studyId, 'another-note', relative), /not attached/);
  assert.throws(() => docfoo.notes.image(source.studyId, note.id, 'resources/School/book/content.md'), /not attached/);
  const second = (await save({ text: 'Another note' })).notes.at(-1);
  assert.throws(() => docfoo.notes.image(source.studyId, second.id, relative), /not attached/);
  assert.equal(store.data.docfoo.queries.length, 0);
  const restarted = new Docfoo(store, () => {}, async () => ({}));
  try { const reopened = await restarted.document(file); assert.equal(restarted.notes.state(reopened.studyId).notes[0].images[0].path, relative); assert.equal(restarted.notes.image(reopened.studyId, note.id, relative).mimeType, 'image/png'); }
  finally { await restarted.shutdown(); }
  await docfoo.notes.remove(source.studyId, note.id, note.version); assert.ok(!existsSync(path.join(library, relative))); assert.equal(docfoo.notes.state(source.studyId).notes.length, 1);
}));

test('image edits retain native image metadata, remove only unused owned copies, and preserve legacy/shared images', () => fixture(async ({ docfoo, source, save, map, file, nativeFile, library }) => {
  const state = await save({ files: [upload] }), note = state.notes[0], relative = note.images[0].path;
  const native = map(); native[file][0].images[0].caption = 'Keep metadata'; native['Other/content.md'] = [{ id: 'shared', type: 'NOTE', text: 'Uses shared image', images: [{ path: relative }] }];
  const legacy = 'notes-images/legacy.png'; writeFileSync(path.join(library, legacy), png); native[file][0].images.push({ path: legacy, caption: 'Legacy caption' }); writeFileSync(nativeFile, JSON.stringify(native));
  const fresh = docfoo.notes.state(source.studyId).notes[0];
  const changed = (await save({ id: note.id, version: fresh.version, text: 'Edited', imagePaths: [relative, legacy] })).notes[0];
  assert.equal(map()[file][0].images[0].caption, 'Keep metadata'); assert.equal(map()[file][0].images[1].caption, 'Legacy caption');
  await docfoo.notes.remove(source.studyId, changed.id, changed.version);
  assert.ok(existsSync(path.join(library, relative))); assert.ok(existsSync(path.join(library, legacy))); assert.equal(map()['Other/content.md'][0].text, 'Uses shared image');
}));

test('fresh-file merges retain external changes and stale edit/delete tokens never overwrite them', () => fixture(async ({ docfoo, source, save, map, file, nativeFile }) => {
  const note = (await save()).notes[0], native = map();
  native['External/content.md'] = [{ id: 'other', type: 'NOTE', text: 'Saved elsewhere' }]; writeFileSync(nativeFile, JSON.stringify(native));
  await save({ id: note.id, version: note.version, text: 'Our edit' }); assert.equal(map()['External/content.md'][0].text, 'Saved elsewhere');
  const beforeExternal = docfoo.notes.state(source.studyId).notes[0], externallyEdited = map(); externallyEdited[file][0].text = 'External edit'; writeFileSync(nativeFile, JSON.stringify(externallyEdited));
  await assert.rejects(save({ id: note.id, version: beforeExternal.version, text: 'Stale overwrite' }), /changed in another application/);
  await assert.rejects(docfoo.notes.remove(source.studyId, note.id, beforeExternal.version), /changed in another application/);
  assert.equal(map()[file][0].text, 'External edit');
}));

test('invalid native data is reported without replacing, dropping, or normalizing it', () => fixture(async ({ docfoo, source, save, nativeFile, file }) => {
  for (const raw of ['not JSON', '[]', JSON.stringify({ [file]: { incompatible: true } })]) {
    writeFileSync(nativeFile, raw); assert.throws(() => docfoo.notes.state(source.studyId)); await assert.rejects(save({ files: [upload] })); assert.equal(readFileSync(nativeFile, 'utf8'), raw);
  }
}));

test('passage-only creation rejects invalid/stale identities, while existing notes survive source and library changes', () => fixture(async ({ docfoo, source, save, library, root, file, store, sourceFile }) => {
  const note = (await save()).notes[0];
  await assert.rejects(save({ anchor: undefined }), /Select text/);
  await assert.rejects(docfoo.notes.save('unknown', { text: 'x' }), /unavailable/);
  writeFileSync(sourceFile, '# Changed\n\nNo old passage.'); await assert.rejects(save(), /source changed/);
  assert.equal(docfoo.notes.state(source.studyId).notes[0].originalText, 'selected passage');
  const anotherLibrary = path.join(root, 'new-library'); mkdirSync(path.join(anotherLibrary, 'resources/School/book'), { recursive: true }); writeFileSync(path.join(anotherLibrary, 'resources', file), '# Other book'); store.data.docfoo.library = anotherLibrary;
  await save({ id: note.id, version: note.version, text: 'Keep old library note' });
  assert.equal(JSON.parse(readFileSync(path.join(library, 'notes.json'), 'utf8'))[file][0].text, 'Keep old library note'); assert.ok(!existsSync(path.join(anotherLibrary, 'notes.json')));
}));

test('note and image size/type/count checks are independent of text-only comments', () => fixture(async ({ save, nativeFile, docfoo, source, file }) => {
  await assert.rejects(save({ text: 'x'.repeat(20_001) }), /20,000/); await assert.rejects(save({ text: '' }), /text or attach/);
  await assert.rejects(save({ files: Array(17).fill(upload) }), /16/);
  await assert.rejects(save({ imagePaths: ['notes-images/foreign.png'] }), /already attached/);
  await assert.rejects(save({ files: [{ name: 'x.svg', data: Buffer.from('<svg/>').toString('base64') }] }), /PNG, JPEG, or WebP/);
  assert.throws(() => docfooNoteImageFiles([{ name: 'bad.png', data: '!not-base64!' }]), /Invalid/);
  const huge = Buffer.from(png); huge.writeUInt32BE(16001, 16); assert.throws(() => docfooNoteImageFiles([{ name: 'huge.png', data: huge.toString('base64') }]), /dimensions/);
  writeFileSync(nativeFile, JSON.stringify({ [file]: [{ id: 'native-large', type: 'NOTE', text: 'existing', images: [{ path: 'notes-images/missing.png', bytes: 64_000_000 }] }] }));
  const note = docfoo.notes.state(source.studyId).notes[0]; await assert.rejects(save({ id: note.id, version: note.version, imagePaths: note.images.map(image => image.path), files: [upload] }), /64 MB/);
  assert.equal(docfoo.comments.state(source.studyId).document.comments.length, 0);
}));

test('native notes and image symlinks cannot expose or modify files outside their workspace', () => fixture(async ({ root, library, nativeFile, docfoo, source, file, save }) => {
  const outside = path.join(root, 'outside'); mkdirSync(outside); writeFileSync(path.join(outside, 'secret.png'), png);
  symlinkSync(outside, path.join(library, 'notes-images'), process.platform === 'win32' ? 'junction' : 'dir');
  writeFileSync(nativeFile, JSON.stringify({ [file]: [{ id: 'linked', type: 'NOTE', text: 'link', images: [{ path: 'notes-images/secret.png' }] }, { id: 'traversal', type: 'NOTE', text: 'escape', images: [{ path: '../outside/secret.png' }] }] }));
  assert.throws(() => docfoo.notes.image(source.studyId, 'linked', 'notes-images/secret.png'), /symbolic links/);
  assert.throws(() => docfoo.notes.image(source.studyId, 'traversal', '../outside/secret.png'), /notes-images/);
  await assert.rejects(save({ files: [upload] }), /symbolic links/); assert.deepEqual(readFileSync(path.join(outside, 'secret.png')), png); assert.equal(readdirSync(outside).length, 1);
  rmSync(path.join(library, 'notes-images')); rmSync(nativeFile);
  symlinkSync(outside, nativeFile, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => docfoo.notes.state(source.studyId), /symbolic links/); await assert.rejects(save(), /symbolic links/);
}));

test('a failed atomic note commit cleans up new image copies and leaves the original native file intact', () => fixture(async ({ nativeFile, library, save }) => {
  const original = JSON.stringify({ padding: 'x'.repeat(32 * 1024 * 1024 - 200) }); writeFileSync(nativeFile, original);
  await assert.rejects(save({ text: 'A'.repeat(1000), files: [upload] }), /32 MB storage/);
  assert.equal(readFileSync(nativeFile, 'utf8'), original); assert.deepEqual(readdirSync(path.join(library, 'notes-images')), []);
  assert.ok(!readdirSync(library).some(name => /^notes\.json\..*\.tmp$/.test(name)));
}));
