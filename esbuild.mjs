// Bundles the extension host code (and the dev CLI) into dist/.
import * as esbuild from 'esbuild';

const production = process.argv.includes('--production');

const options = {
  entryPoints: { extension: 'src/extension.ts', cli: 'scripts/cli.ts', 'make-test-video': 'scripts/make-test-video.ts' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  outdir: 'dist',
  external: ['vscode'],
  sourcemap: !production,
  minify: production,
  logLevel: 'info',
};

if (process.argv.includes('--watch')) await (await esbuild.context(options)).watch();
else await esbuild.build(options);
