import { createReadStream, createWriteStream, appendFileSync, lstatSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import yazl from 'yazl';
import yauzl from 'yauzl';
import { BACKUP_MAX_BYTES, BACKUP_MAX_DOWNLOAD, BACKUP_MAX_FILES } from '../../shared/backup/backup.js';
import { backupRelative, type BackupManifest } from './backup-content.js';

const MAGIC = Buffer.from('PIKBAK01');
const HEADER_SIZE = 36, TAG_SIZE = 16;
export function validatePassphrase(value: unknown): asserts value is string {
  if (typeof value !== 'string' || value.length < 12 || value.length > 1024 || !value.trim()) throw new Error('Use a backup passphrase of 12–1,024 characters. It is not saved and cannot be recovered.');
}
const keyFor = (passphrase: string, salt: Buffer) => scryptSync(passphrase, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });

export async function encryptBackup(directory: string, output: string, passphrase: string, manifest: BackupManifest): Promise<void> {
  validatePassphrase(passphrase);
  const zipFile = new yazl.ZipFile(), salt = randomBytes(16), nonce = randomBytes(12), header = Buffer.concat([MAGIC, salt, nonce]), key = keyFor(passphrase, salt);
  const cipher = createCipheriv('aes-256-gcm', key, nonce); cipher.setAAD(header);
  let bytes = header.length;
  const meter = new Transform({ transform(chunk: Buffer, _encoding, done) {
    bytes += chunk.length;
    done(bytes > BACKUP_MAX_DOWNLOAD - TAG_SIZE ? new Error('Encrypted snapshot exceeds the upload limit.') : null, chunk);
  } });
  try {
    const sink = createWriteStream(output, { mode: 0o600, flags: 'wx' }); sink.write(header);
    const writing = pipeline(zipFile.outputStream, cipher, meter, sink);
    zipFile.on('error', error => (zipFile.outputStream as Readable).destroy(error));
    for (const file of ['manifest.json', ...manifest.files.map(f => f.path)]) zipFile.addFile(path.join(directory, ...backupRelative(file).split('/')), file, { mode: 0o100600, compress: true });
    zipFile.end(); await writing; appendFileSync(output, cipher.getAuthTag());
  } catch (error) { (zipFile.outputStream as Readable).destroy(); rmSync(output, { force: true }); throw error; }
  finally { key.fill(0); }
}
export async function decryptBackup(input: string, output: string, passphrase: string): Promise<void> {
  validatePassphrase(passphrase);
  const size = lstatSync(input).size;
  if (size < HEADER_SIZE + TAG_SIZE || size > BACKUP_MAX_DOWNLOAD) throw new Error('Cloud snapshot is truncated or exceeds the 500 MB limit.');
  const { openSync, readSync, closeSync } = await import('node:fs');
  const fd = openSync(input, 'r'), header = Buffer.alloc(HEADER_SIZE), tag = Buffer.alloc(TAG_SIZE);
  try { readSync(fd, header, 0, header.length, 0); readSync(fd, tag, 0, tag.length, size - TAG_SIZE); } finally { closeSync(fd); }
  if (!header.subarray(0, 8).equals(MAGIC)) throw new Error('This is not a supported encrypted PiKins snapshot.');
  const key = keyFor(passphrase, header.subarray(8, 24)), decipher = createDecipheriv('aes-256-gcm', key, header.subarray(24)); decipher.setAAD(header); decipher.setAuthTag(tag);
  try { await pipeline(createReadStream(input, { start: HEADER_SIZE, end: size - TAG_SIZE - 1 }), decipher, createWriteStream(output, { mode: 0o600, flags: 'wx' })); }
  catch { rmSync(output, { force: true }); throw new Error('Cannot unlock this snapshot: the passphrase is incorrect or the snapshot is corrupt. Your current data was not changed.'); }
  finally { key.fill(0); }
}

export async function extractBackup(input: string, destination: string, limit = BACKUP_MAX_BYTES): Promise<void> {
  mkdirSync(destination, { recursive: true, mode: 0o700 });
  const zipFile = await new Promise<yauzl.ZipFile>((resolve, reject) => yauzl.open(input, { lazyEntries: true, autoClose: false, validateEntrySizes: true, strictFileNames: true }, (error, zip) => error || !zip ? reject(error ?? new Error('Invalid ZIP.')) : resolve(zip)));
  const names = new Set<string>(); let expanded = 0, declared = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      zipFile.once('error', reject); zipFile.once('end', resolve);
      zipFile.on('entry', (entry: yauzl.Entry) => { void (async () => {
        const name = backupRelative(entry.fileName), mode = (entry.externalFileAttributes >>> 16) & 0o170000;
        if (names.has(name) || names.size >= BACKUP_MAX_FILES + 1 || mode !== 0 && mode !== 0o100000 || entry.generalPurposeBitFlag & 1) throw new Error('Snapshot ZIP contains duplicate, linked or encrypted entries.');
        names.add(name); declared += entry.uncompressedSize;
        if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0 || declared > limit) throw new Error('Snapshot ZIP exceeds the 500 MB expansion limit.');
        const source = await new Promise<NodeJS.ReadableStream>((resolve, reject) => zipFile.openReadStream(entry, (error, stream) => error || !stream ? reject(error ?? new Error('Cannot read ZIP entry.')) : resolve(stream)));
        const file = path.join(destination, ...name.split('/')); mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); let actual = 0;
        const meter = new Transform({ transform(chunk: Buffer, _encoding, done) {
          expanded += chunk.length; actual += chunk.length;
          done(expanded > limit || actual > entry.uncompressedSize ? new Error('Snapshot ZIP expansion exceeds its limit.') : null, chunk);
        } });
        await pipeline(source, meter, createWriteStream(file, { mode: 0o600, flags: 'wx' }));
        if (actual !== entry.uncompressedSize) throw new Error('Snapshot ZIP entry is truncated.');
        zipFile.readEntry();
      })().catch(reject); });
      zipFile.readEntry();
    });
    if (!names.has('manifest.json')) throw new Error('Snapshot has no manifest.');
    const manifest = JSON.parse(readFileSync(path.join(destination, 'manifest.json'), 'utf8')) as BackupManifest;
    if (!Array.isArray(manifest.files) || names.size !== manifest.files.length + 1 || manifest.files.some(f => !names.has(f.path))) throw new Error('Snapshot ZIP contents do not match its manifest.');
  } finally { zipFile.close(); }
}
