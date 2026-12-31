import { createWriteStream } from 'node:fs';
import { copyFile, lstat, mkdir, open as openFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32 } from 'node:zlib';
import { Worker } from 'node:worker_threads';
import { open, type ZipFile, type Entry } from 'yauzl';
import { docfooScope } from '../../shared/docfoo/docfoo.js';

export type DocfooImportKind = 'resource' | 'kg';
export interface DocfooArchive { kind: DocfooImportKind; name: string; content: string; }
const MAX_ENTRY = 512 * 1024 * 1024, MAX_TOTAL = 2 * 1024 * 1024 * 1024;
// DocFoo's schema-v8 store contract, including its read-time indexes/corpora.
export const DOCFOO_GRAPH_COLUMNS: Readonly<Record<string, string>> = {
  sections: 'row,title,topic,text,source_doc,start_line,end_line,content_hash,retry_pending,tokens',
  entities: 'node,entity_key,entity_slug,name,type,desc,tokens',
  entity_sections: 'node,section_row,ord', entity_docs: 'node,doc,ord', entity_name_terms: 'term,node,name_len',
  relations: 'rid,src,dst,rel,section_row,source_doc', section_entities: 'section_row,entity_key,ord',
  concepts: 'section_row,present,name,summary,terms,tokens', source_hashes: 'doc,hash', topics: 'topic,ord,section',
  section_locator_terms: 'term,section_row', locator_df: 'term,df', entity_df: 'term,df',
  entity_fts: 'tokens', section_fts: 'tokens', concept_fts: 'tokens',
};

