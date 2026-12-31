import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { open, type ZipFile, type Entry } from 'yauzl';
import type { AppInstallMode } from '../../../shared/app/app-update.js';

export const APP_RELEASE_REPO = 'Abhishek19009/PiKins';
export const APP_RELEASE_API = `https://api.github.com/repos/${APP_RELEASE_REPO}/releases/latest`;
const hosts = new Set(['api.github.com', 'github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const maxDownload = 1024 * 1024 * 1024;
interface Asset { name: string; browser_download_url: string; size: number; digest?: string | null; }
export interface AppRelease { version: string; asset: Asset; checksums: Asset; }
export interface StagedFile { path: string; size: number; sha256: string; }
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
function parts(version: string): number[] {
  const match = stable.exec(version);
  if (!match) throw new Error('Invalid PiKins version.');
  const values = match.slice(1).map(Number);
  if (!values.every(Number.isSafeInteger)) throw new Error('Invalid PiKins version.');
  return values;
}
export function newerAppVersion(latest: string, current: string): boolean {
  const a = parts(latest), b = parts(current);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return false;
}
export function selectAppRelease(raw: unknown, mode: AppInstallMode): AppRelease {
  if (mode === 'unsupported') throw new Error('Automatic updates require a Windows x64 release build.');
  const data = raw as { tag_name?: string; draft?: boolean; prerelease?: boolean; assets?: Asset[] };
  if (!data || data.draft || data.prerelease || typeof data.tag_name !== 'string') throw new Error('No published stable PiKins release is available.');
  const version = data.tag_name.replace(/^v/, ''); parts(version);
  const assets = Array.isArray(data.assets) ? data.assets : [];
  const prefix=`PiKins-${version}-win-x64`;
  const names=mode==='installed'?[`${prefix}-setup.exe`,`${prefix}-Setup.exe`]:[`${prefix}-portable.zip`,`${prefix}.zip`];
  const name=names.find(name=>assets.some(asset=>asset.name===name))??names[0]!;
  const find = (name: string) => {
    const matches = assets.filter(asset => asset.name === name);
    if (matches.length !== 1) throw new Error('The latest release is missing a unique Windows download or SHA256SUMS.txt.');
    const asset = matches[0]!;
    if (!Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > maxDownload || asset.browser_download_url !== `https://github.com/${APP_RELEASE_REPO}/releases/download/${data.tag_name}/${name}`) throw new Error('Unexpected PiKins release asset.');
    return asset;
  };
  return { version, asset: find(name), checksums: find('SHA256SUMS.txt') };
}
async function request(url: string, signal: AbortSignal, fetcher: typeof fetch): Promise<Response> {
  for (let redirects = 0; redirects < 6; redirects++) {
    const target = new URL(url);
    if (target.protocol !== 'https:' || !hosts.has(target.hostname) || target.username || target.password || target.port && target.port !== '443') throw new Error('Unexpected PiKins download location.');
    const response = await fetcher(url, { signal, redirect: 'manual', headers: { 'User-Agent': 'PiKins-Updater', Accept: 'application/vnd.github+json' } });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location'); await response.body?.cancel();
      if (!location) throw new Error('Invalid PiKins download redirect.');
      url = new URL(location, url).href; continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(response.status === 403 || response.status === 429 ? 'GitHub is temporarily limiting downloads. Try again later.' : response.status === 404 ? 'No published PiKins release is available yet.' : `PiKins download failed (${response.status}). Try again.`);
    }
    return response;
  }
  throw new Error('Too many PiKins download redirects.');
}
async function text(response: Response, limit: number): Promise<string> {
  if (!response.body) throw new Error('Empty PiKins release response.');
  const chunks: Uint8Array[] = []; let bytes = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const item = await reader.read(); if (item.done) break;
      bytes += item.value.byteLength;
      if (bytes > limit) throw new Error('PiKins release metadata is too large.');
      chunks.push(item.value);
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally { await reader.cancel().catch(() => {}); }
}
export async function latestAppRelease(mode: AppInstallMode, signal: AbortSignal, fetcher: typeof fetch = fetch): Promise<AppRelease> {
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
  return selectAppRelease(JSON.parse(await text(await request(APP_RELEASE_API, bounded, fetcher), 2 * 1024 * 1024)), mode);
}
export function appChecksum(text: string, filename: string): string {
  const hashes = new Map<string, string>();
  for (const line of text.trim().split(/\r?\n/)) {
    const match = /^([a-f0-9]{64})\s+\*?([^/\\\r\n]+)$/i.exec(line);
    if (!match || hashes.has(match[2]!)) throw new Error('Invalid PiKins SHA-256 manifest.');
    hashes.set(match[2]!, match[1]!.toLowerCase());
  }
  const hash = hashes.get(filename);
  if (!hash) throw new Error('The PiKins download has no verified SHA-256 checksum.');
  return hash;
}
export async function fileHash(file: string): Promise<string> {
  const hash = createHash('sha256'); for await (const chunk of createReadStream(file)) hash.update(chunk); return hash.digest('hex');
}
async function closeFile(output: ReturnType<typeof createWriteStream>): Promise<void> {
  if (output.closed) return;
  const closed = new Promise<void>(resolve => output.once('close', resolve));
  output.destroy(); await closed;
}
export async function downloadAppRelease(release: AppRelease, destination: string, signal: AbortSignal, progress: (percent: number) => void, fetcher: typeof fetch = fetch): Promise<string> {
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(30 * 60_000)]);
  const manifest = await text(await request(release.checksums.browser_download_url, AbortSignal.any([bounded, AbortSignal.timeout(30_000)]), fetcher), 64 * 1024);
  const expected = appChecksum(manifest, release.asset.name);
  if (release.asset.digest != null && release.asset.digest.toLowerCase() !== `sha256:${expected}`) throw new Error('PiKins release checksums disagree.');
  const response = await request(release.asset.browser_download_url, bounded, fetcher);
  if (!response.body) throw new Error('Empty PiKins download.');
  const output = createWriteStream(destination, { flags: 'wx' }), hash = createHash('sha256');
  let bytes = 0, last = -1;
  async function* chunks() {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      bounded.throwIfAborted(); bytes += chunk.byteLength;
      if (bytes > release.asset.size) throw new Error('PiKins download exceeded its expected size.');
      hash.update(chunk); const percent = Math.floor(bytes / release.asset.size * 100);
      if (percent !== last) { last = percent; progress(percent); } yield chunk;
    }
  }
  try {
    await pipeline(chunks(), output, { signal: bounded });
    if (bytes !== release.asset.size || hash.digest('hex') !== expected) throw new Error('PiKins download failed SHA-256 verification. The existing app has not been changed.');
    return expected;
  } catch (error) { await closeFile(output); await rm(destination, { force: true }); throw error; }
}
export function safeAppArchivePath(name: string): string {
  const trimmed = name.replace(/\/$/, ''), segments = trimmed.split('/');
  if (!trimmed || segments.some(segment => !segment || segment === '.' || segment === '..' || /[\\:\x00-\x1f]/.test(segment) || /[. ]$/.test(segment) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment))) throw new Error('Unsafe file in PiKins archive.');
  const root = segments[0]!;
  if (!['PiKins.exe', 'resources', 'locales', 'LICENSE', 'LICENSE.electron.txt', 'LICENSES.chromium.html', 'version', 'icudtl.dat', 'resources.pak', 'vk_swiftshader_icd.json'].includes(root) && !/^(?:chrome_[a-z0-9_]+\.pak|[a-z0-9_-]+\.dll|[a-z0-9_-]+\.bin)$/i.test(root)) throw new Error('Unexpected file in PiKins archive.');
  if (segments.length > 1 && !['resources', 'locales'].includes(root)) throw new Error('Unexpected directory in PiKins archive.');
  return trimmed;
}
export async function unpackAppRelease(zip: string, destination: string, signal: AbortSignal): Promise<StagedFile[]> {
  const archive = await new Promise<ZipFile>((resolve, reject) => open(zip, { lazyEntries: true, autoClose: false, strictFileNames: true, validateEntrySizes: true }, (error, file) => error ? reject(error) : resolve(file!)));
  const seen = new Set<string>(), files: StagedFile[] = []; let total = 0, count = 0, active: Promise<void> = Promise.resolve();
  const abort = () => archive.emit('error', new Error('PiKins update cancelled.'));
  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (error: unknown) => { if (!settled) { settled = true; reject(error); } };
      archive.once('error', fail); archive.once('end', () => { settled = true; resolve(); });
      signal.addEventListener('abort', abort, { once: true });
      archive.on('entry', (entry: Entry) => {
        active = (async () => {
          signal.throwIfAborted(); const name = safeAppArchivePath(entry.fileName), key = name.toLowerCase();
          if (seen.has(key) || ++count > 20_000 || (total += entry.uncompressedSize) > 3 * maxDownload || entry.uncompressedSize > maxDownload) throw new Error('Duplicate or oversized file in PiKins archive.');
          seen.add(key);
          if ((entry.externalFileAttributes >>> 16 & 0xf000) === 0xa000 || entry.isEncrypted()) throw new Error('Links/encrypted files are not supported in PiKins archives.');
          const target = path.join(destination, ...name.split('/'));
          if (entry.fileName.endsWith('/')) { await mkdir(target, { recursive: true }); return; }
          await mkdir(path.dirname(target), { recursive: true });
          const input = await new Promise<NodeJS.ReadableStream>((yes, no) => archive.openReadStream(entry, (error, stream) => error ? no(error) : yes(stream!)));
          const output = createWriteStream(target, { flags: 'wx' });
          try { await pipeline(input, output, { signal }); } catch (error) { await closeFile(output); throw error; }
          files.push({ path: name, size: entry.uncompressedSize, sha256: await fileHash(target) });
        })();
        void active.then(() => { if (!settled) archive.readEntry(); }, fail);
      });
      if (signal.aborted) fail(new Error('PiKins update cancelled.')); else archive.readEntry();
    });
    const executables=files.filter(file=>file.path==='PiKins.exe');
    if(executables.length!==1)throw new Error('PiKins archive is missing a unique application executable.');
    for (const name of [executables[0]!.path, 'resources/app.asar']) {
      const required = await stat(path.join(destination, name)); if (!required.isFile() || !required.size) throw new Error(`PiKins archive is missing ${name}.`);
    }
    return files;
  } finally { signal.removeEventListener('abort', abort); archive.close(); await active.catch(() => {}); }
}
