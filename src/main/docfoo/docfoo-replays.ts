import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseDocfooReplay, parseReplayArtifact, replayQueryId, REPLAY_LIMITS, validReplayRef, type DocfooReplay, type DocfooReplayRef } from '../../shared/docfoo/docfoo-replay.js';
import type { DocfooQuery } from '../../shared/docfoo/docfoo.js';
import { redactSecrets } from '../security/redact.js';

export const replayRelative = (id: string): string => {
  if (!replayQueryId(id)) throw new Error('Invalid DocFoo replay query id.');
  return `docfoo-replays/${id}.json`;
};
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
function directory(root: string, create = false): string {
  const dir = path.join(root, 'docfoo-replays');
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('DocFoo replay folder cannot be linked.');
  return dir;
}
export function verifyReplayBytes(bytes: Buffer, query: DocfooQuery): DocfooReplay {
  const ref = query.replay;
  if (!validReplayRef(ref) || bytes.length > REPLAY_LIMITS.bytes || bytes.length !== ref.bytes || hash(bytes) !== ref.sha256) throw new Error('DocFoo graph replay is missing or corrupt.');
  const artifact = parseReplayArtifact(JSON.parse(bytes.toString('utf8')), query.id, query.scope), replay = artifact.replay;
  if (replay.nodes.length !== ref.nodes || replay.edges.length !== ref.edges || replay.frames.length !== ref.frames) throw new Error('DocFoo replay metadata does not match its snapshot.');
  return replay;
}
export function readReplayBytes(root: string, query: DocfooQuery): Buffer {
  const rel = replayRelative(query.id);
  try {
    directory(root);
    const file = path.join(root, rel), stat = lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > REPLAY_LIMITS.bytes) throw new Error('Unsafe or oversized DocFoo replay file.');
    const bytes = readFileSync(file); verifyReplayBytes(bytes, query); return bytes;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('The original graph replay file is unavailable. It may have been removed; the answer is still available.');
    throw error;
  }
}
export class DocfooReplays {
  constructor(private root: string) {}
  write(id: string, scope: string, raw: unknown): DocfooReplayRef {
    const rel = replayRelative(id);
    const clean: unknown = JSON.parse(JSON.stringify(raw), (_key, value: unknown) => typeof value === 'string' ? redactSecrets(value) : value);
    const replay = parseDocfooReplay(clean, scope);
    const bytes = Buffer.from(JSON.stringify({ format: 'pikins-docfoo-replay', version: 1, queryId: id, replay }) + '\n');
    if (bytes.length > REPLAY_LIMITS.bytes) throw new Error('DocFoo graph replay exceeds 4 MB.');
    directory(this.root, true);
    const file = path.join(this.root, rel), tmp = `${file}.${randomUUID()}.tmp`;
    try {
      const fd = openSync(tmp, 'wx', 0o600);
      try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(tmp, file);
      let fdDir:number|undefined;
      try { fdDir=openSync(path.dirname(file),'r');fsyncSync(fdDir); } catch {  }
      finally { if(fdDir!==undefined)closeSync(fdDir); }
    } finally { rmSync(tmp, { force: true }); }
    return { version: 1, nodes: replay.nodes.length, edges: replay.edges.length, frames: replay.frames.length, bytes: bytes.length, sha256: hash(bytes) };
  }
  read(query: DocfooQuery): DocfooReplay { return verifyReplayBytes(readReplayBytes(this.root, query), query); }
  sweep(queries: readonly DocfooQuery[]): void {
    if (!existsSync(path.join(this.root, 'docfoo-replays'))) return;
    const dir = directory(this.root), kept = new Set(queries.filter(q => q.replay).map(q => `${q.id}.json`));
    for (const file of readdirSync(dir, { withFileTypes: true })) {
      if (!file.isFile() || file.isSymbolicLink()) continue;
      if (/^[a-f0-9-]{36}\.json\.[a-f0-9-]{36}\.tmp$/.test(file.name) || /^[a-f0-9-]{36}\.json$/.test(file.name) && !kept.has(file.name)) rmSync(path.join(dir, file.name), { force: true });
    }
  }
}
