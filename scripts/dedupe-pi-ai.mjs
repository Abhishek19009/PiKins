import { existsSync, readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const root = new URL('../node_modules/@earendil-works/', import.meta.url);
const top = new URL('pi-ai/', root);
const nested = new URL('pi-coding-agent/node_modules/@earendil-works/pi-ai/', root);
if (existsSync(nested)) {
  const version = dir => JSON.parse(readFileSync(new URL('package.json', dir), 'utf8')).version;
  if (version(top) !== version(nested)) throw new Error('Pi SDK and pi-ai versions must match before deduplication.');
  rmSync(fileURLToPath(nested), { recursive: true, force: true });
}
