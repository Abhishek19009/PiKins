import { build } from 'esbuild';

await build({
  entryPoints: ['src/preload/browser/browser-annotations.ts'],
  outfile: 'dist/preload/browser-annotations.cjs',
  bundle: true, platform: 'browser', format: 'cjs', target: 'chrome120',
  external: ['electron'], legalComments: 'none',
});

await build({
  entryPoints: {
    startup: 'src/renderer/app/startup.ts',
    'startup-error': 'src/renderer/app/startup-error.ts',
  },
  outdir: 'dist/renderer',
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'chrome120',
  minify: true,
  legalComments: 'none',
});

await build({
  entryPoints: ['src/renderer/renderer.ts'],
  outfile: 'dist/renderer/renderer.js',
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'chrome120',
  loader: { '.svg': 'text' },
  minify: true,
  legalComments: 'none',
});
