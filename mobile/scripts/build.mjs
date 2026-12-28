// Bundles the reader page into one self-contained HTML file, and puts it where each app
// picks up its assets: for Android's bare app, with the test's texts. Then the script the
// iPhone's share sheet runs in Safari's page.
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));

/** A page's script, styles and HTML as one file. */
async function bundlePage(folder, name, fonts, sources) {
  const {
    outputFiles: [bundle],
  } = await build({
    entryPoints: [`${root}${folder}/main.ts`],
    bundle: true,
    minify: true,
    format: 'iife',
    target: ['safari17', 'chrome111'],
    write: false,
  });
  // Inside <script>, only this would end it early.
  const script = bundle.text.trim().replaceAll('</script', '<\\/script');
  const css = await readFile(`${root}${folder}/${name}.css`, 'utf8');
  const style = [...fonts, css.trim()].join('\n');
  // The policy names the page's own script and styles by their hashes, so nothing else that
  // comes into it can run, style itself, or load anything but its `sources`.
  const hash = (text) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;
  const csp = [
    "default-src 'none'",
    `script-src ${hash(script)}`,
    `style-src ${hash(style)}`,
    ...sources,
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
  return (await readFile(`${root}${folder}/index.html`, 'utf8'))
    .replace('%CSP%', () => csp)
    .replace(/\s*%STYLE%\s*/, () => style)
    .replace(/\s*%SCRIPT%\s*/, () => script);
}

// Literata is the one reading font no phone has. The web app's files, and its rules for which
// of them a letter needs (the top of its app.css).
const faces = (await readFile(`${root}../frontend/src/app.css`, 'utf8'))
  .match(/@font-face \{[^}]*\}/g)
  .filter((face) => face.includes("'Literata'"));
if (faces.length !== 4) throw new Error('app.css has its Literata rules somewhere else');
const fonts = await Promise.all(
  faces.map(async (face) => {
    const [address, path] = face.match(/url\('([^']+)'\)/).map(String);
    const file = await readFile(`${root}../frontend/static${path}`, 'base64');
    return face.replace(address, () => `url(data:font/woff2;base64,${file})`);
  })
);
const page = await bundlePage('reader', 'reader', fonts, [
  // The last is the iPhone app's own, for the pictures it keeps.
  'img-src https: data: skyreader-picture:',
  'font-src data:',
  // Old articles name their pictures http.
  'upgrade-insecure-requests',
]);
// The video over a text, which the article's own page doesn't let in.
const player = await bundlePage(
  'player',
  'player',
  [],
  ['frame-src https://www.youtube-nocookie.com https://www.youtube.com']
);

await rm(`${root}dist`, { recursive: true, force: true });
await mkdir(`${root}dist/reader`, { recursive: true });
await writeFile(`${root}dist/reader/reader.html`, page);
await mkdir(`${root}dist/player`, { recursive: true });
await writeFile(`${root}dist/player/player.html`, player);
await cp(`${root}content`, `${root}dist/reader`, { recursive: true });

const ios = `${root}ios/Skyreader/Resources/reader`;
await rm(ios, { recursive: true, force: true });
await mkdir(ios, { recursive: true });
await writeFile(`${ios}/reader.html`, page);
await writeFile(`${ios}/player.html`, player);

const android = `${root}android/app/src/main/assets/reader`;
await rm(android, { recursive: true, force: true });
await cp(`${root}dist/reader`, android, { recursive: true });

await build({
  entryPoints: [`${root}share/page.js`],
  bundle: true,
  minify: true,
  format: 'iife',
  globalName: 'ExtensionPreprocessingJS',
  target: 'safari17',
  // The browser extension's reading of a page, with this package's Defuddle.
  nodePaths: [`${root}node_modules`],
  outfile: `${root}dist/share/page.js`,
});
await cp(`${root}dist/share/page.js`, `${root}ios/SkyreaderShare/Resources/page.js`);
