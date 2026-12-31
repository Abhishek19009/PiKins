import { build, transform } from 'esbuild';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

for (const name of readdirSync('dist/main')) {
  if (/^release-[A-Z0-9]+\.js$/.test(name)) rmSync(path.join('dist/main', name));
}
const result = await build({
  entryPoints: {
    bootstrap: 'src/main/bootstrap.ts',
    main: 'src/main/main.ts',
    'backup-worker': 'src/main/backup/backup-worker.ts',
    'media-worker': 'src/main/media/media-worker.ts',
    'docfoo-import-worker': 'src/main/docfoo/docfoo-import-worker.ts',
    'profile-worker': 'src/main/storage/profile-worker.ts',
    'history-worker': 'src/main/chat/history/history-worker.ts',
    'compaction-worker': 'src/main/chat/compaction/compaction-worker.ts',
  },
  outdir: 'dist/main',
  bundle: true,
  packages: 'external',
  platform: 'node',
  format: 'esm',
  target: 'node22',
  minify: true,
  treeShaking: true,
  splitting: true,
  chunkNames: 'release-[hash]',
  sourcemap: false,
  legalComments: 'none',
  metafile: true,
});
await build({
  entryPoints: ['src/preload/preload.cts'],
  outfile: 'dist/preload/preload.cjs',
  bundle: true,
  packages: 'external',
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  minify: true,
  treeShaking: true,
  sourcemap: false,
  legalComments: 'none',
});

for (const file of ['startup.css', 'style.css', 'ui.css', 'docfoo.css', 'marimo.css', 'assets/docfoo/animations.css']) {
  const output = path.join('dist/renderer', file);
  const css = await transform(readFileSync(output, 'utf8'), { loader: 'css', minify: true, target: 'chrome120', legalComments: 'none' });
  writeFileSync(output, css.code);
}

mkdirSync('release', { recursive: true });
writeFileSync('release/build-metafile.json', JSON.stringify(result.metafile, null, 2) + '\n');
console.log('Release main/preload/workers bundled and minified; CSS minified.');
