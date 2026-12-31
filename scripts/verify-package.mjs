import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import asar from '@electron/asar';
import yauzl from 'yauzl';

const normalize = value => value.split(String.fromCharCode(92)).join('/').replace(/^\/+/, '');
export function assertSafePackagePaths(entries) {
  const forbidden = entries.filter(raw => {
    const name=normalize(raw);
    return name.split('/').some(part=>part==='..') || /^[A-Za-z]:/.test(name)
      || /^(?:src|tests|scripts|distribution|release|\.deployment-cache)(?:\/|$)/.test(name)
      || /(?:^|\/)(?:\.git|\.pi|\.agent|\.deployment-cache)(?:\/|$)/.test(name)
      || /(?:^|\/)(?:pikins\.(?:sqlite(?:-wal|-shm)?|json)|pikins\.pre-sqlite[^/]*\.json|credentials\.dpapi|composio-key\.dpapi|koofr-password\.dpapi|connection\.dpapi)$/.test(name)
      || /\.map$/i.test(name);
  });
  if(forbidden.length)throw new Error(`Release contains forbidden entries: ${forbidden.slice(0,10).join(', ')}`);
}
export async function verifyPackage(directory='release/win-unpacked',zipFile) {
  const expected=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
  const archive=path.join(directory,'resources','app.asar'),entries=asar.listPackage(archive);
  assertSafePackagePaths(entries);
  const names=new Set(entries.map(normalize));
  for(const name of ['LICENSE','THIRD_PARTY_NOTICES.txt','dist/main/bootstrap.js','dist/main/main.js','dist/main/profile-worker.js','dist/main/backup-worker.js','dist/main/media-worker.js','dist/main/history-worker.js','dist/main/compaction-worker.js','dist/main/docfoo-import-worker.js'])if(!names.has(name))throw new Error(`Release is missing ${name}`);
  const searchBinary='node_modules/@vscode/ripgrep-win32-x64/bin/rg.exe';
  if(!names.has(searchBinary)||!existsSync(path.join(directory,'resources','app.asar.unpacked',searchBinary)))throw new Error('Release is missing the unpacked app-owned search engine.');
  if(!names.has('node_modules/@vscode/ripgrep-win32-x64/LICENSE'))throw new Error('Release is missing the search-engine license.');
  const packaged=JSON.parse(asar.extractFile(archive,'package.json').toString('utf8'));
  if(packaged.version!==expected.version)throw new Error('Packaged version differs from the source manifest.');
  if(packaged.name!=='pikins'||packaged.productName!=='PiKins'||expected.build.appId!=='com.pikins.app')throw new Error('Packaged PiKins identity is incorrect.');
  const obsoleteName=new RegExp('mi'+'nions','i');
  for(const name of names)if(name.startsWith('dist/')&&/\.(?:js|cjs|mjs|html|css|svg|json|txt|md|ps1|py)$/.test(name)&&obsoleteName.test(asar.extractFile(archive,path.join(...name.split('/'))).toString('utf8')))throw new Error(`Obsolete app branding in ${name}`);
  if(!asar.extractFile(archive,'THIRD_PARTY_NOTICES.txt').toString('utf8').includes('Copyright (c) 2025 Mario Zechner'))throw new Error('Release is missing the upstream Pi copyright notice.');
  const zipEntries=[];
  const input=zipFile??`release/PiKins-${expected.version}-win-x64-portable.zip`;
  await new Promise((resolve,reject)=>yauzl.open(input,{lazyEntries:true},(error,zip)=>{
    if(error)return reject(error);
    zip.on('error',reject);zip.on('entry',entry=>{zipEntries.push(entry.fileName);zip.readEntry();});zip.on('end',resolve);zip.readEntry();
  }));
  assertSafePackagePaths(zipEntries);
  for(const name of ['PiKins.exe','resources/app.asar',`resources/app.asar.unpacked/${searchBinary}`])if(!zipEntries.includes(name))throw new Error(`Portable ZIP is missing ${name}`);
  console.log(`Verified packaged v${packaged.version}: PiKins identity, workers, license notices, portable ZIP, and no obsolete branding/private/cache/source-map entries.`);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)await verifyPackage(process.argv[2],process.argv[3]);
