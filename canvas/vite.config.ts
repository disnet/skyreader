import { svelte } from '@sveltejs/vite-plugin-svelte';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, searchForWorkspaceRoot, type Plugin } from 'vite';

/**
 * In dev, serve the Pages Functions under /api the way Cloudflare does in
 * production, so link cards can read page metadata from `npm run dev` too.
 */
function pagesFunctionsInDev(): Plugin {
  return {
    name: 'canvas-pages-functions',
    configureServer(server) {
      server.middlewares.use('/api/unfurl', async (req, res) => {
        try {
          const mod = await server.ssrLoadModule('/functions/api/unfurl.ts');
          const out: Response = await mod.onRequestGet({ request: new Request(`http://${req.headers.host}${req.originalUrl}`) });
          res.statusCode = out.status;
          out.headers.forEach((v, k) => res.setHeader(k, v));
          res.end(await out.text());
        } catch (err) {
          res.statusCode = 500;
          res.end(JSON.stringify({ error: String(err) }));
        }
      });
    },
  };
}

/**
 * The data pdf.js fetches as it meets PDFs that need it: image decoders (scans
 * in JPEG 2000 or JBIG2), CJK character maps, the standard fonts and a colour
 * profile. Served from node_modules in dev and copied to /pdfjs/ in a build.
 * The scripting engine (quickjs) is left out: PDFs are only drawn.
 */
function pdfjsAssets(): Plugin {
  const root = fileURLToPath(new URL('./node_modules/pdfjs-dist/', import.meta.url));
  const DIRS = ['wasm', 'cmaps', 'standard_fonts', 'iccs'];
  const wanted = (dir: string, name: string) => !name.startsWith('LICENSE') && !(dir === 'wasm' && name.startsWith('quickjs'));
  return {
    name: 'canvas-pdfjs-assets',
    configureServer(server) {
      server.middlewares.use('/pdfjs', (req, res, next) => {
        const [dir, name] = decodeURIComponent((req.url ?? '').split('?')[0]).split('/').filter(Boolean);
        if (!DIRS.includes(dir) || !name || name.includes('..') || !wanted(dir, name)) return next();
        try {
          res.end(readFileSync(join(root, dir, name)));
        } catch {
          next();
        }
      });
    },
    generateBundle() {
      for (const dir of DIRS)
        for (const name of readdirSync(join(root, dir)))
          if (wanted(dir, name)) this.emitFile({ type: 'asset', fileName: `pdfjs/${dir}/${name}`, source: readFileSync(join(root, dir, name)) });
    },
  };
}

// The OAuth client metadata (/client-metadata.json) is served by a Pages
// Function, functions/client-metadata.json.ts, from each request's origin.
export default defineConfig({
  plugins: [svelte(), pagesFunctionsInDev(), pdfjsAssets()],
  // prosemirror-markdown's serializer is used without its markdown-it parser (see the stub).
  resolve: { alias: { 'markdown-it': fileURLToPath(new URL('./src/lib/notes/noMarkdownIt.ts', import.meta.url)) } },
  // The loopback OAuth client must be served from 127.0.0.1, not localhost.
  // The reader code shared with Skyreader's frontend (../shared/reader/) sits outside this package.
  server: {
    host: '127.0.0.1',
    port: 5173,
    fs: { allow: [searchForWorkspaceRoot(process.cwd()), fileURLToPath(new URL('../shared/reader/', import.meta.url))] },
  },
  preview: { host: '127.0.0.1', port: 4173 },
});
