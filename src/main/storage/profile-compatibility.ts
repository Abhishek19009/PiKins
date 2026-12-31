import { existsSync, lstatSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { canonicalDataRoot, assertDataDirectory } from '../app/app-data-path.js';

export const PROFILE_COMPATIBILITY_FILE = '.pikins-profile-format.json';
export const PROFILE_COMPATIBILITY = 'sqlite-v2-summary-v1-transcript-v2-composio-key-v1';
const UPGRADABLE_FORMATS = new Set(['sqlite-v1-transcript-v1', 'sqlite-v1-transcript-v2-composio-key-v1']);
export function declareProfileCompatibility(dataRoot: string): void {
  const root = canonicalDataRoot(dataRoot); assertDataDirectory(root, root);
  const file = path.join(root, PROFILE_COMPATIBILITY_FILE);
  if (existsSync(file)) {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) throw new Error('Unsafe profile compatibility declaration. Preserve the data folder and repair it before starting.');
    const value = JSON.parse(readFileSync(file, 'utf8')) as { protocol?: number; format?: string };
    if (value?.protocol !== 1 || typeof value.format !== 'string' || value.format !== PROFILE_COMPATIBILITY && !UPGRADABLE_FORMATS.has(value.format)) throw new Error('This profile requires a different PiKins version. Open it with a compatible version; do not replace its saved data.');
    if (value.format === PROFILE_COMPATIBILITY) return;
  }
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify({ protocol: 1, format: PROFILE_COMPATIBILITY }), { mode: 0o600, flag: 'wx', flush: true });
    renameSync(temporary, file);
  } finally { rmSync(temporary, { force: true }); }
}
