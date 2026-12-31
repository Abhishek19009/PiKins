import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const routes = [
  ['/', 'ui.html', 'text/html; charset=utf-8'],
  ['/ui.js', 'ui.js', 'text/javascript; charset=utf-8'],
  ['/ui.css', 'ui.css', 'text/css; charset=utf-8'],
  ['/icon.svg', '../../build/icon.svg', 'image/svg+xml'],
];

export async function capturePanelBundle({ read = readFile, list = readdir } = {}) {
  const names = (await list(new URL('.', import.meta.url))).filter(name => /\.(?:m?js|html|css)$/.test(name));
  const paths = [...new Set([...names, '../../build/icon.svg', '../configure.mjs', '../client.mjs', '../metadata.mjs', '../identity.mjs'])].sort();
  const contents = new Map(await Promise.all(paths.map(async name => [name, Buffer.from(await read(new URL(name, import.meta.url)))])));
  const hash = createHash('sha256');
  for (const [name, bytes] of contents) hash.update(name).update('\0').update(bytes).update('\0');
  return {
    revision: hash.digest('hex'),
    assets: new Map(routes.map(([route, name, type]) => [route, { bytes: contents.get(name), type }])),
  };
}
