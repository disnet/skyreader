import { svelte } from '@sveltejs/vite-plugin-svelte';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

/**
 * In dev, serve the Pages Functions under /api the way Cloudflare does in
 * production, so link cards can read page metadata from `npm run dev` too.
 */
function pagesFunctionsInDev(): Plugin {
  return {
    name: 'epsilon-pages-functions',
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

// The OAuth client metadata (/client-metadata.json) is served by a Pages
// Function, functions/client-metadata.json.ts, from each request's origin.
export default defineConfig({
  plugins: [svelte(), pagesFunctionsInDev()],
  // prosemirror-markdown's serializer is used without its markdown-it parser (see the stub).
  resolve: { alias: { 'markdown-it': fileURLToPath(new URL('./src/lib/notes/noMarkdownIt.ts', import.meta.url)) } },
  // The loopback OAuth client must be served from 127.0.0.1, not localhost.
  server: { host: '127.0.0.1', port: 5173 },
  preview: { host: '127.0.0.1', port: 4173 },
});
