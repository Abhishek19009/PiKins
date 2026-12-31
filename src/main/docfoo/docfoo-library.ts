import { opendir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { docfooScope, type DocfooCollection, type DocfooResourceNode } from '../../shared/docfoo/docfoo.js';

const MAX_NODES = 10_000, MAX_ENTRIES = 100_000, MAX_DEPTH = 64;
const disappeared = (error: unknown) => ['ENOENT', 'ENOTDIR', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '');
const order = (a: DocfooResourceNode, b: DocfooResourceNode) => a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'folder' ? -1 : 1;

export async function readDocfooLibrary(library: string, collections?: Record<string, DocfooCollection>, io = { opendir, realpath }): Promise<DocfooResourceNode[]> {
  const root = await io.realpath(path.join(library, 'resources'));
  let nodes = 0, entries = 0;
  const walk = async (directory: string, parent = '', depth = 0): Promise<DocfooResourceNode[]> => {
    if (depth > MAX_DEPTH) throw new Error('DocFoo library listing exceeds the 64 level browser limit.');
    const result: DocfooResourceNode[] = [];
    try {
      for await (const entry of await io.opendir(directory)) {
        if (++entries > MAX_ENTRIES) throw new Error('DocFoo library listing exceeds the 100,000 filesystem entry browser limit.');
        if (entry.name.startsWith('.') || entry.isSymbolicLink() || parent && entry.name.toLowerCase() === 'assets') continue;
        if (!entry.isDirectory() && !(entry.isFile() && /\.(md|markdown)$/i.test(entry.name))) continue;
        const relative = parent ? `${parent}/${entry.name}` : entry.name;
        try { if (docfooScope(relative) !== relative) continue; } catch { continue; }
        if (++nodes > MAX_NODES) throw new Error('DocFoo library listing exceeds the 10,000 entry browser limit.');
        const target = path.join(directory, entry.name);
        try {
          if (await io.realpath(target) !== target) continue;
          if (entry.isDirectory()) {
            const children = await walk(target, relative, depth + 1);
            result.push({ kind: 'folder', path: relative, name: collections && Object.hasOwn(collections, relative) ? collections[relative]!.name : entry.name, children });
          } else result.push({ kind: 'document', path: relative, name: entry.name });
        } catch (error) { if (!disappeared(error)) throw error; }
      }
    } catch (error) { if (!parent || !disappeared(error)) throw error; }
    return result.sort(order);
  };
  return walk(root);
}
