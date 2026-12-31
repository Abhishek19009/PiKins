import { createReadStream, createWriteStream, lstatSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { BACKUP_MAX_DOWNLOAD, type CloudSnapshot } from '../../../shared/backup/backup.js';

const ENDPOINT = 'https://app.koofr.net/dav/';
const FOLDER = 'PiKinsBackup';
export interface CloudRecord { name: string; createdAt: number; bytes: number; }
interface CloudIndex { format: 'pikins-cloud'; version: 1; latest: CloudRecord; previous?: CloudRecord; }
interface LocatedIndex { folder: URL; index?: CloudIndex; etag?: string; }

function friendly(status: number): Error {
  if (status === 401 || status === 403) return new Error('Koofr rejected the email or app password. Create an app password in Koofr Preferences → Password; your main account password will not work.');
  if (status === 429) return new Error('Koofr temporarily blocked requests. Wait before retrying (failed logins can cause an hour-long lockout).');
  if (status === 413 || status === 507) return new Error('Koofr storage is full or the upload was too large. Free some space and try again.');
  if (status === 412) return new Error('Another machine changed the cloud snapshots. Your latest snapshot was not replaced. Retry Backup.');
  return new Error(`Koofr request failed (HTTP ${status}). Try again later.`);
}
function transferClock(): { signal: AbortSignal; touch():void; stop():void } {
  const controller=new AbortController();let timer:ReturnType<typeof setTimeout>;
  const touch=()=>{clearTimeout(timer);timer=setTimeout(()=>controller.abort(),90_000);timer.unref();};touch();
  return {signal:controller.signal,touch,stop:()=>clearTimeout(timer)};
}
function validateIndex(value: unknown): CloudIndex {
  const index = value as CloudIndex;
  const record = (v: CloudRecord | undefined) => !!v && /^snapshot-[a-f0-9-]{36}\.pkbak$/.test(v.name) && Number.isSafeInteger(v.createdAt) && v.createdAt > 0 && Number.isSafeInteger(v.bytes) && v.bytes > 0 && v.bytes <= BACKUP_MAX_DOWNLOAD;
  if (!index || index.format !== 'pikins-cloud' || index.version !== 1 || !record(index.latest) || index.previous && !record(index.previous) || index.previous?.name === index.latest.name) throw new Error('Koofr snapshot catalogue is invalid. No local data was changed.');
  return index;
}

export class KoofrClient {
  private readonly base: URL;
  private readonly authorization: string;
  constructor(email: string, password: string, options: { baseUrl?: string; fetch?: typeof fetch; timeoutMs?: number } = {}) {
    if (!email || email.includes(':') || /[\r\n]/.test(email) || !password) throw new Error('Save your Koofr email and app password first.');
    this.base = new URL(options.baseUrl ?? ENDPOINT);
    if (this.base.protocol !== 'https:' && !(this.base.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(this.base.hostname))) throw new Error('Koofr requires HTTPS.');
    if (this.base.username || this.base.password || this.base.search || this.base.hash) throw new Error('Invalid Koofr endpoint.');
    this.authorization = `Basic ${Buffer.from(`${email}:${password}`).toString('base64')}`;
    this.transport = options.fetch ?? fetch; this.timeoutMs = options.timeoutMs ?? 1_800_000;
  }
  private readonly transport: typeof fetch;
  private readonly timeoutMs: number;
  private folder(mount: string): URL { return new URL(`${mount ? `${encodeURIComponent(mount)}/` : ''}${FOLDER}/`, this.base); }
  private async request(url: URL, method: string, options: RequestInit & { duplex?: 'half' } = {}): Promise<Response> {
    try {
      const streaming=options.duplex==='half'||method==='GET'&&url.pathname.endsWith('.pkbak');
      const deadline=AbortSignal.timeout(streaming?this.timeoutMs:Math.min(this.timeoutMs,30_000));
      return await this.transport(url, { ...options, method, headers: { ...Object.fromEntries(new Headers(options.headers)), Authorization: this.authorization }, redirect: 'error', signal: options.signal?AbortSignal.any([deadline,options.signal]):deadline });
    } catch { throw new Error('Could not reach Koofr, or the request timed out. Check your internet connection and retry.'); }
  }
  private async discard(response: Response): Promise<void> { await response.body?.cancel().catch(() => {}); }
  private async readSmall(response: Response, limit = 16000): Promise<string> {
    let bytes = 0; const chunks: Uint8Array[] = [];
    if (Number(response.headers.get('content-length')) > limit) { await this.discard(response); throw new Error('Koofr returned an oversized snapshot catalogue.'); }
    if (!response.body) throw new Error('Koofr returned an empty snapshot catalogue.');
    try {
      for await (const chunk of Readable.fromWeb(response.body as never)) { bytes += chunk.length; if (bytes > limit) throw new Error('Koofr returned an oversized snapshot catalogue.'); chunks.push(chunk); }
    } catch (error) { await this.discard(response); throw error; }
    return Buffer.concat(chunks).toString('utf8');
  }
  private async indexAt(folder: URL): Promise<LocatedIndex> {
    const response = await this.request(new URL('index.json', folder), 'GET');
    if (response.status === 404) { await this.discard(response); return { folder }; }
    if (!response.ok) { await this.discard(response); throw friendly(response.status); }
    const etag = response.headers.get('etag') ?? undefined;
    let value: unknown; try { value = JSON.parse(await this.readSmall(response)); } catch { throw new Error('Koofr snapshot catalogue could not be read.'); }
    return { folder, etag, index: validateIndex(value) };
  }
  private async locate(): Promise<LocatedIndex | undefined> {
    for (const mount of ['Koofr', '']) { const located = await this.indexAt(this.folder(mount)); if (located.index) return located; }
    return undefined;
  }
  private async ensureFolder(): Promise<URL> {
    for (const mount of ['Koofr', '']) {
      const folder = this.folder(mount), response = await this.request(folder, 'MKCOL'), status = response.status; await this.discard(response);
      if (status >= 200 && status < 300) return folder;
      if (status === 405) {
        const existing = await this.request(folder, 'PROPFIND', { headers: { Depth: '0' } }), found = existing.ok || existing.status === 207; await this.discard(existing);
        if (found) return folder;
      }
      if ([401, 403, 429, 413, 507].includes(status)) throw friendly(status);
      if (![404, 405, 409].includes(status)) throw friendly(status);
    }
    throw new Error('Koofr could not create PiKinsBackup. Check your app-password permissions.');
  }
  async test(): Promise<string> {
    const response = await this.request(this.base, 'PROPFIND', { headers: { Depth: '0' } }), status = response.status; await this.discard(response);
    if (status !== 207 && !(status >= 200 && status < 300)) throw friendly(status);
    const located = await this.locate();
    return located?.index ? `Connected. Latest snapshot: ${new Date(located.index.latest.createdAt).toLocaleString()}${located.index.previous ? '; a Previous snapshot is also available.' : '.'}` : 'Connected. No PiKins snapshot yet; click Backup to create one.';
  }
  async upload(input: string, createdAt: number): Promise<void> {
    const located = await this.locate(), folder = located?.folder ?? await this.ensureFolder(), before = located ?? await this.indexAt(folder);
    if (before.index && !before.etag) throw new Error('Koofr did not provide a safe snapshot revision. Backup was not replaced; retry later.');
    if(before.index)await this.collectOrphans(folder,before.index);
    const record: CloudRecord = { name: `snapshot-${randomUUID()}.pkbak`, createdAt, bytes: lstatSync(input).size };
    if (record.bytes > BACKUP_MAX_DOWNLOAD) throw new Error('Snapshot exceeds the 500 MB upload limit.');
    const clock=transferClock(),stream=createReadStream(input),meter=new Transform({transform(chunk:Buffer,_encoding,done){clock.touch();done(null,chunk);}});
    stream.once('error',error=>meter.destroy(error));stream.pipe(meter);
    try {
      const response = await this.request(new URL(record.name, folder), 'PUT', { body: meter as unknown as BodyInit, duplex: 'half', signal:clock.signal, headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(record.bytes) } });
      const status = response.status; await this.discard(response); if (!response.ok) throw friendly(status);
    } finally { clock.stop();stream.destroy();meter.destroy(); }
    const index: CloudIndex = { format: 'pikins-cloud', version: 1, latest: record, previous: before.index?.latest };
    const promoted = await this.request(new URL('index.json', folder), 'PUT', { body: JSON.stringify(index), headers: { 'Content-Type': 'application/json', ...(before.etag ? { 'If-Match': before.etag } : { 'If-None-Match': '*' }) } });
    const status = promoted.status; await this.discard(promoted);
    if (!promoted.ok) {
      if (status === 412) await this.remove(folder, record.name);
      throw friendly(status);
    }
    if (before.index?.previous) await this.remove(folder, before.index.previous.name);
    if(!before.index)await this.collectOrphans(folder,index);
  }
  private async collectOrphans(folder: URL, current: CloudIndex): Promise<void> {
    try {
      const response = await this.request(folder, 'PROPFIND', { headers: { Depth: '1', 'Content-Type': 'application/xml' }, body: '<d:propfind xmlns:d="DAV:"><d:prop><d:getlastmodified/></d:prop></d:propfind>' });
      if (response.status !== 207) { await this.discard(response); return; }
      const xml = await this.readSmall(response, 1024 * 1024), candidates: string[] = [];
      for (const match of xml.matchAll(/<(?:[\w.-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?response>/g)) {
        const href = /<(?:[\w.-]+:)?href\b[^>]*>([^<]*)<\/(?:[\w.-]+:)?href>/.exec(match[1]!)?.[1];
        const modified = /<(?:[\w.-]+:)?getlastmodified\b[^>]*>([^<]*)<\/(?:[\w.-]+:)?getlastmodified>/.exec(match[1]!)?.[1];
        if (!href || !modified || !Number.isFinite(Date.parse(modified)) || Date.parse(modified) > Date.now() - 24 * 3600_000) continue;
        const url = new URL(href.replace(/&amp;/g, '&'), folder), name = decodeURIComponent(url.pathname.slice(folder.pathname.length));
        if (url.origin === folder.origin && url.pathname.startsWith(folder.pathname) && /^snapshot-[a-f0-9-]{36}\.pkbak$/.test(name) && name !== current.latest.name && name !== current.previous?.name) candidates.push(name);
      }
      if (!candidates.length) return;
      const fresh = await this.indexAt(folder);
      if (!fresh.index || fresh.index.latest.name !== current.latest.name || fresh.index.previous?.name !== current.previous?.name) return;
      for (const name of candidates.slice(0, 100)) await this.remove(folder, name);
    } catch {  }
  }
  private async remove(folder: URL, name: string): Promise<void> {
    try { const response = await this.request(new URL(name, folder), 'DELETE'); await this.discard(response); } catch {  }
  }
  async download(which: CloudSnapshot, output: string): Promise<CloudRecord> {
    const located = await this.locate(), record = located?.index?.[which];
    if (!record || !located) throw new Error(`No ${which === 'previous' ? 'Previous' : 'Latest'} PiKins snapshot is stored in Koofr yet.`);
    const clock=transferClock();
    try {
    const response = await this.request(new URL(record.name, located.folder), 'GET',{signal:clock.signal});
    if (!response.ok) { await this.discard(response); throw response.status === 404 ? new Error('The selected cloud snapshot is missing. Try the other snapshot.') : friendly(response.status); }
    const declared = Number(response.headers.get('content-length'));
    if (declared > BACKUP_MAX_DOWNLOAD || declared > 0 && declared !== record.bytes || !response.body) { await this.discard(response); throw new Error('Cloud snapshot has an invalid size.'); }
    let bytes = 0;
    const meter = new Transform({ transform(chunk: Buffer, _encoding, done) {
      clock.touch();bytes += chunk.length; done(bytes > BACKUP_MAX_DOWNLOAD || bytes > record.bytes ? new Error('Cloud snapshot exceeds its size limit.') : null, chunk);
    } });
    try { await pipeline(Readable.fromWeb(response.body as never), meter, createWriteStream(output, { mode: 0o600, flags: 'wx' })); }
    catch { throw new Error('Koofr download failed or exceeded its size limit. Your current data was not changed.'); }
    if (bytes !== record.bytes) throw new Error('Cloud snapshot download was incomplete. Your current data was not changed.');
    return record;
    }finally{clock.stop();}
  }
}
