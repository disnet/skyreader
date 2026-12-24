// Bundles the reader page into one self-contained HTML file, and puts it, with the
// test's texts, where each app picks up its assets.
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));

const {
  outputFiles: [bundle],
} = await build({
  entryPoints: [`${root}reader/main.ts`],
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['safari17', 'chrome111'],
  write: false,
});

// The policy names the page's own script and styles by their hashes, so nothing an
// article brings with it can run, style itself, or load anything but pictures.
const hash = (text) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;
// Inside <script>, only this would end it early.
const script = bundle.text.trim().replaceAll('</script', '<\\/script');
const style = (await readFile(`${root}reader/reader.css`, 'utf8')).trim();
const csp = [
  "default-src 'none'",
  `script-src ${hash(script)}`,
  `style-src ${hash(style)}`,
  'img-src https: data:',
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

const page = (await readFile(`${root}reader/index.html`, 'utf8'))
  .replace('%CSP%', () => csp)
  .replace(/\s*%STYLE%\s*/, () => style)
  .replace(/\s*%SCRIPT%\s*/, () => script);

await rm(`${root}dist`, { recursive: true, force: true });
await mkdir(`${root}dist/reader`, { recursive: true });
await writeFile(`${root}dist/reader/reader.html`, page);
await cp(`${root}content`, `${root}dist/reader`, { recursive: true });

for (const assets of ['ios/App/Resources/reader', 'android/app/src/main/assets/reader']) {
  await rm(root + assets, { recursive: true, force: true });
  await cp(`${root}dist/reader`, root + assets, { recursive: true });
}
