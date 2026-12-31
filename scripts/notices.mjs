// Writes resources/third-party-notices.txt: the licences of the npm packages that are bundled into the extension.
// Run it with `npm run notices` after changing dependencies.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as esbuild from 'esbuild';

const bundles = [
  { entryPoints: ['src/extension.ts'], platform: 'node', external: ['vscode'] },
  { entryPoints: ['webview/src/main.tsx'], platform: 'browser', define: { 'process.env.NODE_ENV': '"production"' } },
];
const packages = new Map();
for (const options of bundles) {
  const { metafile } = await esbuild.build({ ...options, bundle: true, write: false, metafile: true, outdir: 'dist', logLevel: 'error' });
  for (const output of Object.values(metafile.outputs)) {
    for (const [file, { bytesInOutput }] of Object.entries(output.inputs)) {
      const folder = /^.*node_modules\/(?:@[^/]+\/)?[^/]+/.exec(file)?.[0];
      if (!folder || !bytesInOutput) continue;
      const { name, version } = JSON.parse(readFileSync(`${folder}/package.json`, 'utf8'));
      const licence = readdirSync(folder).find((f) => /^licen[cs]e/i.test(f));
      if (!licence) throw new Error(`${name} has no licence file`);
      packages.set(`${name} ${version}`, readFileSync(`${folder}/${licence}`, 'utf8').replace(/\r\n/g, '\n').trim());
    }
  }
}

// Packages with the same licence text share it.
const byText = new Map();
for (const name of [...packages.keys()].sort()) byText.set(packages.get(name), [...(byText.get(packages.get(name)) ?? []), name]);
const parts = [...byText].map(([text, names]) => `${names.join('\n')}\n\n${text}\n`);
writeFileSync(
  'resources/third-party-notices.txt',
  `Learn to Code! includes these open-source packages. The language logos are credited in logo-credits.md.\n\n${parts.join(`\n${'-'.repeat(80)}\n\n`)}`,
);
console.log(`${packages.size} packages, ${byText.size} licence texts`);
