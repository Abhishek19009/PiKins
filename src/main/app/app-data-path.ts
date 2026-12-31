import { existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import path from 'node:path';

export type DataRoot = string | TrustedDataRoot;
export class TrustedDataRoot {
  readonly root: string;
  constructor(root: string) { this.root = canonicalDataRoot(root); }
}
export function canonicalDataRoot(root: DataRoot): string {
  if (typeof root !== 'string') { assertDataDirectory(root.root, root.root); return root.root; }
  mkdirSync(root, { recursive: true, mode: 0o700 });
  return realpathSync(root);
}
export function assertDataDirectory(root: string, directory: string): void {
  const relative = path.relative(root, directory);
  if (path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)) throw new Error('App storage cannot leave the trusted data directory.');
  let current = root;
  for (const part of ['', ...relative.split(path.sep).filter(Boolean)]) {
    if (part) current = path.join(current, part);
    if (!existsSync(current)) continue;
    const stat = lstatSync(current);
    if (stat.isSymbolicLink() || !stat.isDirectory() || realpathSync(current) !== path.resolve(current)) throw new Error('App storage directory changed or contains a link.');
  }
}
export function dataDirectory(root: string, ...parts: string[]): string {
  const directory = path.join(root, ...parts);
  assertDataDirectory(root, directory);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  assertDataDirectory(root, directory);
  return directory;
}
