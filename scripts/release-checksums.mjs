import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, writeFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const prefix = `${pkg.productName}-${pkg.version}-win-x64`;
const artifacts = [`${prefix}-setup.exe`, `${prefix}-portable.zip`], checksums = [];
for (const name of artifacts) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(new URL(`../release/${name}`, import.meta.url))) hash.update(chunk);
  checksums.push(`${hash.digest('hex')}  ${name}`);
}
writeFileSync(new URL('../release/SHA256SUMS.txt', import.meta.url), checksums.join('\n') + '\n');
console.log('Release SHA-256 checksums written to release/SHA256SUMS.txt.');
