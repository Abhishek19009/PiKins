import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readDocfooLibrary } from '../dist/main/docfoo/docfoo-library.js';

async function fixture(run) {
  const library = realpathSync(mkdtempSync(path.join(tmpdir(), 'pikins-library-'))), resources = path.join(library, 'resources');
  mkdirSync(resources);
  try { await run({ library, resources }); } finally { rmSync(library, { recursive: true, force: true }); }
}
const file = (root, name, text = '# Source') => { const target = path.join(root, name); mkdirSync(path.dirname(target), { recursive: true }); writeFileSync(target, text); };

test('local inventory preserves labels, empty folders, nesting, Markdown extensions and folder-first ordering', () => fixture(async ({ library, resources }) => {
  file(resources, 'Books/Zebra.md'); file(resources, 'Books/alpha.MARKDOWN'); file(resources, 'Books/Nested/content.md'); file(resources, 'loose.md');
  mkdirSync(path.join(resources, 'Empty'));
  assert.deepEqual(await readDocfooLibrary(library, { Books: { name: 'My books 日本語' } }), [
    { kind: 'folder', path: 'Empty', name: 'Empty', children: [] },
    { kind: 'folder', path: 'Books', name: 'My books 日本語', children: [
      { kind: 'folder', path: 'Books/Nested', name: 'Nested', children: [{ kind: 'document', path: 'Books/Nested/content.md', name: 'content.md' }] },
      { kind: 'document', path: 'Books/alpha.MARKDOWN', name: 'alpha.MARKDOWN' },
      { kind: 'document', path: 'Books/Zebra.md', name: 'Zebra.md' },
    ] },
    { kind: 'document', path: 'loose.md', name: 'loose.md' },
  ]);
}));

test('inventory ignores hidden/cache/crop files and rereads additions and deletions without reading file contents', () => fixture(async ({ library, resources }) => {
  file(resources, 'Book/content.md'); file(resources, 'Book/assets/crop.png'); file(resources, 'Book/assets/ignored.md');
  file(resources, 'Book/ocr_cache.jsonl'); file(resources, '.import-staging/unfinished.md'); file(resources, 'Book/.private.md');
  assert.deepEqual(await readDocfooLibrary(library), [{ kind: 'folder', path: 'Book', name: 'Book', children: [{ kind: 'document', path: 'Book/content.md', name: 'content.md' }] }]);
  file(resources, 'Book/new.md'); rmSync(path.join(resources, 'Book/content.md'));
  assert.deepEqual((await readDocfooLibrary(library))[0].children.map(item => item.path), ['Book/new.md']);
}));

test('inventory omits external links, internal aliases and cycles', () => fixture(async ({ library, resources }) => {
  file(resources, 'Book/content.md'); file(library, 'Outside/secret.md');
  try {
    symlinkSync(path.join(library, 'Outside'), path.join(resources, 'External'), 'junction');
    symlinkSync(path.join(resources, 'Book'), path.join(resources, 'Alias'), 'junction');
    symlinkSync(resources, path.join(resources, 'Book/Loop'), 'junction');
  } catch (error) { if (error.code !== 'EPERM') throw error; }
  assert.deepEqual(await readDocfooLibrary(library), [{ kind: 'folder', path: 'Book', name: 'Book', children: [{ kind: 'document', path: 'Book/content.md', name: 'content.md' }] }]);
}));

const entry = (name, directory = false) => ({ name, isDirectory: () => directory, isFile: () => !directory, isSymbolicLink: () => false });
const io = entries => ({ realpath: async target => path.resolve(target), opendir: async directory => entries(directory) });
const virtual = path.resolve(tmpdir(), 'virtual-docfoo-library');

test('node, filesystem-entry and depth limits stop traversal rather than publishing an incomplete listing', async () => {
  await assert.rejects(readDocfooLibrary(virtual, undefined, io(async function* () { for (let i = 0; i <= 10_000; i++) yield entry(`${i}.md`); })), /10,000 entry browser limit/);
  await assert.rejects(readDocfooLibrary(virtual, undefined, io(async function* () { for (let i = 0; i <= 100_000; i++) yield entry(`${i}.png`); })), /100,000 filesystem entry browser limit/);
  await assert.rejects(readDocfooLibrary(virtual, undefined, io(async function* () { yield entry('x', true); })), /64 level browser limit/);
});

test('missing roots and permission failures remain visible; files disappearing mid-walk are omitted', async () => {
  const denied = Object.assign(new Error('Folder access denied'), { code: 'EACCES' });
  await assert.rejects(readDocfooLibrary(virtual, undefined, io(async function* () { throw denied; })), /Folder access denied/);
  const fake = io(async function* () { yield entry('gone.md'); yield entry('kept.md'); });
  fake.realpath = async target => { if (target.endsWith('gone.md')) throw Object.assign(new Error('Gone'), { code: 'ENOENT' }); return path.resolve(target); };
  assert.deepEqual(await readDocfooLibrary(virtual, undefined, fake), [{ kind: 'document', path: 'kept.md', name: 'kept.md' }]);
  await fixture(async ({ library, resources }) => { rmSync(resources, { recursive: true }); await assert.rejects(readDocfooLibrary(library), { code: 'ENOENT' }); });
});