export function importRelative(value: string): string {
  if (!value || value.length > 1000 || value.split('/').some(part => !part || part === '.' || part === '..' || /[<>:"\\|?*\x00-\x1f]/.test(part) || /[ .]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))
    throw new Error('Unsafe path in DocFoo ZIP.');
  return value;
}
interface ArchiveEntry { entry: Entry; name: string; directory: boolean; }
const housekeeping = (name: string) => name.split('/')[0] === '__MACOSX' || /(?:^|\/)(?:\.DS_Store|Thumbs\.db|desktop\.ini)$/.test(name);

async function entriesOf(archive: ZipFile): Promise<ArchiveEntry[]> {
  const entries: ArchiveEntry[] = [], seen = new Set<string>(), paths = new Map<string, { name: string; directory: boolean }>();
  let total = 0;
  await new Promise<void>((resolve, reject) => {
    archive.once('error', reject); archive.once('end', resolve);
    archive.on('entry', (entry: Entry) => {
      try {
        const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
        const directory = entry.fileName.endsWith('/') || mode === 0o040000 || !!(entry.externalFileAttributes & 0x10);
        const name = importRelative(entry.fileName.endsWith('/') ? entry.fileName.slice(0, -1) : entry.fileName), key = name.toLowerCase();
        if (seen.size >= 4096) throw new Error('DocFoo ZIP exceeds the 4,096 entry limit.');
        if (seen.has(key) || entry.isEncrypted() || mode !== 0 && mode !== (directory ? 0o040000 : 0o100000)) throw new Error('DocFoo ZIP contains duplicate, linked or encrypted entries.');
        seen.add(key); total += entry.uncompressedSize;
        if (entry.uncompressedSize > MAX_ENTRY || total > MAX_TOTAL || entry.uncompressedSize > 8 * 1024 * 1024 && entry.uncompressedSize / Math.max(1, entry.compressedSize) > 1000) throw new Error('DocFoo ZIP exceeds safe expansion limits.');
        if (directory && entry.uncompressedSize !== 0) throw new Error('Invalid directory entry in DocFoo ZIP.');
        const parts = name.split('/');
        for (let index = 1; index <= parts.length; index++) {
          const prefix = parts.slice(0, index).join('/'), isDirectory = index < parts.length || directory, existing = paths.get(prefix.toLowerCase());
          if (existing && (existing.name !== prefix || existing.directory !== isDirectory)) throw new Error('DocFoo ZIP contains conflicting file or folder paths.');
          paths.set(prefix.toLowerCase(), { name: prefix, directory: isDirectory });
        }
        entries.push({ entry, name, directory }); archive.readEntry();
      } catch (error) { reject(error); }
    });
    archive.readEntry();
  });
  return entries;
}

async function unpackEntry(archive: ZipFile, item: ArchiveEntry, destination: string): Promise<void> {
  const output = path.join(destination, ...item.name.split('/'));
  if (item.directory) { await mkdir(output, { recursive: true }); return; }
  await mkdir(path.dirname(output), { recursive: true });
  const source = await new Promise<NodeJS.ReadableStream>((yes, no) => archive.openReadStream(item.entry, (error, stream) => error || !stream ? no(error ?? new Error('Cannot read ZIP entry.')) : yes(stream)));
  let actual = 0, checksum = 0;
  const meter = new Transform({ transform(chunk: Buffer, _encoding, done) {
    actual += chunk.length; checksum = crc32(chunk, checksum);
    done(actual > item.entry.uncompressedSize ? new Error('DocFoo ZIP exceeds its declared size.') : null, chunk);
  } });
  await pipeline(source, meter, createWriteStream(output, { flags: 'wx', mode: 0o600 }));
  if (actual !== item.entry.uncompressedSize || checksum !== item.entry.crc32) throw new Error('DocFoo ZIP contains a corrupt or truncated file.');
}

export async function extractDocfooArchive(input: string, destination: string, kind: DocfooImportKind): Promise<DocfooArchive> {
  if (kind !== 'resource' && kind !== 'kg') throw new Error('Choose a collection or graph ZIP.');
  const info = await lstat(input);
  if (!info.isFile() || !/\.zip$/i.test(input) || info.size > MAX_TOTAL) throw new Error('Choose a DocFoo ZIP up to 2 GB.');
  const archive = await new Promise<ZipFile>((resolve, reject) => open(input, { lazyEntries: true, autoClose: false, strictFileNames: true, validateEntrySizes: true }, (error, zip) => error || !zip ? reject(error ?? new Error('Invalid ZIP.')) : resolve(zip)));
  try {
    const entries = await entriesOf(archive), useful = entries.filter(item => !housekeeping(item.name)), files = useful.filter(item => !item.directory);
    if (!files.length) throw new Error('This ZIP contains no documents or graph database.');
    const roots = new Set(useful.map(item => item.name.split('/')[0]!));
    const wrapper = roots.size === 1 && files.every(item => item.name.includes('/')) ? [...roots][0]! : '';
    const name = (wrapper || path.basename(input).replace(/\.zip$/i, '')).trim() || 'Collection';
    const manifestPath = wrapper ? `${wrapper}/manifest.json` : 'manifest.json';
    const manifest = files.find(item => item.name === manifestPath);
    if (manifest && manifest.entry.uncompressedSize > 1024 * 1024) throw new Error('DocFoo ZIP manifest is too large.');
    const incoming = path.join(destination, 'incoming'); await mkdir(incoming);
    if (manifest) {
      await unpackEntry(archive, manifest, incoming);
      const raw: unknown = JSON.parse(await readFile(path.join(incoming, manifestPath), 'utf8'));
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid DocFoo ZIP manifest.');
      const data = raw as Record<string, unknown>;
      if (data.app !== 'docfoo' || data.kind !== kind) throw new Error(`This is not a DocFoo ${kind === 'kg' ? 'graph' : 'collection'} ZIP. Use the other import button if appropriate.`);
      if (data.rel !== undefined) { const scope = docfooScope(data.rel); if (scope) importRelative(scope); }
    }
    let graph: ArchiveEntry | undefined;
    if (kind === 'resource') {
      if (!files.some(item => /\.(md|markdown)$/i.test(item.name))) throw new Error('No scanned Markdown documents were found. Import the scanned collection folder, or use Add documents to scan PDFs and images.');
    } else {
      if (files.some(item => /(?:^|\/)graph\.json$/i.test(item.name))) throw new Error('This ZIP uses the old JSON graph format. Ask its author to rebuild it with current DocFoo.');
      const graphs = files.filter(item => /\.sqlite$/i.test(item.name));
      if (graphs.length !== 1) throw new Error('A graph ZIP must contain exactly one SQLite graph for the entire collection, not separate graphs for each book.');
      graph = graphs[0]!;
      const graphFiles = new Set([graph.name, ...['-wal', '-shm', '-journal'].map(suffix => graph!.name + suffix), manifestPath]);
      if (files.some(item => !graphFiles.has(item.name))) throw new Error('Unexpected file in graph ZIP. Choose the ZIP containing one graph database and its optional SQLite sidecars.');
    }
    for (const item of useful) if (item !== manifest) await unpackEntry(archive, item, incoming);
    if (manifest) await rm(path.join(incoming, manifestPath));
    const content = wrapper ? `incoming/${wrapper}` : 'incoming';
    if (graph) {
      const graphName = graph.name;
      await snapshotGraph(path.join(incoming, graphName), path.join(destination, 'graph.sqlite'),
        files.find(item => item.name === graphName + '-wal')?.entry.uncompressedSize ?? 0,
        files.find(item => item.name === graphName + '-journal')?.entry.uncompressedSize ?? 0);
    }
    return { kind, name, content };
  } finally { archive.close(); }
}

async function validateGraph(db: import('node:sqlite').DatabaseSync): Promise<void> {
  db.exec('PRAGMA trusted_schema=OFF');
  if (db.prepare("SELECT value FROM meta WHERE key='schema_version'").get()?.value !== '8') throw new Error('Unsupported graph version. Ask its author to export a current DocFoo graph.');
  if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') throw new Error('Graph integrity check failed.');
  for (const [table, columns] of Object.entries(DOCFOO_GRAPH_COLUMNS)) {
    const definition = db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?").get(table)?.sql;
    if (typeof definition !== 'string' || table.endsWith('_fts') && !/\bUSING\s+fts5\s*\(/i.test(definition)) throw new Error(`Invalid graph store: missing ${table}.`);
    db.prepare(`SELECT ${columns} FROM ${table} LIMIT 0`).all();
  }
  if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Graph contains broken references.');
  for (const row of db.prepare('SELECT DISTINCT source_doc AS doc FROM sections UNION SELECT doc FROM entity_docs UNION SELECT doc FROM source_hashes UNION SELECT source_doc AS doc FROM relations WHERE source_doc IS NOT NULL').iterate()) {
    if (row.doc === '') continue;
    if (typeof row.doc !== 'string') throw new Error('Invalid graph source path.');
    importRelative(row.doc);
  }
}

async function snapshotGraph(file: string, output: string, walSize: number, journalSize: number): Promise<void> {
  const { DatabaseSync, backup } = await import('node:sqlite');
  if (journalSize) throw new Error('This graph has an unfinished SQLite rollback journal. Close DocFoo and ZIP the graph folder again.');
  await rm(file + '-shm', { force: true });
  if (walSize) {
    const handle = await openFile(file + '-wal', 'r'), header = Buffer.alloc(32);
    try { await handle.read(header, 0, header.length, 0); } finally { await handle.close(); }
    const magic = header.readUInt32BE(0), pageSize = header.readUInt32BE(8), size = walSize;
    if (size < 32 || ![0x377f0682, 0x377f0683].includes(magic) || pageSize < 512 || pageSize > 65536 || (pageSize & (pageSize - 1)) !== 0 || (size - 32) % (pageSize + 24) !== 0) throw new Error('The graph SQLite WAL is incomplete or invalid. Close DocFoo and ZIP the graph folder again.');
  }
  const db = new DatabaseSync(file, { readOnly: true, allowExtension: false });
  try {
    await validateGraph(db);
    const pages = Number(db.prepare('PRAGMA page_count').get()?.page_count), pageSize = Number(db.prepare('PRAGMA page_size').get()?.page_size);
    if (pages * pageSize > MAX_ENTRY) throw new Error('Graph snapshot exceeds the 512 MB limit.');
    if (walSize) await backup(db, output);
    else await copyFile(file, output);
  } finally { db.close(); }
  if (walSize) {
    const snapshot = new DatabaseSync(output, { allowExtension: false });
    try { snapshot.exec('PRAGMA trusted_schema=OFF; PRAGMA journal_mode=DELETE'); await validateGraph(snapshot); }
    finally { snapshot.close(); }
  }
}

export async function stageDocfooArchive(input: string, destination: string, kind: DocfooImportKind, signal: AbortSignal): Promise<DocfooArchive> {
  if (signal.aborted) throw new Error('DocFoo import stopped. Nothing was imported.');
  const worker = new Worker(new URL('./docfoo-import-worker.js', import.meta.url), { workerData: { input, destination, kind } });
  let abort = () => {}, timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<DocfooArchive>((resolve, reject) => {
      abort = () => reject(new Error('DocFoo import stopped. Nothing was imported.'));
      signal.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => reject(new Error('DocFoo import timed out. Nothing was imported.')), 10 * 60_000);
      worker.once('error', reject);
      worker.once('exit', () => reject(new Error('DocFoo import worker stopped before completing.')));
      worker.once('message', (result: { archive?: DocfooArchive; error?: string }) => result.error || !result.archive ? reject(new Error(result.error ?? 'Invalid DocFoo ZIP.')) : resolve(result.archive));
      if (signal.aborted) abort();
    });
  } finally { clearTimeout(timer); signal.removeEventListener('abort', abort); await worker.terminate(); }
}
