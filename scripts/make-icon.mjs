import { app, BrowserWindow } from 'electron';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const buildDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'build');
const svg = readFileSync(path.join(buildDir, 'icon.svg'), 'utf8');
const masterSize = 512;
const sizes = [16, 24, 32, 48, 64, 128, 256];
const profile = mkdtempSync(path.join(os.tmpdir(), 'pikins-icon-export-'));
app.setPath('userData', profile);
app.commandLine.appendSwitch('force-device-scale-factor', '1');

function packIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = 6 + images.length * 16;
  const entries = images.map(({ size, png }) => {
    const entry = Buffer.alloc(16);
    entry[0] = entry[1] = size === 256 ? 0 : size;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += png.length;
    return entry;
  });
  return Buffer.concat([header, ...entries, ...images.map(image => image.png)]);
}

app.whenReady().then(async () => {
  mkdirSync(buildDir, { recursive: true });
  const win = new BrowserWindow({ width: masterSize, height: masterSize, useContentSize: true, show: false, frame: false, backgroundColor: '#00000000', webPreferences: { sandbox: true, offscreen: true } });
  try {
    const html = `<!doctype html><html><head><style>html,body{margin:0;padding:0;background:transparent;overflow:hidden}svg{display:block;width:100vw;height:100vh}</style></head><body>${svg}</body></html>`;
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    await win.webContents.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    const master = (await win.webContents.capturePage()).resize({ width: masterSize, height: masterSize, quality: 'best' });
    if (master.isEmpty()) throw new Error('Could not render the app icon.');
    writeFileSync(path.join(buildDir, 'icon.png'), master.toPNG());
    writeFileSync(path.join(buildDir, 'icon.ico'), packIco(sizes.map(size => ({ size, png: master.resize({ width: size, height: size, quality: 'best' }).toPNG() }))));
    console.log('Created PiKins icons from build/icon.svg');
  } finally { win.webContents.stopPainting(); win.destroy(); }
  await Promise.race([
    rm(profile, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 }).catch(() => {}),
    new Promise(resolve => setTimeout(resolve, 500)),
  ]);
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
